import { readFile, stat } from "node:fs/promises";
import {
  buildContextEntries,
  migrateSessionEntries,
  parseSessionEntries,
  type SessionEntry,
  type SessionInfo,
  type Theme,
} from "@earendil-works/pi-coding-agent";
import { truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { isMatching, match, P } from "ts-pattern";
import { formatRelativeTime, sessionTitle, shortenHomePath } from "./search.ts";

export const MAX_PREVIEW_TURNS = 60;
const MAX_SUMMARY_LENGTH = 500;
export const MAX_PREVIEW_CACHE_ENTRIES = 50;

export interface PreviewMetadata {
  title: string;
  cwd: string;
  model?: string;
  thinkingLevel?: string;
  modified: Date;
  messageCount: number;
}

export interface PreviewTurn {
  role: "user" | "assistant" | "system" | "summary";
  text: string;
  tools?: string[];
}

export interface SessionPreview {
  path: string;
  metadata: PreviewMetadata;
  turns: PreviewTurn[];
  truncatedCount: number;
}

const ROLE_STYLE = {
  user: { label: "You", headerColor: "accent", bodyColor: "text" },
  assistant: { label: "Assistant", headerColor: "toolTitle", bodyColor: "text" },
  summary: { label: "Summary", headerColor: "warning", bodyColor: "muted" },
  system: { label: "Note", headerColor: "muted", bodyColor: "muted" },
} as const;

function isTextBlock(block: unknown): block is { type: "text"; text: string } {
  return isMatching({ type: "text", text: P.string }, block);
}

function extractTextBlocks(blocks: unknown[]): string {
  return blocks
    .filter(isTextBlock)
    .map((b) => b.text.trim())
    .filter(Boolean)
    .join("\n");
}

function extractUserText(content: unknown): string {
  if (typeof content === "string") {
    return content.trim();
  }
  if (!Array.isArray(content)) {
    return "";
  }
  const text = extractTextBlocks(content);
  const hasImage = content.some((b) => b?.type === "image");
  return [text, hasImage ? "[image]" : ""].filter(Boolean).join(" ");
}

function extractAssistantContent(content: unknown): { text: string; tools: string[] } {
  if (typeof content === "string") {
    return { text: content.trim(), tools: [] };
  }
  if (!Array.isArray(content)) {
    return { text: "", tools: [] };
  }
  const text = extractTextBlocks(content);
  const tools = content
    .filter(
      (b): b is { type: "toolCall"; name: string } =>
        b?.type === "toolCall" && typeof b.name === "string" && b.name.length > 0,
    )
    .map((b) => b.name);
  return { text, tools };
}

function truncateSummary(text: string): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  return collapsed.length <= MAX_SUMMARY_LENGTH ? collapsed : `${collapsed.slice(0, MAX_SUMMARY_LENGTH - 1)}…`;
}

function formatModelLabel(provider: string | undefined, modelId: string | undefined): string | undefined {
  if (!modelId) {
    return undefined;
  }
  return provider ? `${provider}/${modelId}` : modelId;
}

function sanitizeEntry(entry: SessionEntry): SessionEntry {
  if (entry.type === "message" && (!entry.message || typeof entry.message !== "object")) {
    return {
      type: "custom",
      customType: "invalid-message",
      id: entry.id,
      parentId: entry.parentId,
      timestamp: entry.timestamp,
    };
  }
  return entry;
}

function walkActivePath(byId: Map<string, SessionEntry>, leafId: string | undefined): SessionEntry[] {
  const path: SessionEntry[] = [];
  const seen = new Set<string>();
  let cursor = leafId ? byId.get(leafId) : undefined;
  while (cursor && !seen.has(cursor.id)) {
    seen.add(cursor.id);
    path.push(cursor);
    cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
  }
  return path.reverse();
}

function extractActiveMetadata(activePath: SessionEntry[]): {
  model?: string;
  thinkingLevel?: string;
} {
  let model: string | undefined;
  let thinkingLevel: string | undefined;
  for (const entry of activePath) {
    match(entry)
      .with({ type: "model_change" }, (e) => {
        model = formatModelLabel(e.provider, e.modelId);
      })
      .with({ type: "thinking_level_change" }, (e) => {
        thinkingLevel = e.thinkingLevel;
      })
      .with({ type: "message", message: { role: "assistant", model: P.string } }, ({ message }) => {
        model = formatModelLabel(typeof message.provider === "string" ? message.provider : undefined, message.model);
      })
      .otherwise(() => {});
  }
  return {
    ...(model ? { model } : {}),
    ...(thinkingLevel ? { thinkingLevel } : {}),
  };
}

function entryToTurn(entry: SessionEntry): PreviewTurn | null {
  return match(entry)
    .returnType<PreviewTurn | null>()
    .with({ type: "compaction", summary: P.string }, ({ summary }) => ({
      role: "summary",
      text: `[Compaction summary] ${truncateSummary(summary)}`,
    }))
    .with({ type: "branch_summary", summary: P.string }, ({ summary }) => ({
      role: "summary",
      text: `[Branch summary] ${truncateSummary(summary)}`,
    }))
    .with({ type: "custom_message", display: true }, ({ content }) => {
      const text = extractUserText(content);
      return text ? { role: "system", text } : null;
    })
    .with({ type: "message", message: { role: "user" } }, ({ message }) => {
      const text = extractUserText(message.content);
      return text ? { role: "user", text } : null;
    })
    .with({ type: "message", message: { role: "assistant" } }, ({ message }) => {
      const { text, tools } = extractAssistantContent(message.content);
      if (!text && tools.length === 0) {
        return null;
      }
      return {
        role: "assistant",
        text,
        ...(tools.length > 0 ? { tools } : {}),
      };
    })
    .with({ type: "message", message: { role: "bashExecution", command: P.string } }, ({ message }) => {
      const command = message.command.trim();
      return command ? { role: "system", text: `[bash] ${command}` } : null;
    })
    .otherwise(() => null);
}

export function parseSessionPreview(content: string, info: SessionInfo): SessionPreview {
  const fileEntries = parseSessionEntries(content);
  migrateSessionEntries(fileEntries);

  const sessionHeader = fileEntries.findLast((e) => e.type === "session" && Boolean(e.cwd));
  const cwd = sessionHeader?.type === "session" && sessionHeader.cwd ? sessionHeader.cwd : info.cwd;

  const safeEntries = fileEntries.filter((e): e is SessionEntry => e.type !== "session").map(sanitizeEntry);
  const byId = new Map(safeEntries.filter((e) => typeof e.id === "string" && e.id.length > 0).map((e) => [e.id, e]));

  const latestNameEntry = safeEntries.findLast((e) => e.type === "session_info" && typeof e.name === "string");
  const latestName = latestNameEntry?.type === "session_info" ? latestNameEntry.name?.trim() || undefined : undefined;

  const lastEntryId = safeEntries.at(-1)?.id;
  // Walk active root-to-leaf path so abandoned branches cannot override metadata.
  const activePath = walkActivePath(byId, lastEntryId);
  const activeMetadata = extractActiveMetadata(activePath);

  const contextEntries = lastEntryId ? buildContextEntries(safeEntries, lastEntryId, byId) : [];
  const allTurns = contextEntries.map(entryToTurn).filter((t): t is PreviewTurn => t !== null);
  const truncatedCount = Math.max(0, allTurns.length - MAX_PREVIEW_TURNS);
  const turns = truncatedCount > 0 ? allTurns.slice(-MAX_PREVIEW_TURNS) : allTurns;

  return {
    path: info.path,
    metadata: {
      title: latestName ?? sessionTitle(info),
      cwd,
      ...activeMetadata,
      modified: info.modified,
      messageCount: info.messageCount,
    },
    turns,
    truncatedCount,
  };
}

export class SessionPreviewLoader {
  private readonly cache = new Map<string, { mtimeMs: number; preview: SessionPreview }>();

  async load(info: SessionInfo): Promise<SessionPreview> {
    const fileStats = await stat(info.path);
    const cached = this.cache.get(info.path);
    if (cached && cached.mtimeMs === fileStats.mtimeMs) {
      this.cache.delete(info.path);
      this.cache.set(info.path, cached);
      return cached.preview;
    }

    const content = await readFile(info.path, "utf8");
    const preview = parseSessionPreview(content, info);
    this.cache.delete(info.path);
    if (this.cache.size >= MAX_PREVIEW_CACHE_ENTRIES) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) {
        this.cache.delete(oldest);
      }
    }
    this.cache.set(info.path, { mtimeMs: fileStats.mtimeMs, preview });
    return preview;
  }
}

function wrapLine(text: string, width: number): string[] {
  const safeWidth = Math.max(1, width);
  return text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .flatMap((paragraph) => (paragraph ? wrapTextWithAnsi(paragraph, safeWidth) : [""]));
}

function renderTurnLines(turn: PreviewTurn, width: number, theme: Theme): string[] {
  const style = ROLE_STYLE[turn.role];
  const lines: string[] = [theme.bold(theme.fg(style.headerColor, style.label))];

  if (turn.text) {
    lines.push(...wrapLine(turn.text, width).map((line) => theme.fg(style.bodyColor, line)));
  }
  if (turn.tools?.length) {
    const summary = `[tools: ${turn.tools.join(", ")}]`;
    lines.push(...wrapLine(summary, width).map((line) => theme.fg("dim", line)));
  }
  return lines;
}

export function renderPreviewLines(preview: SessionPreview, width: number, theme: Theme): string[] {
  const safeWidth = Math.max(1, width);
  const { metadata } = preview;
  const fit = (text: string) => truncateToWidth(text, safeWidth, "…");

  const modelLine = [metadata.model, metadata.thinkingLevel && `thinking: ${metadata.thinkingLevel}`]
    .filter(Boolean)
    .join(" · ");
  const countLabel = metadata.messageCount === 1 ? "1 message" : `${metadata.messageCount} messages`;
  const metaLine = `Updated ${formatRelativeTime(metadata.modified)} · ${countLabel}`;

  const lines: string[] = [theme.bold(theme.fg("mdHeading", fit(metadata.title)))];
  if (metadata.cwd) {
    lines.push(theme.fg("muted", fit(shortenHomePath(metadata.cwd))));
  }
  if (modelLine) {
    lines.push(theme.fg("dim", fit(modelLine)));
  }
  lines.push(theme.fg("dim", fit(metaLine)));
  lines.push(theme.fg("borderMuted", "─".repeat(safeWidth)));

  if (preview.truncatedCount > 0) {
    const noun = preview.truncatedCount === 1 ? "turn" : "turns";
    lines.push(theme.fg("dim", fit(`… ${preview.truncatedCount} earlier ${noun} omitted`)));
    lines.push("");
  }

  if (preview.turns.length === 0) {
    lines.push(theme.fg("muted", "(no conversation messages)"));
    return lines;
  }

  for (const [i, turn] of preview.turns.entries()) {
    if (i > 0) {
      lines.push("");
    }
    lines.push(...renderTurnLines(turn, safeWidth, theme));
  }

  return lines;
}
