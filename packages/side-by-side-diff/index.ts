import type { ExtensionAPI, Theme, ToolRenderers } from "@earendil-works/pi-coding-agent";
import { getLanguageFromPath, highlightCode } from "@earendil-works/pi-coding-agent";
import {
  Container,
  mixColors,
  replaceControlCharacters,
  stripTerminalSequences,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
  type Color,
  type Component,
} from "@earendil-works/pi-tui";
import { editsFrom, patchSections, replacementSections, type Cell, type Row, type Section } from "./rows.ts";

type ToolRenderContext = Parameters<NonNullable<ToolRenderers["renderCall"]>>[2];
type Result = { content: { type: string; text?: string }[]; details?: unknown };

interface Layout {
  width: number;
  digits: number;
  gutter: number;
  leftWidth: number;
  rightWidth: number;
  sideBySide: boolean;
  additions: number;
  removals: number;
  removedBg: Color;
  addedBg: Color;
}

const cellStyles = {
  context: { color: "toolDiffContext", mark: " " },
  removed: { color: "toolDiffRemoved", mark: "−" },
  added: { color: "toolDiffAdded", mark: "+" },
} as const;

function safe(text: string): string {
  return replaceControlCharacters(stripTerminalSequences(text).replace(/\t/g, "    "));
}

function pad(text: string, width: number): string {
  return text + " ".repeat(Math.max(0, width - visibleWidth(text)));
}

function pathFrom(args: Record<string, unknown>): string {
  if (typeof args.path === "string") {
    return args.path;
  }
  if (typeof args.file_path === "string") {
    return args.file_path;
  }
  return "";
}

class DiffView implements Component {
  private theme!: Theme;
  private path = "";
  private sections: Section[] = [];
  private fallback = "";
  private status = "Editing";
  private error = false;
  private expanded = false;
  private hint = "";
  private argsKey = "";
  private resultKey: string | undefined;
  private highlighted: Map<Cell, string> | undefined;
  private cached: { width: number; lines: string[] } | undefined;

  updateCall(rawArgs: unknown, theme: Theme, context: ToolRenderContext): void {
    let args: Record<string, unknown> = {};
    if (rawArgs && typeof rawArgs === "object") {
      args = rawArgs as Record<string, unknown>;
    }
    const path = pathFrom(args);
    const edits = context.argsComplete ? editsFrom(args) : [];
    const key = JSON.stringify([path, context.argsComplete, edits]);
    const hint = context.keyHint("app.tools.expand", "to expand");

    if (key !== this.argsKey) {
      this.argsKey = key;
      this.path = path;
      this.sections = replacementSections(edits);
      this.fallback = "";
      this.status = edits.length ? "Proposed" : "Editing";
      this.error = false;
      this.resultKey = undefined;
      this.invalidate();
    }
    if (theme !== this.theme || context.expanded !== this.expanded || hint !== this.hint) {
      this.invalidate();
    }
    this.theme = theme;
    this.expanded = context.expanded;
    this.hint = hint;
  }

  updateResult(result: Result, context: ToolRenderContext): void {
    if (context.isPartial) {
      return;
    }
    const details = result.details as { patch?: unknown; diff?: unknown } | undefined;
    const text = result.content
      .filter((part) => part.type === "text")
      .map((part) => part.text ?? "")
      .join("\n");
    const patch = typeof details?.patch === "string" ? details.patch : "";
    const diff = typeof details?.diff === "string" ? details.diff : "";
    const key = JSON.stringify([context.isError, patch, diff, text]);

    if (this.resultKey === key) {
      return;
    }
    this.resultKey = key;
    this.error = context.isError;
    this.sections = [];
    if (this.error) {
      this.status = "Failed";
      this.fallback = text || "Edit failed";
    } else {
      this.status = "Applied";
      this.sections = patchSections(patch) ?? [];
      this.fallback = "";
      if (this.sections.length === 0) {
        this.fallback = diff || patch || text || "No changes";
      }
    }
    this.invalidate();
  }

  invalidate(): void {
    this.cached = undefined;
    this.highlighted = undefined;
  }

  private highlightedCells(): Map<Cell, string> {
    if (this.highlighted) {
      return this.highlighted;
    }
    const result = new Map<Cell, string>();
    const language = getLanguageFromPath(this.path);
    for (const section of this.sections) {
      for (const side of ["left", "right"] as const) {
        const cells: Cell[] = [];
        for (const row of section.rows) {
          const cell = row[side];
          if (cell) {
            cells.push(cell);
          }
        }
        this.highlightCells(cells, language, result);
      }
    }
    this.highlighted = result;
    return result;
  }

  private highlightCells(cells: Cell[], language: string | undefined, output: Map<Cell, string>): void {
    const code = cells.map((cell) => safe(cell.text));
    let colored: string[];
    try {
      colored = highlightCode(code.join("\n"), language);
    } catch {
      colored = code;
    }
    cells.forEach((cell, i) => {
      let text = colored[i] ?? code[i];
      if (cell.noNewline) {
        text += this.theme.fg("dim", " [no final newline]");
      }
      output.set(cell, text);
    });
  }

  private layout(width: number): Layout {
    let digits = 0;
    let additions = 0;
    let removals = 0;
    for (const section of this.sections) {
      for (const row of section.rows) {
        for (const cell of [row.left, row.right]) {
          if (cell?.line !== undefined) {
            digits = Math.max(digits, String(cell.line).length);
          }
        }
        if (row.left?.kind === "removed") {
          removals++;
        }
        if (row.right?.kind === "added") {
          additions++;
        }
      }
    }
    const gutter = digits ? digits + 3 : 2;
    const leftWidth = Math.floor((width - 3) / 2);
    const rightWidth = width - 3 - leftWidth;
    let base = this.theme.colors.toolPendingBg;
    if (this.error) {
      base = this.theme.colors.toolErrorBg;
    } else if (this.resultKey) {
      base = this.theme.colors.toolSuccessBg;
    }
    return {
      width,
      digits,
      gutter,
      leftWidth,
      rightWidth,
      additions,
      removals,
      sideBySide: leftWidth - gutter >= 40,
      removedBg: mixColors(base, this.theme.colors.toolDiffRemoved, 0.12),
      addedBg: mixColors(base, this.theme.colors.toolDiffAdded, 0.12),
    };
  }

  private renderHeader(layout: Layout): string {
    let statusColor: "error" | "success" | "warning" = "warning";
    if (this.error) {
      statusColor = "error";
    } else if (this.resultKey) {
      statusColor = "success";
    }
    const theme = this.theme;
    let header = theme.fg("toolTitle", theme.bold("edit")) + " " + theme.fg("accent", safe(this.path));
    header += "  " + theme.fg(statusColor, this.status);
    if (this.sections.length) {
      header += "  " + theme.fg("toolDiffAdded", `+${layout.additions}`);
      header += " " + theme.fg("toolDiffRemoved", `−${layout.removals}`);
    }
    return truncateToWidth(header, layout.width);
  }

  private wrapCell(cell: Cell | undefined, width: number, layout: Layout): string[] {
    if (!cell) {
      return [""];
    }
    const text = this.highlightedCells().get(cell) ?? "";
    return wrapTextWithAnsi(text, Math.max(1, width - layout.gutter));
  }

  private renderCell(
    cell: Cell | undefined,
    text: string,
    continuation: boolean,
    width: number,
    layout: Layout,
  ): string {
    if (!cell) {
      return " ".repeat(width);
    }
    const style = cellStyles[cell.kind];
    const mark = continuation ? " " : style.mark;
    const number = continuation ? "" : String(cell.line ?? "");
    let prefix = `${mark} `;
    if (layout.digits > 0) {
      prefix += `${number.padStart(layout.digits)} `;
    }
    const line = pad(this.theme.fg(style.color, prefix) + text + "\x1b[0m", width);
    if (cell.kind === "removed") {
      return this.theme.style(line, { bg: layout.removedBg });
    }
    if (cell.kind === "added") {
      return this.theme.style(line, { bg: layout.addedBg });
    }
    return line;
  }

  private renderPairedRow(row: Row, layout: Layout): string[] {
    const left = this.wrapCell(row.left, layout.leftWidth, layout);
    const right = this.wrapCell(row.right, layout.rightWidth, layout);
    const divider = this.theme.fg("dim", " │ ");
    const output: string[] = [];
    for (let i = 0; i < Math.max(left.length, right.length); i++) {
      const leftLine = this.renderCell(row.left, left[i] ?? "", i > 0, layout.leftWidth, layout);
      const rightLine = this.renderCell(row.right, right[i] ?? "", i > 0, layout.rightWidth, layout);
      output.push(leftLine + divider + rightLine);
    }
    return output;
  }

  private renderUnifiedCell(cell: Cell, layout: Layout): string[] {
    return this.wrapCell(cell, layout.width, layout).map((line, i) => {
      return this.renderCell(cell, line, i > 0, layout.width, layout);
    });
  }

  private renderUnifiedRows(rows: Row[], layout: Layout): string[] {
    const output: string[] = [];
    let start = 0;
    while (start < rows.length) {
      const row = rows[start];
      if (row.left?.kind === "context" && row.right) {
        for (const line of this.renderUnifiedCell(row.right, layout)) {
          output.push(line);
        }
        start++;
        continue;
      }
      let end = start + 1;
      while (end < rows.length && rows[end].left?.kind !== "context") {
        end++;
      }
      // Unified output shows all removals before additions within each change block.
      for (const side of ["left", "right"] as const) {
        for (let i = start; i < end; i++) {
          const cell = rows[i][side];
          if (cell) {
            for (const line of this.renderUnifiedCell(cell, layout)) {
              output.push(line);
            }
          }
        }
      }
      start = end;
    }
    return output;
  }

  private renderBody(layout: Layout): string[] {
    const output: string[] = [];
    if (this.sections.length) {
      let labels = this.theme.fg("dim", "Before / After");
      if (layout.sideBySide) {
        labels = this.theme.fg("dim", pad("Before", layout.leftWidth));
        labels += this.theme.fg("dim", " │ After");
      }
      output.push(labels);
    }
    for (const section of this.sections) {
      let label = truncateToWidth(safe(section.label), layout.width);
      if (layout.sideBySide) {
        label = pad(truncateToWidth(safe(section.label), layout.leftWidth), layout.leftWidth) + " │ ";
      }
      output.push(this.theme.fg("dim", label));
      if (layout.sideBySide) {
        for (const row of section.rows) {
          for (const line of this.renderPairedRow(row, layout)) {
            output.push(line);
          }
        }
      } else {
        for (const line of this.renderUnifiedRows(section.rows, layout)) {
          output.push(line);
        }
      }
    }
    if (this.fallback) {
      const color = this.error ? "error" : "toolOutput";
      for (const line of this.fallback.split(/\r\n|\n/)) {
        for (const part of wrapTextWithAnsi(safe(line), layout.width)) {
          output.push(this.theme.fg(color, part));
        }
      }
    }
    return output;
  }

  render(width: number): string[] {
    width = Math.max(1, Math.floor(width));
    if (this.cached?.width === width) {
      return this.cached.lines;
    }
    const layout = this.layout(width);
    const body = this.renderBody(layout);
    const shown = this.expanded ? body : body.slice(0, 12);
    const output = [this.renderHeader(layout), ...shown];
    if (shown.length < body.length) {
      const remaining = `… ${body.length - shown.length} more rows · ${this.hint}`;
      output.push(this.theme.fg("dim", truncateToWidth(remaining, width)));
    }
    const rendered = output.map((line) => truncateToWidth(line, width));
    this.cached = { width, lines: rendered };
    return rendered;
  }
}

export default function (pi: ExtensionAPI): void {
  const renderers: ToolRenderers = {
    renderShell: "default",
    renderCall(args, theme, context) {
      const view: DiffView = (context.state.sideBySideDiff ??= new DiffView());
      view.updateCall(args, theme, context);
      const container: Container = (context.state.sideBySideDiffCall ??= new Container());
      container.clear();
      container.addChild(view);
      return container;
    },
    renderResult(result, _options, theme, context) {
      const view: DiffView = (context.state.sideBySideDiff ??= new DiffView());
      view.updateCall(context.args, theme, context);
      view.updateResult(result, context);
      // The result owns the view once available, even when another extension replaces the call renderer.
      context.state.sideBySideDiffCall?.clear();
      return view;
    },
  };
  pi.registerToolRenderer((toolName, next) => {
    if (toolName === "edit") {
      return renderers;
    }
    return next();
  });
}
