import { CustomEditor, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Editor, decodePrintableKey, isKeyRelease, matchesKey, truncateToWidth } from "@earendil-works/pi-tui";

type Mode = "insert" | "normal";
type PendingOp = "" | "d" | "c" | "g";

const NORMAL_MOTIONS: Record<string, string> = {
  h: "\x1b[D",
  j: "\x1b[B",
  k: "\x1b[A",
  l: "\x1b[C",
  w: "\x1bf",
  b: "\x1bb",
  "0": "\x01",
  $: "\x05",
};

const OPERATOR_MOTIONS: Record<string, string> = {
  w: "\x1bd",
  b: "\x17",
  $: "\x0b",
  "0": "\x15",
};

export class VimEditor extends CustomEditor {
  private mode: Mode = "insert";
  private pending: PendingOp = "";

  // shortcut: dispatches pi-tui's default key sequences because Editor's edit methods are private; resolve via getKeybindings() if custom remaps matter
  private sendEditor(seq: string): void {
    Editor.prototype.handleInput.call(this, seq);
  }

  private moveToFirstNonBlank(): void {
    this.sendEditor("\x01");
    const line = this.getLines()[this.getCursor().line] ?? "";
    const match = line.match(/^\s*/);
    const targetCol = match && match[0].length < line.length ? match[0].length : 0;
    while (this.getCursor().col < targetCol) {
      const prevCol = this.getCursor().col;
      this.sendEditor("\x1b[C");
      if (this.getCursor().col === prevCol) break;
    }
  }

  private moveToWordEnd(): void {
    const classify = (ch: string): 0 | 1 | 2 => (/\s/.test(ch) ? 0 : /\w/.test(ch) ? 1 : 2);
    const lines = this.getLines();
    const start = this.getCursor();
    let l = start.line;
    let c = start.col + 1;

    while (l < lines.length) {
      const line = lines[l] ?? "";
      if (c >= line.length) {
        l++;
        c = 0;
        continue;
      }
      if (classify(line[c]!) !== 0) break;
      c++;
    }
    if (l >= lines.length) return;

    const line = lines[l] ?? "";
    const cls = classify(line[c]!);
    while (c + 1 < line.length && classify(line[c + 1]!) === cls) {
      c++;
    }

    while (this.getCursor().line < l) {
      const prev = this.getCursor();
      this.sendEditor("\x1b[B");
      const next = this.getCursor();
      if (next.line === prev.line && next.col === prev.col) break;
    }
    if (this.getCursor().col > c) {
      this.sendEditor("\x01");
    }
    while (this.getCursor().col < c) {
      const prev = this.getCursor();
      this.sendEditor("\x1b[C");
      const next = this.getCursor();
      if (next.line === prev.line && next.col === prev.col) break;
    }
  }

  private jumpToEdgeLine(direction: "top" | "bottom"): void {
    const seq = direction === "top" ? "\x1b[A" : "\x1b[B";
    while (direction === "top" ? this.getCursor().line > 0 : this.getCursor().line < this.getLines().length - 1) {
      const prev = this.getCursor();
      this.sendEditor(seq);
      const next = this.getCursor();
      if (next.line === prev.line && next.col === prev.col) break;
    }
    this.sendEditor("\x01");
  }

  private clearCurrentLineContent(): void {
    this.sendEditor("\x01");
    const line = this.getLines()[this.getCursor().line] ?? "";
    if (line.length > 0) {
      this.sendEditor("\x0b");
    }
  }

  private handlePendingOperator(op: Exclude<PendingOp, "">, ch: string): void {
    if (op === "g") {
      if (ch === "g") {
        this.jumpToEdgeLine("top");
      }
      return;
    }

    if (ch === op) {
      this.clearCurrentLineContent();
      if (op === "d") {
        const lines = this.getLines();
        if (lines.length > 1) {
          const isLast = this.getCursor().line >= lines.length - 1;
          this.sendEditor(isLast ? "\x7f" : "\x1b[3~");
          this.sendEditor("\x01");
        }
      } else {
        this.mode = "insert";
      }
      return;
    }

    const seq = OPERATOR_MOTIONS[ch];
    if (seq) {
      this.sendEditor(seq);
      if (op === "c") {
        this.mode = "insert";
      }
    }
  }

  handleInput(data: string): void {
    if (isKeyRelease(data) && this.mode === "normal") {
      return;
    }

    if (matchesKey(data, "escape")) {
      if (this.isShowingAutocomplete()) {
        super.handleInput(data);
        return;
      }
      if (this.mode === "insert") {
        this.mode = "normal";
        this.pending = "";
        return;
      }
      if (this.pending) {
        this.pending = "";
        return;
      }
      super.handleInput(data);
      return;
    }

    if (this.mode === "insert") {
      super.handleInput(data);
      return;
    }

    if (matchesKey(data, "enter") || matchesKey(data, "return")) {
      this.pending = "";
      this.mode = "insert";
      super.handleInput(data);
      return;
    }

    const ch = decodePrintableKey(data) ?? (data.length === 1 && data.charCodeAt(0) >= 32 ? data : undefined);
    if (ch === undefined) {
      this.pending = "";
      super.handleInput(data);
      return;
    }

    if (this.pending !== "") {
      const op = this.pending;
      this.pending = "";
      this.handlePendingOperator(op, ch);
      return;
    }

    if (ch === "d" || ch === "c" || ch === "g") {
      this.pending = ch;
      return;
    }

    const motion = NORMAL_MOTIONS[ch];
    if (motion) {
      this.sendEditor(motion);
      return;
    }

    switch (ch) {
      case "e":
        this.moveToWordEnd();
        return;
      case "^":
        this.moveToFirstNonBlank();
        return;
      case "G":
        this.jumpToEdgeLine("bottom");
        return;
      case "i":
        this.mode = "insert";
        return;
      case "a": {
        const cursor = this.getCursor();
        const line = this.getLines()[cursor.line] ?? "";
        if (cursor.col < line.length) {
          this.sendEditor("\x1b[C");
        }
        this.mode = "insert";
        return;
      }
      case "I":
        this.moveToFirstNonBlank();
        this.mode = "insert";
        return;
      case "A":
        this.sendEditor("\x05");
        this.mode = "insert";
        return;
      case "o":
        this.sendEditor("\x05");
        this.sendEditor("\n");
        this.mode = "insert";
        return;
      case "O":
        this.sendEditor("\x01");
        this.sendEditor("\n");
        this.sendEditor("\x1b[A");
        this.mode = "insert";
        return;
      case "x":
        this.sendEditor("\x1b[3~");
        return;
      case "X":
        this.sendEditor("\x7f");
        return;
      case "D":
        this.sendEditor("\x0b");
        return;
      case "C":
        this.sendEditor("\x0b");
        this.mode = "insert";
        return;
      case "s":
        this.sendEditor("\x1b[3~");
        this.mode = "insert";
        return;
      case "S":
        this.clearCurrentLineContent();
        this.mode = "insert";
        return;
      case "u":
        this.sendEditor("\x1f");
        return;
      case "p":
        this.sendEditor("\x19");
        return;
    }
  }

  protected override renderBottomBorder(width: number, hiddenLineCount: number): string {
    const border = super.renderBottomBorder(width, hiddenLineCount);
    const label = this.mode === "normal" ? ` NORMAL${this.pending ? ` ${this.pending}` : ""} ` : " INSERT ";
    if (width < label.length) {
      return border;
    }
    return truncateToWidth(border, width - label.length, "") + label;
  }
}

export default function (pi: ExtensionAPI) {
  pi.on("session_start", (_event, ctx) => {
    ctx.ui.setEditorComponent((tui, theme, kb) => new VimEditor(tui, theme, kb, { embedWorkingStatus: true }));
  });
}
