import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SessionInfo, Theme } from "@earendil-works/pi-coding-agent";
import { SessionBrowserOverlay, type SessionBrowserResult } from "../browser-overlay.ts";
import type { SessionPreview } from "../preview.ts";

function makeMockTheme(): Theme {
  return {
    fg: (_color: string, text: string) => text,
    bg: (_color: string, text: string) => text,
    bold: (text: string) => text,
    italic: (text: string) => text,
    underline: (text: string) => text,
    inverse: (text: string) => text,
    strikethrough: (text: string) => text,
  } as unknown as Theme;
}

function makeSession(id: string, overrides: Partial<SessionInfo> = {}): SessionInfo {
  return {
    path: `/tmp/sessions/${id}.jsonl`,
    id,
    cwd: "/home/dev/project",
    name: `Session ${id}`,
    created: new Date("2026-12-19T10:00:00Z"),
    modified: new Date("2026-12-19T11:00:00Z"),
    messageCount: 10,
    firstMessage: `First ${id}`,
    allMessagesText: `Body ${id}`,
    ...overrides,
  };
}

function makePreview(session: SessionInfo, turnCount: number): SessionPreview {
  return {
    path: session.path,
    metadata: {
      title: session.name ?? session.id,
      cwd: session.cwd,
      model: "anthropic/claude-sonnet-4",
      thinkingLevel: "medium",
      modified: session.modified,
      messageCount: turnCount,
    },
    turns: Array.from({ length: turnCount }, (_, i) => ({
      role: i % 2 === 0 ? "user" : "assistant",
      text: `Turn line ${i + 1}`,
    })),
    truncatedCount: 0,
  };
}

async function flushAsync(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 15));
}

describe("SessionBrowserOverlay", () => {
  it("renders horizontal split when wide and vertical stack when narrow", async () => {
    const s1 = makeSession("alpha", { modified: new Date("2026-12-19T12:00:00Z") });
    const tui = { requestRender() {}, terminal: { rows: 24, columns: 100 } };
    const overlay = new SessionBrowserOverlay(tui, makeMockTheme(), () => {}, {
      debounceMs: 0,
      loadCurrent: async () => [s1],
      loadAll: async () => [s1],
      previewLoader: { load: async (info) => makePreview(info, 4) },
    });

    await flushAsync();

    const wide = overlay.render(100);
    assert.ok(wide.some((line) => line.includes("Session alpha") && line.includes("╭") && line.includes("╮")));
    assert.ok(wide.some((line) => line.includes("╰") && line.includes("╯")));
    assert.ok(wide.some((line) => line.includes("│") && line.includes("Turn line 4")));

    const narrow = overlay.render(60);
    assert.ok(narrow.some((line) => line.includes("╭") && line.includes("╮")));
    assert.ok(narrow.some((line) => line.includes("╰") && line.includes("╯")));
    const listIdx = narrow.findIndex((line) => line.includes("▸ Session alpha"));
    const topBorderIdx = narrow.findIndex((line, i) => i > listIdx && line.includes("╭"));
    const previewIdx = narrow.findIndex((line) => line.includes("Turn line 4"));
    assert.ok(listIdx >= 0 && topBorderIdx > listIdx && previewIdx > topBorderIdx);

    overlay.dispose();
  });

  it("starts preview scrolled to bottom and scrolls up on PageUp", async () => {
    const s1 = makeSession("long");
    const tui = { requestRender() {}, terminal: { rows: 20, columns: 100 } };
    const overlay = new SessionBrowserOverlay(tui, makeMockTheme(), () => {}, {
      debounceMs: 0,
      loadCurrent: async () => [s1],
      loadAll: async () => [s1],
      previewLoader: { load: async (info) => makePreview(info, 30) },
    });

    await flushAsync();

    const initial = overlay.render(100).join("\n");
    assert.match(initial, /Turn line 30/);
    assert.doesNotMatch(initial, /Turn line 1\b/);

    // Scroll up repeatedly to reach the top
    for (let i = 0; i < 15; i++) {
      overlay.handleInput("\x1b[5~"); // PageUp
    }

    const scrolled = overlay.render(100).join("\n");
    assert.match(scrolled, /Turn line 1\b/);
    assert.doesNotMatch(scrolled, /Turn line 30/);

    overlay.dispose();
  });

  it("toggles scope with Tab and calls loadAll", async () => {
    const current = makeSession("local", { cwd: "/home/dev/project" });
    const other = makeSession("remote", { cwd: "/home/dev/other" });
    let loadAllCalls = 0;
    const tui = { requestRender() {}, terminal: { rows: 24, columns: 100 } };
    const overlay = new SessionBrowserOverlay(tui, makeMockTheme(), () => {}, {
      debounceMs: 0,
      loadCurrent: async () => [current],
      loadAll: async () => {
        loadAllCalls++;
        return [current, other];
      },
    });

    await flushAsync();
    assert.equal(loadAllCalls, 0);
    assert.match(overlay.render(100).join("\n"), /Session local/);
    assert.doesNotMatch(overlay.render(100).join("\n"), /Session remote/);

    overlay.handleInput("\t");
    await flushAsync();
    assert.equal(loadAllCalls, 1);
    assert.match(overlay.render(100).join("\n"), /Session remote/);

    overlay.dispose();
  });

  it("filters sessions as you type and restores them on Backspace", async () => {
    const alpha = makeSession("alpha", { modified: new Date("2026-12-19T12:00:00Z") });
    const beta = makeSession("beta", { modified: new Date("2026-12-19T11:00:00Z") });
    const tui = { requestRender() {}, terminal: { rows: 24, columns: 100 } };
    const overlay = new SessionBrowserOverlay(tui, makeMockTheme(), () => {}, {
      debounceMs: 0,
      loadCurrent: async () => [alpha, beta],
      loadAll: async () => [alpha, beta],
    });

    await flushAsync();
    overlay.handleInput("b");
    overlay.handleInput("e");
    const filtered = overlay.render(100).join("\n");
    assert.match(filtered, /Session beta/);
    assert.doesNotMatch(filtered, /Session alpha/);

    overlay.handleInput("\x7f"); // Backspace
    overlay.handleInput("\x7f"); // Backspace
    const restored = overlay.render(100).join("\n");
    assert.match(restored, /Session alpha/);
    assert.match(restored, /Session beta/);

    overlay.dispose();
  });

  it("cancels on Enter for current session, switches on Enter for other, and cancels on Esc", async () => {
    const current = makeSession("curr", { modified: new Date("2026-12-19T12:00:00Z") });
    const other = makeSession("other", { modified: new Date("2026-12-19T11:00:00Z") });
    const tui = { requestRender() {}, terminal: { rows: 24, columns: 100 } };

    let r1: SessionBrowserResult | undefined;
    const o1 = new SessionBrowserOverlay(tui, makeMockTheme(), (r) => (r1 = r), {
      debounceMs: 0,
      currentSessionPath: current.path,
      loadCurrent: async () => [current, other],
      loadAll: async () => [current, other],
    });
    await flushAsync();
    assert.match(o1.render(100).join("\n"), /\[current\]/);
    o1.handleInput("\r");
    assert.deepEqual(r1, { action: "cancel" });

    let r2: SessionBrowserResult | undefined;
    const o2 = new SessionBrowserOverlay(tui, makeMockTheme(), (r) => (r2 = r), {
      debounceMs: 0,
      currentSessionPath: current.path,
      loadCurrent: async () => [current, other],
      loadAll: async () => [current, other],
    });
    await flushAsync();
    o2.handleInput("\x1b[B"); // Down to "other"
    o2.handleInput("\r");
    assert.deepEqual(r2, { action: "switch", path: other.path });

    let r3: SessionBrowserResult | undefined;
    const o3 = new SessionBrowserOverlay(tui, makeMockTheme(), (r) => (r3 = r), {
      debounceMs: 0,
      currentSessionPath: current.path,
      loadCurrent: async () => [current, other],
      loadAll: async () => [current, other],
    });
    await flushAsync();
    o3.handleInput("\x1b"); // Esc
    assert.deepEqual(r3, { action: "cancel" });
  });

  it("fits strictly within short terminal height budget and keeps footer", async () => {
    const s1 = makeSession("short");
    const tui = { requestRender() {}, terminal: { rows: 10, columns: 100 } };
    const overlay = new SessionBrowserOverlay(tui, makeMockTheme(), () => {}, {
      debounceMs: 0,
      loadCurrent: async () => [s1],
      loadAll: async () => [s1],
      previewLoader: { load: async (info) => makePreview(info, 20) },
    });

    await flushAsync();
    const lines = overlay.render(100);
    assert.equal(lines.length, 8);
    assert.ok((lines[0] ?? "").startsWith("╭") && (lines[0] ?? "").endsWith("╮"));
    assert.ok((lines[lines.length - 1] ?? "").startsWith("╰") && (lines[lines.length - 1] ?? "").endsWith("╯"));
    assert.match(lines[lines.length - 2] ?? "", /Esc close/);
    assert.match(lines.join("\n"), /Turn line 20/);

    overlay.dispose();
  });

  it("accepts bracketed paste and emoji in search and removes emoji on Backspace", async () => {
    const alpha = makeSession("alpha", {
      name: "Alpha 🚀",
      modified: new Date("2026-12-19T12:00:00Z"),
    });
    const beta = makeSession("beta", {
      name: "Beta Notes",
      modified: new Date("2026-12-19T11:00:00Z"),
    });
    const tui = { requestRender() {}, terminal: { rows: 24, columns: 100 } };
    const overlay = new SessionBrowserOverlay(tui, makeMockTheme(), () => {}, {
      debounceMs: 0,
      loadCurrent: async () => [alpha, beta],
      loadAll: async () => [alpha, beta],
    });

    await flushAsync();
    overlay.handleInput("\x1b[200~beta\x1b[201~");
    assert.match(overlay.render(100).join("\n"), /Beta Notes/);
    assert.doesNotMatch(overlay.render(100).join("\n"), /Alpha 🚀/);

    for (let i = 0; i < 4; i++) {
      overlay.handleInput("\x7f");
    }
    overlay.handleInput("🚀");
    assert.match(overlay.render(100).join("\n"), /Alpha 🚀/);
    assert.doesNotMatch(overlay.render(100).join("\n"), /Beta Notes/);

    overlay.handleInput("\x7f"); // removes full emoji code point
    assert.match(overlay.render(100).join("\n"), /Beta Notes/);

    overlay.dispose();
  });

  it("keeps the tail of a long search query visible next to the cursor", async () => {
    const tui = { requestRender() {}, terminal: { rows: 24, columns: 40 } };
    const overlay = new SessionBrowserOverlay(tui, makeMockTheme(), () => {}, {
      debounceMs: 0,
      initialQuery: "prefix-very-long-search-query-tailend",
      loadCurrent: async () => [],
      loadAll: async () => [],
    });

    await flushAsync();
    const searchLine = overlay.render(40).find((line) => line.includes("Search:")) ?? "";
    assert.match(searchLine, /tailend▏/);
    assert.doesNotMatch(searchLine, /prefix-/);

    overlay.dispose();
  });

  it("routes mouse wheel events to list or preview in wide and narrow layouts", async () => {
    const s1 = makeSession("first", { modified: new Date("2026-12-19T12:00:00Z") });
    const s2 = makeSession("second", { modified: new Date("2026-12-19T11:00:00Z") });
    const tui = { requestRender() {}, terminal: { rows: 16, columns: 100 } };
    const overlay = new SessionBrowserOverlay(tui, makeMockTheme(), () => {}, {
      debounceMs: 0,
      loadCurrent: async () => [s1, s2],
      loadAll: async () => [s1, s2],
      previewLoader: { load: async (info) => makePreview(info, 25) },
    });

    await flushAsync();
    overlay.render(100);

    // Wide layout: wheel on right pane scrolls preview up without moving selection
    overlay.handleMouse({
      type: "wheel",
      button: "none",
      x: 80,
      y: 5,
      screenX: 80,
      screenY: 5,
      width: 100,
      height: 13,
      shift: false,
      alt: false,
      ctrl: false,
      wheelDelta: -10,
    });
    const afterPreviewWheel = overlay.render(100).join("\n");
    assert.match(afterPreviewWheel, /▸ Session first/);
    assert.doesNotMatch(afterPreviewWheel, /Turn line 25/);

    // Wide layout: wheel on left pane moves selection down
    overlay.handleMouse({
      type: "wheel",
      button: "none",
      x: 5,
      y: 5,
      screenX: 5,
      screenY: 5,
      width: 100,
      height: 13,
      shift: false,
      alt: false,
      ctrl: false,
      wheelDelta: 1,
    });
    await flushAsync();
    assert.match(overlay.render(100).join("\n"), /▸ Session second/);

    // Narrow layout: wheel above divider moves selection back up
    overlay.render(60);
    overlay.handleMouse({
      type: "wheel",
      button: "none",
      x: 10,
      y: 3,
      screenX: 10,
      screenY: 3,
      width: 60,
      height: 13,
      shift: false,
      alt: false,
      ctrl: false,
      wheelDelta: -1,
    });
    await flushAsync();
    assert.match(overlay.render(60).join("\n"), /▸ Session first/);

    overlay.dispose();
  });

  it("ignores stale out-of-order preview responses", async () => {
    const s1 = makeSession("slow", { modified: new Date("2026-12-19T12:00:00Z") });
    const s2 = makeSession("fast", { modified: new Date("2026-12-19T11:00:00Z") });

    let resolveSlow!: (preview: SessionPreview) => void;
    const slowPromise = new Promise<SessionPreview>((resolve) => {
      resolveSlow = resolve;
    });

    const tui = { requestRender() {}, terminal: { rows: 24, columns: 100 } };
    const overlay = new SessionBrowserOverlay(tui, makeMockTheme(), () => {}, {
      debounceMs: 0,
      loadCurrent: async () => [s1, s2],
      loadAll: async () => [s1, s2],
      previewLoader: {
        load: async (info) => {
          if (info.id === "slow") {
            return slowPromise;
          }
          return {
            ...makePreview(info, 1),
            turns: [{ role: "assistant", text: "FAST_PREVIEW_TEXT" }],
          };
        },
      },
    });

    await flushAsync();
    overlay.handleInput("\x1b[B"); // Move to "fast"
    await flushAsync();
    assert.match(overlay.render(100).join("\n"), /FAST_PREVIEW_TEXT/);

    // Now resolve the older slow preview — it must be ignored
    resolveSlow({
      ...makePreview(s1, 1),
      turns: [{ role: "assistant", text: "STALE_PREVIEW_TEXT" }],
    });
    await flushAsync();

    const rendered = overlay.render(100).join("\n");
    assert.match(rendered, /FAST_PREVIEW_TEXT/);
    assert.doesNotMatch(rendered, /STALE_PREVIEW_TEXT/);

    overlay.dispose();
  });
});
