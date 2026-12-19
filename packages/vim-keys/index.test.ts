import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stripVTControlCharacters } from "node:util";
import type { EditorTheme, TUI } from "@earendil-works/pi-tui";
import extension, { VimEditor } from "./index.ts";

const root = fileURLToPath(new URL("../", import.meta.resolve("@earendil-works/pi-coding-agent")));
const host = createRequire(joinPath(root, "package.json"));
const { KeybindingsManager } = await import(pathToFileURL(joinPath(root, "dist/core/keybindings.js")).href);
const { setKittyProtocolActive, visibleWidth } = (await import(
  pathToFileURL(host.resolve("@earendil-works/pi-tui")).href
)) as typeof import("@earendil-works/pi-tui");

function joinPath(...parts: string[]): string {
  return parts.join("/").replace(/\/+/g, "/");
}

function createEditor(text = ""): {
  editor: VimEditor;
  escapes: number[];
  submitted: string[];
} {
  const tui = {
    terminal: { rows: 24, columns: 80 },
    requestRender() {},
  } as unknown as TUI;

  const theme: EditorTheme = {
    borderColor: (s) => s,
    selectList: {
      selectedPrefix: (s) => s,
      selectedText: (s) => s,
      description: (s) => s,
      scrollInfo: (s) => s,
      noMatch: (s) => s,
    },
  };

  const kb = new KeybindingsManager();
  const editor = new VimEditor(tui, theme, kb);
  const escapes: number[] = [];
  const submitted: string[] = [];
  editor.onEscape = () => escapes.push(1);
  editor.onSubmit = (value) => submitted.push(value);
  if (text) {
    editor.setText(text);
  }
  editor.render(40);
  return { editor, escapes, submitted };
}

function sendKeys(editor: VimEditor, ...keys: string[]): void {
  for (const key of keys) {
    editor.handleInput(key);
  }
}

test("mode switching and Escape handling", () => {
  const { editor, escapes } = createEditor();
  sendKeys(editor, "a", "b");
  assert.equal(editor.getText(), "ab");

  // Escape in insert -> normal without calling onEscape
  sendKeys(editor, "\x1b");
  assert.equal(escapes.length, 0);
  assert.ok(editor.render(40).at(-1)!.endsWith(" NORMAL "));

  // Escape with pending operator cancels pending without calling onEscape
  sendKeys(editor, "d");
  assert.ok(editor.render(40).at(-1)!.endsWith(" NORMAL d "));
  sendKeys(editor, "\x1b");
  assert.equal(escapes.length, 0);
  assert.ok(editor.render(40).at(-1)!.endsWith(" NORMAL "));

  // Escape in normal with no pending operator forwards to onEscape
  sendKeys(editor, "\x1b");
  assert.equal(escapes.length, 1);
});

test("insert entry keys (i, a, I, A, o, O)", () => {
  // i inserts at cursor
  {
    const { editor } = createEditor("helo");
    sendKeys(editor, "\x1b", "h", "i", "l");
    assert.equal(editor.getText(), "helo".slice(0, 3) + "l" + "o");
  }

  // a mid-line moves right before inserting; at EOL on multiline buffer stays on same line
  {
    const { editor } = createEditor("ab\ncd");
    sendKeys(editor, "\x1b", "k", "0", "a", "X");
    assert.equal(editor.getText(), "aXb\ncd");

    // Move to EOL of line 0 and press a: should append to line 0, not wrap to line 1
    sendKeys(editor, "\x1b", "$", "a", "!");
    assert.equal(editor.getText(), "aXb!\ncd");
  }

  // I inserts at first non-blank, A appends at end of line
  {
    const { editor } = createEditor("  hello");
    sendKeys(editor, "\x1b", "I", "X");
    assert.equal(editor.getText(), "  Xhello");
    sendKeys(editor, "\x1b", "A", "!");
    assert.equal(editor.getText(), "  Xhello!");
  }

  // o opens line below, O opens line above (including line 0)
  {
    const { editor } = createEditor("first\nsecond");
    sendKeys(editor, "\x1b", "k", "o", "mid");
    assert.equal(editor.getText(), "first\nmid\nsecond");

    sendKeys(editor, "\x1b", "k", "O", "top");
    assert.equal(editor.getText(), "top\nfirst\nmid\nsecond");
  }
});

test("motions (h/j/k/l, w/b, 0/$/^, gg/G), Kitty CSI-u, and key release", () => {
  const { editor } = createEditor("  alpha beta\ngamma\ndelta");
  sendKeys(editor, "\x1b", "g", "g");
  assert.deepEqual(editor.getCursor(), { line: 0, col: 0 });

  sendKeys(editor, "^");
  assert.deepEqual(editor.getCursor(), { line: 0, col: 2 });

  sendKeys(editor, "w");
  assert.equal(editor.getCursor().line, 0);
  assert.ok(editor.getCursor().col > 2);

  sendKeys(editor, "b");
  assert.deepEqual(editor.getCursor(), { line: 0, col: 2 });

  sendKeys(editor, "$");
  assert.deepEqual(editor.getCursor(), { line: 0, col: "  alpha beta".length });

  sendKeys(editor, "0");
  assert.deepEqual(editor.getCursor(), { line: 0, col: 0 });

  sendKeys(editor, "G");
  assert.deepEqual(editor.getCursor(), { line: 2, col: 0 });

  sendKeys(editor, "k", "l", "l");
  assert.deepEqual(editor.getCursor(), { line: 1, col: 2 });

  sendKeys(editor, "h");
  assert.deepEqual(editor.getCursor(), { line: 1, col: 1 });

  sendKeys(editor, "j");
  assert.deepEqual(editor.getCursor(), { line: 2, col: 1 });

  // Kitty CSI-u 'h' (\x1b[104u) moves left, and key release (\x1b[104;1:3u) is ignored
  setKittyProtocolActive(true);
  try {
    sendKeys(editor, "\x1b[104u");
    assert.deepEqual(editor.getCursor(), { line: 2, col: 0 });

    sendKeys(editor, "\x1b[108;1:3u"); // 'l' release
    assert.deepEqual(editor.getCursor(), { line: 2, col: 0 });
  } finally {
    setKittyProtocolActive(false);
  }
});

test("normal mode 'e' motion", () => {
  // Start/middle of word, single-char word, and punctuation boundaries
  {
    const { editor } = createEditor("foo.bar a  baz");
    sendKeys(editor, "\x1b", "0", "e"); // 'foo' -> index 2 ('o')
    assert.deepEqual(editor.getCursor(), { line: 0, col: 2 });
    sendKeys(editor, "e"); // '.' -> index 3 ('.')
    assert.deepEqual(editor.getCursor(), { line: 0, col: 3 });
    sendKeys(editor, "e"); // 'bar' -> index 6 ('r')
    assert.deepEqual(editor.getCursor(), { line: 0, col: 6 });
    sendKeys(editor, "e"); // 'a' -> index 8 ('a')
    assert.deepEqual(editor.getCursor(), { line: 0, col: 8 });
    sendKeys(editor, "e"); // 'baz' -> index 13 ('z')
    assert.deepEqual(editor.getCursor(), { line: 0, col: 13 });
    sendKeys(editor, "e"); // at end of buffer -> stays put
    assert.deepEqual(editor.getCursor(), { line: 0, col: 13 });
  }

  // Middle of word and crossing lines with blank line and leading whitespace
  {
    const { editor } = createEditor("hi\n\n  there");
    sendKeys(editor, "\x1b", "g", "g", "e"); // 'hi' -> index 1 ('i')
    assert.deepEqual(editor.getCursor(), { line: 0, col: 1 });
    sendKeys(editor, "e"); // crosses blank line and spaces to 'there' -> (2, 6)
    assert.deepEqual(editor.getCursor(), { line: 2, col: 6 });
    sendKeys(editor, "0", "l", "l", "l", "e"); // from middle of 'there' -> (2, 6)
    assert.deepEqual(editor.getCursor(), { line: 2, col: 6 });
  }

  // Empty buffer -> stays put without error
  {
    const { editor } = createEditor("");
    sendKeys(editor, "\x1b", "e");
    assert.deepEqual(editor.getCursor(), { line: 0, col: 0 });
  }
});

test("single-key and operator edits (x, X, D, C, s, S, dd, cc, dw, cw, db, d$, d0, u, p)", () => {
  // x, X, D, C, s, S
  {
    const { editor } = createEditor("abcdef");
    sendKeys(editor, "\x1b", "0", "x");
    assert.equal(editor.getText(), "bcdef");
    sendKeys(editor, "l", "X");
    assert.equal(editor.getText(), "cdef");
    sendKeys(editor, "l", "D");
    assert.equal(editor.getText(), "c");
    sendKeys(editor, "0", "s", "z");
    assert.equal(editor.getText(), "z");
    sendKeys(editor, "\x1b", "S", "new");
    assert.equal(editor.getText(), "new");
    sendKeys(editor, "\x1b", "0", "l", "C", "OW");
    assert.equal(editor.getText(), "nOW");
  }

  // dd on middle, last, empty, and single line
  {
    const { editor } = createEditor("one\ntwo\n\nfour");
    sendKeys(editor, "\x1b", "g", "g", "j", "d", "d"); // delete "two"
    assert.equal(editor.getText(), "one\n\nfour");
    sendKeys(editor, "d", "d"); // delete empty middle line
    assert.equal(editor.getText(), "one\nfour");
    sendKeys(editor, "G", "d", "d"); // delete last line
    assert.equal(editor.getText(), "one");
    sendKeys(editor, "d", "d"); // single line clears content
    assert.equal(editor.getText(), "");
  }

  // cc on non-empty and empty line
  {
    const { editor } = createEditor("one\n\nthree");
    sendKeys(editor, "\x1b", "g", "g", "c", "c", "ONE");
    assert.equal(editor.getText(), "ONE\n\nthree");
    sendKeys(editor, "\x1b", "j", "c", "c", "TWO");
    assert.equal(editor.getText(), "ONE\nTWO\nthree");
  }

  // dw, cw, db, d$, d0, u, p, and unmapped printable chars swallowed
  {
    const { editor } = createEditor("one two three four");
    sendKeys(editor, "\x1b", "0", "d", "w");
    assert.equal(editor.getText(), " two three four");
    sendKeys(editor, "c", "w", "TWO");
    assert.equal(editor.getText(), "TWO three four");
    sendKeys(editor, "\x1b", "$", "d", "b");
    assert.equal(editor.getText(), "TWO three ");
    sendKeys(editor, "p"); // yank last killed ("four")
    assert.equal(editor.getText(), "TWO three four");
    sendKeys(editor, "u"); // undo yank
    assert.equal(editor.getText(), "TWO three ");
    sendKeys(editor, "h", "d", "$");
    assert.equal(editor.getText(), "TWO three");
    sendKeys(editor, "d", "0");
    assert.equal(editor.getText(), "");
  }

  // Unmapped printable characters are ignored in normal mode
  {
    const { editor } = createEditor("abc");
    sendKeys(editor, "\x1b", "q", "z", "y");
    assert.equal(editor.getText(), "abc");
  }
});

test("Enter in normal mode submits and returns to insert mode", () => {
  const { editor, submitted } = createEditor("send me");
  sendKeys(editor, "\x1b", "\r");
  assert.deepEqual(submitted, ["send me"]);
  assert.ok(editor.render(40).at(-1)!.endsWith(" INSERT "));
});

test("bottom border mode indicator width and narrow terminal safety", () => {
  const { editor } = createEditor("hi");
  const checkWidth = (width: number) => {
    const lines = editor.render(width);
    assert.equal(visibleWidth(stripVTControlCharacters(lines.at(-1)!)), width);
  };

  checkWidth(30);
  sendKeys(editor, "\x1b");
  checkWidth(30);
  sendKeys(editor, "d");
  checkWidth(30);

  // Narrow width smaller than label should not throw or exceed width
  const narrow = editor.render(5);
  assert.ok(visibleWidth(stripVTControlCharacters(narrow.at(-1)!)) <= 5);
});

test("extension registers session_start and sets VimEditor", () => {
  const handlers: Record<string, (event: unknown, ctx: unknown) => void> = {};
  let installedFactory: ((tui: TUI, theme: EditorTheme, kb: unknown) => unknown) | undefined;

  extension({
    on(event: string, fn: (event: unknown, ctx: unknown) => void) {
      handlers[event] = fn;
    },
  } as never);

  assert.equal(typeof handlers.session_start, "function");
  handlers.session_start(
    {},
    {
      ui: {
        setEditorComponent(factory: typeof installedFactory) {
          installedFactory = factory;
        },
      },
    },
  );

  assert.equal(typeof installedFactory, "function");
  const created = installedFactory!(
    { terminal: { rows: 24, columns: 80 }, requestRender() {} } as unknown as TUI,
    {
      borderColor: (s) => s,
      selectList: {} as EditorTheme["selectList"],
    },
    new KeybindingsManager(),
  );
  assert.ok(created instanceof VimEditor);
  assert.equal(created.embedWorkingStatus, true);
});
