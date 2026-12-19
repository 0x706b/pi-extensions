import type { SessionInfo, Theme } from "@earendil-works/pi-coding-agent";
import {
  decodePrintableKey,
  isKeyRelease,
  matchesKey,
  sliceByColumn,
  truncateToWidth,
  visibleWidth,
  type Component,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from "@earendil-works/pi-tui";
import { match } from "ts-pattern";
import { renderPreviewLines, type SessionPreview } from "./preview.ts";
import {
  filterAndSortSessions,
  formatRelativeTime,
  isCurrentSession,
  sessionTitle,
  shortenHomePath,
} from "./search.ts";

export type SessionBrowserScope = "current" | "all";

export type SessionBrowserResult = { action: "switch"; path: string } | { action: "cancel" };

export interface SessionBrowserTui {
  requestRender(): void;
  terminal: { rows: number; columns?: number };
}

export interface SessionBrowserPreviewLoader {
  load(info: SessionInfo): Promise<SessionPreview>;
}

export type SessionListProgress = (loaded: number, total: number, partialSessions?: readonly SessionInfo[]) => void;

export interface SessionBrowserOptions {
  initialQuery?: string;
  currentSessionPath?: string;
  loadCurrent: (onProgress?: SessionListProgress, signal?: AbortSignal) => Promise<SessionInfo[]>;
  loadAll: (onProgress?: SessionListProgress, signal?: AbortSignal) => Promise<SessionInfo[]>;
  previewLoader?: SessionBrowserPreviewLoader;
  debounceMs?: number;
}

type PreviewState =
  | { status: "idle" }
  | { status: "loading"; path: string }
  | { status: "ready"; path: string; data: SessionPreview }
  | { status: "error"; path: string; message: string }
  | { status: "unavailable"; path: string };

const SPLIT_MIN_WIDTH = 80;
const LIST_ITEM_HEIGHT = 2;
const DEFAULT_DEBOUNCE_MS = 40;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max));
}

function padRightVisible(text: string, width: number): string {
  const safeWidth = Math.max(0, width);
  const truncated = truncateToWidth(text, safeWidth, "…");
  const padding = Math.max(0, safeWidth - visibleWidth(truncated));
  return `${truncated}${" ".repeat(padding)}`;
}

function padLines(lines: string[], width: number, height: number): string[] {
  const result = lines.slice(0, height);
  const blank = " ".repeat(width);
  while (result.length < height) {
    result.push(blank);
  }
  return result;
}

function resolveSelectedIndex(
  sessions: readonly SessionInfo[],
  prevPath: string | undefined,
  prevIndex: number,
  reset: boolean,
): number {
  if (sessions.length === 0 || reset) {
    return 0;
  }
  const preserved = prevPath ? sessions.findIndex((s) => s.path === prevPath) : -1;
  return preserved >= 0 ? preserved : Math.min(prevIndex, sessions.length - 1);
}

function decodeInputText(data: string): string {
  const printable = decodePrintableKey(data);
  if (printable) {
    return printable;
  }
  const unwrapped = data.replaceAll("\x1b[200~", "").replaceAll("\x1b[201~", "");
  if (unwrapped.includes("\x1b")) {
    return "";
  }
  return unwrapped.replace(/\r\n|\r|\n|\t/g, " ").replace(/[\x00-\x1f\x7f-\x9f]/g, "");
}

export class SessionBrowserOverlay implements Component {
  private readonly tui: SessionBrowserTui;
  private readonly theme: Theme;
  private readonly done: (result: SessionBrowserResult) => void;
  private readonly options: SessionBrowserOptions;
  private readonly debounceMs: number;

  private scope: SessionBrowserScope = "current";
  private query: string;
  private selectedIndex = 0;
  private listScroll = 0;

  private readonly sessionsByScope: Record<SessionBrowserScope, { items: SessionInfo[]; loaded: boolean }> = {
    current: { items: [], loaded: false },
    all: { items: [], loaded: false },
  };
  private filteredSessions: SessionInfo[] = [];

  private loading = false;
  private loadProgress: { loaded: number; total: number } | null = null;
  private activeLoadController: AbortController | undefined;

  private preview: PreviewState = { status: "idle" };
  private previewScrollOffset = 0;
  private previewPinnedBottom = true;
  private previewMaxScroll = 0;
  private previewDebounceTimer: ReturnType<typeof setTimeout> | undefined;
  private previewRequestId = 0;
  private disposed = false;

  // Last rendered geometry for mouse wheel targeting
  private lastSplit = true;
  private lastListWidth = 0;
  private lastBodyStartY = 0;
  private lastListHeight = 0;
  private lastPreviewHeight = 0;

  constructor(
    tui: SessionBrowserTui,
    theme: Theme,
    done: (result: SessionBrowserResult) => void,
    options: SessionBrowserOptions,
  ) {
    this.tui = tui;
    this.theme = theme;
    this.done = done;
    this.options = options;
    this.debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
    this.query = options.initialQuery ?? "";

    this.startScopeLoad("current");
  }

  private abortActiveLoad(): void {
    this.activeLoadController?.abort();
    this.activeLoadController = undefined;
  }

  private refreshFiltered(resetSelection: boolean): void {
    const prevPath = this.filteredSessions[this.selectedIndex]?.path;
    this.filteredSessions = filterAndSortSessions(this.sessionsByScope[this.scope].items, this.query);
    this.selectedIndex = resolveSelectedIndex(this.filteredSessions, prevPath, this.selectedIndex, resetSelection);
    if (this.filteredSessions.length === 0) {
      this.listScroll = 0;
    }
    this.schedulePreviewForSelected();
  }

  private startScopeLoad(scope: SessionBrowserScope): void {
    this.abortActiveLoad();

    const controller = new AbortController();
    this.activeLoadController = controller;
    this.loading = true;
    this.loadProgress = null;

    const isStale = () => this.disposed || controller.signal.aborted;
    const finishActiveLoad = () => {
      if (this.scope !== scope) {
        return;
      }
      this.loading = false;
      this.loadProgress = null;
      this.activeLoadController = undefined;
      this.tui.requestRender();
    };

    const loader = scope === "current" ? this.options.loadCurrent : this.options.loadAll;
    const onProgress: SessionListProgress = (loaded, total, partialSessions) => {
      if (isStale() || this.scope !== scope) {
        return;
      }
      this.loadProgress = { loaded, total };
      if (partialSessions) {
        this.sessionsByScope[scope].items = [...partialSessions];
        this.refreshFiltered(false);
      }
      this.tui.requestRender();
    };

    Promise.resolve()
      .then(() => loader(onProgress, controller.signal))
      .then((sessions) => {
        if (isStale()) {
          return;
        }
        this.sessionsByScope[scope] = { items: sessions, loaded: true };
        if (this.scope === scope) {
          this.refreshFiltered(false);
        }
        finishActiveLoad();
      })
      .catch(() => {
        if (!isStale()) {
          finishActiveLoad();
        }
      });
  }

  private schedulePreviewForSelected(): void {
    const selected = this.filteredSessions[this.selectedIndex];
    if (!selected) {
      this.clearPreviewTimer();
      this.previewRequestId++;
      this.preview = { status: "idle" };
      this.previewScrollOffset = 0;
      this.previewPinnedBottom = true;
      return;
    }

    if (this.preview.status !== "idle" && this.preview.path === selected.path) {
      return;
    }

    this.clearPreviewTimer();
    const requestId = ++this.previewRequestId;
    this.previewScrollOffset = 0;
    this.previewPinnedBottom = true;

    const loader = this.options.previewLoader;
    if (!loader) {
      this.preview = { status: "unavailable", path: selected.path };
      return;
    }

    this.preview = { status: "loading", path: selected.path };
    const isCurrentRequest = () => !this.disposed && requestId === this.previewRequestId;

    const runLoad = () => {
      if (!isCurrentRequest()) {
        return;
      }
      loader
        .load(selected)
        .then((data) => {
          if (!isCurrentRequest()) {
            return;
          }
          this.preview = { status: "ready", path: selected.path, data };
          this.previewPinnedBottom = true;
          this.tui.requestRender();
        })
        .catch((error: unknown) => {
          if (!isCurrentRequest()) {
            return;
          }
          const message = error instanceof Error ? error.message : "Could not load preview";
          this.preview = { status: "error", path: selected.path, message };
          this.tui.requestRender();
        });
    };

    if (this.debounceMs <= 0) {
      runLoad();
      return;
    }
    this.previewDebounceTimer = setTimeout(() => {
      this.previewDebounceTimer = undefined;
      runLoad();
    }, this.debounceMs);
    this.previewDebounceTimer.unref?.();
  }

  private clearPreviewTimer(): void {
    if (this.previewDebounceTimer !== undefined) {
      clearTimeout(this.previewDebounceTimer);
      this.previewDebounceTimer = undefined;
    }
  }

  private moveSelection(delta: number): void {
    if (this.filteredSessions.length === 0) {
      return;
    }
    const next = clamp(this.selectedIndex + delta, 0, this.filteredSessions.length - 1);
    if (next === this.selectedIndex) {
      return;
    }
    this.selectedIndex = next;
    this.schedulePreviewForSelected();
    this.tui.requestRender();
  }

  private scrollPreview(delta: number): void {
    if (this.previewMaxScroll <= 0) {
      this.previewScrollOffset = 0;
      this.previewPinnedBottom = true;
      return;
    }
    const base = this.previewPinnedBottom ? this.previewMaxScroll : this.previewScrollOffset;
    const next = clamp(base + delta, 0, this.previewMaxScroll);
    this.previewScrollOffset = next;
    this.previewPinnedBottom = next >= this.previewMaxScroll;
    this.tui.requestRender();
  }

  private toggleScope(): void {
    this.scope = this.scope === "current" ? "all" : "current";
    this.selectedIndex = 0;
    this.listScroll = 0;

    if (!this.sessionsByScope[this.scope].loaded) {
      this.refreshFiltered(true);
      this.startScopeLoad(this.scope);
    } else {
      this.abortActiveLoad();
      this.loading = false;
      this.loadProgress = null;
      this.refreshFiltered(true);
    }
    this.tui.requestRender();
  }

  private updateQuery(nextQuery: string): void {
    this.query = nextQuery;
    this.refreshFiltered(true);
    this.tui.requestRender();
  }

  private confirmSelection(): void {
    const selected = this.filteredSessions[this.selectedIndex];
    if (!selected || isCurrentSession(selected.path, this.options.currentSessionPath)) {
      this.close({ action: "cancel" });
      return;
    }
    this.close({ action: "switch", path: selected.path });
  }

  private close(result: SessionBrowserResult): void {
    this.dispose();
    this.done(result);
  }

  handleInput(data: string): void {
    if (this.disposed || isKeyRelease(data)) {
      return;
    }

    const pageStep = Math.max(1, Math.floor((this.lastPreviewHeight || 8) * 0.8));

    if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) return this.close({ action: "cancel" });
    if (matchesKey(data, "enter") || matchesKey(data, "return")) return this.confirmSelection();
    if (matchesKey(data, "tab")) return this.toggleScope();
    if (matchesKey(data, "up")) return this.moveSelection(-1);
    if (matchesKey(data, "down")) return this.moveSelection(1);
    if (matchesKey(data, "pageUp") || matchesKey(data, "ctrl+u")) return this.scrollPreview(-pageStep);
    if (matchesKey(data, "pageDown") || matchesKey(data, "ctrl+d")) return this.scrollPreview(pageStep);
    if (matchesKey(data, "shift+up")) return this.scrollPreview(-3);
    if (matchesKey(data, "shift+down")) return this.scrollPreview(3);

    if (matchesKey(data, "backspace")) {
      if (this.query.length > 0) {
        this.updateQuery(Array.from(this.query).slice(0, -1).join(""));
      }
      return;
    }

    const text = decodeInputText(data);
    if (text) {
      this.updateQuery(this.query + text);
    }
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type !== "wheel") {
      return undefined;
    }
    const delta = event.wheelDelta ?? 0;
    if (delta === 0) {
      return { handled: true, render: false };
    }

    const inListPane = this.lastSplit
      ? event.x <= this.lastListWidth
      : event.y < this.lastBodyStartY + this.lastListHeight;

    if (inListPane) {
      this.moveSelection(delta > 0 ? 1 : -1);
    } else {
      this.scrollPreview(delta);
    }
    return { handled: true, render: true };
  }

  private renderListItem(session: SessionInfo, isSelected: boolean, width: number): [string, string] {
    const isCurrent = isCurrentSession(session.path, this.options.currentSessionPath);
    const marker = isSelected ? this.theme.fg("accent", "▸ ") : "  ";
    const badge = isCurrent ? ` ${this.theme.fg("success", "[current]")}` : "";
    const titleWidth = Math.max(1, width - 2 - (isCurrent ? 10 : 0));
    const rawTitle = truncateToWidth(sessionTitle(session), titleWidth, "…");
    const styledTitle = isSelected
      ? this.theme.bold(this.theme.fg("accent", rawTitle))
      : this.theme.fg("text", rawTitle);
    const line1 = padRightVisible(`${marker}${styledTitle}${badge}`, width);

    const countLabel = session.messageCount === 1 ? "1 msg" : `${session.messageCount} msgs`;
    const metaParts = [
      formatRelativeTime(session.modified),
      countLabel,
      this.scope === "all" && session.cwd ? shortenHomePath(session.cwd) : "",
    ].filter(Boolean);
    const metaText = truncateToWidth(`  ${metaParts.join(" · ")}`, width, "…");
    const line2 = padRightVisible(this.theme.fg("muted", metaText), width);

    return isSelected ? [this.theme.bg("selectedBg", line1), this.theme.bg("selectedBg", line2)] : [line1, line2];
  }

  private renderListLines(width: number, height: number): string[] {
    const safeWidth = Math.max(1, width);
    const safeHeight = Math.max(1, height);

    if (this.filteredSessions.length === 0) {
      const message = this.loading
        ? "Loading sessions…"
        : this.query.trim()
          ? "No matching sessions"
          : "No sessions found";
      return padLines([padRightVisible(this.theme.fg("muted", ` ${message}`), safeWidth)], safeWidth, safeHeight);
    }

    const capacity = Math.max(1, Math.floor(safeHeight / LIST_ITEM_HEIGHT));
    const maxScroll = Math.max(0, this.filteredSessions.length - capacity);
    const minScroll = Math.max(0, this.selectedIndex - capacity + 1);
    this.listScroll = clamp(this.listScroll, minScroll, Math.min(this.selectedIndex, maxScroll));

    const visible = this.filteredSessions.slice(this.listScroll, this.listScroll + capacity);
    const lines = visible.flatMap((session, i) =>
      this.renderListItem(session, this.listScroll + i === this.selectedIndex, safeWidth),
    );
    return padLines(lines, safeWidth, safeHeight);
  }

  private renderPreviewPane(width: number, height: number): string[] {
    const safeWidth = Math.max(1, width);
    const safeHeight = Math.max(1, height);
    const bordered = safeWidth >= 4 && safeHeight >= 3;
    const innerWidth = bordered ? safeWidth - 2 : safeWidth;
    const innerHeight = bordered ? safeHeight - 2 : safeHeight;
    const contentWidth = bordered ? Math.max(1, innerWidth - 2) : innerWidth;

    const fullLines = !this.filteredSessions[this.selectedIndex]
      ? [this.theme.fg("muted", "Select a session to preview")]
      : match(this.preview)
          .with({ status: "loading" }, () => [this.theme.fg("muted", "Loading preview…")])
          .with({ status: "error" }, ({ message }) => [this.theme.fg("error", `Preview unavailable: ${message}`)])
          .with({ status: "ready" }, ({ data }) => renderPreviewLines(data, contentWidth, this.theme))
          .with({ status: "idle" }, { status: "unavailable" }, () => [this.theme.fg("muted", "No preview available")])
          .exhaustive();

    this.previewMaxScroll = Math.max(0, fullLines.length - innerHeight);
    this.previewScrollOffset = this.previewPinnedBottom
      ? this.previewMaxScroll
      : clamp(this.previewScrollOffset, 0, this.previewMaxScroll);

    const slice = fullLines.slice(this.previewScrollOffset, this.previewScrollOffset + innerHeight);
    if (!bordered) {
      return padLines(
        slice.map((line) => padRightVisible(line, safeWidth)),
        safeWidth,
        safeHeight,
      );
    }

    const top = this.theme.fg("borderMuted", `╭${"─".repeat(innerWidth)}╮`);
    const bottom = this.theme.fg("borderMuted", `╰${"─".repeat(innerWidth)}╯`);
    const side = this.theme.fg("borderMuted", "│");
    const body = Array.from({ length: innerHeight }, (_, i) => {
      const line = padRightVisible(slice[i] ?? "", contentWidth);
      const inner = contentWidth < innerWidth ? ` ${line} ` : line;
      return `${side}${inner}${side}`;
    });
    return [top, ...body, bottom];
  }

  private renderHeaderLine(width: number): string {
    const title = this.theme.bold(this.theme.fg("mdHeading", " Session Browser"));
    const scopeLabel = this.loading
      ? `${this.theme.fg("accent", `Loading ${this.loadProgress ? `${this.loadProgress.loaded}/${this.loadProgress.total}` : "…"}`)} `
      : this.scope === "current"
        ? `${this.theme.fg("accent", "◉ Current Folder")}${this.theme.fg("muted", " | ○ All")} `
        : `${this.theme.fg("muted", "○ Current Folder | ")}${this.theme.fg("accent", "◉ All")} `;

    const titleWidth = Math.max(0, width - visibleWidth(scopeLabel) - 1);
    const leftTitle = truncateToWidth(title, titleWidth, "");
    const gap = Math.max(1, width - visibleWidth(leftTitle) - visibleWidth(scopeLabel));
    return `${leftTitle}${" ".repeat(gap)}${scopeLabel}`;
  }

  private renderSearchLine(width: number): string {
    const countText = this.theme.fg("muted", `${this.filteredSessions.length} `);
    const searchPrefix = this.theme.fg("accent", " Search: ");
    const maxQueryWidth = Math.max(1, width - visibleWidth(searchPrefix) - visibleWidth(countText) - 2);
    const queryWidth = visibleWidth(this.query);
    const visibleQuery =
      queryWidth > maxQueryWidth
        ? sliceByColumn(this.query, queryWidth - maxQueryWidth, maxQueryWidth, true)
        : this.query;
    const searchLeft = `${searchPrefix}${visibleQuery}${this.theme.fg("accent", "▏")}`;
    const gap = Math.max(1, width - visibleWidth(searchLeft) - visibleWidth(countText));
    return `${searchLeft}${" ".repeat(gap)}${countText}`;
  }

  private renderBody(width: number, height: number): string[] {
    if (width >= SPLIT_MIN_WIDTH) {
      const listWidth = Math.max(28, Math.floor(width * 0.4));
      const previewWidth = Math.max(1, width - listWidth - 1);
      this.lastSplit = true;
      this.lastListWidth = listWidth;
      this.lastListHeight = height;
      this.lastPreviewHeight = height;

      const listLines = this.renderListLines(listWidth, height);
      const previewLines = this.renderPreviewPane(previewWidth, height);
      return Array.from({ length: height }, (_, i) => `${listLines[i]} ${previewLines[i]}`);
    }

    this.lastSplit = false;
    this.lastListWidth = width;

    if (height <= 2) {
      this.lastListHeight = height;
      this.lastPreviewHeight = 0;
      return this.renderListLines(width, height);
    }

    const listHeight = Math.max(1, Math.min(height - 3, Math.floor(height * 0.45)));
    const previewHeight = Math.max(1, height - listHeight);
    this.lastListHeight = listHeight;
    this.lastPreviewHeight = previewHeight;

    const listLines = this.renderListLines(width, listHeight);
    const previewLines = this.renderPreviewPane(width, previewHeight);
    return [...listLines, ...previewLines];
  }

  render(width: number): string[] {
    const safeWidth = Math.max(20, width);
    const totalHeight = Math.max(1, Math.floor((this.tui.terminal.rows || 24) * 0.85));
    const bordered = safeWidth >= 6 && totalHeight >= 3;
    const innerWidth = bordered ? safeWidth - 2 : safeWidth;
    const innerHeight = bordered ? totalHeight - 2 : totalHeight;
    const divider = this.theme.fg("borderMuted", "─".repeat(innerWidth));
    const footer = this.theme.fg(
      "dim",
      truncateToWidth(" ↑↓ select · PgUp/PgDn scroll preview · Tab scope · Enter switch · Esc close", innerWidth, "…"),
    );

    const topChrome = [
      innerHeight >= 2 ? this.renderHeaderLine(innerWidth) : null,
      innerHeight >= 3 ? this.renderSearchLine(innerWidth) : null,
      innerHeight >= 5 ? divider : null,
    ].filter((line): line is string => line !== null);

    const bottomChrome = [innerHeight >= 6 ? divider : null, innerHeight >= 4 ? footer : null].filter(
      (line): line is string => line !== null,
    );

    const bodyHeight = Math.max(1, innerHeight - topChrome.length - bottomChrome.length);
    this.lastBodyStartY = (bordered ? 1 : 0) + topChrome.length;
    const bodyLines = this.renderBody(innerWidth, bodyHeight);
    if (bordered && this.lastSplit) {
      this.lastListWidth += 1;
    }
    const content = [...topChrome, ...bodyLines, ...bottomChrome].slice(0, innerHeight);
    if (!bordered) {
      return content;
    }

    const top = this.theme.fg("border", `╭${"─".repeat(innerWidth)}╮`);
    const bottom = this.theme.fg("border", `╰${"─".repeat(innerWidth)}╯`);
    const side = this.theme.fg("border", "│");
    return [top, ...content.map((line) => `${side}${padRightVisible(line, innerWidth)}${side}`), bottom];
  }

  invalidate(): void {}

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.clearPreviewTimer();
    this.previewRequestId++;
    this.abortActiveLoad();
  }
}
