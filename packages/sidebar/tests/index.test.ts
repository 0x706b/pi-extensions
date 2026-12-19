import assert from "node:assert/strict";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { ExtensionCommandContext, SessionEntry, SlashCommandInfo, Theme } from "@earendil-works/pi-coding-agent";
import { Text, TuiAltScreen, type Component, type Terminal, type TUI } from "@earendil-works/pi-tui";
import type { SidebarSplit } from "../sidebar-split.ts";

type TestTui = TUI & {
  layoutRoot?: Component;
  setLayoutRoot(component: Component | undefined): void;
};

const root = fileURLToPath(new URL("../", import.meta.resolve("@earendil-works/pi-coding-agent")));
const { loadExtensions, createExtensionRuntime } = await import(
  pathToFileURL(join(root, "dist/core/extensions/loader.js")).href
);
const extensionPath = fileURLToPath(new URL("../index.ts", import.meta.url));
const theme = { fg: (_color: string, text: string) => text, bold: (text: string) => text } as Theme;

class NullTerminal implements Terminal {
  columns = 160;
  rows = 50;
  kittyProtocolActive = false;
  start(): void {}
  stop(): void {}
  async drainInput(): Promise<void> {}
  write(): void {}
  moveBy(): void {}
  hideCursor(): void {}
  showCursor(): void {}
  clearLine(): void {}
  clearFromCursor(): void {}
  clearScreen(): void {}
  setTitle(): void {}
  setProgress(): void {}
  setProgramStatus(): void {}
}

async function setup(t: TestContext, mode = "tui", initial: SessionEntry[] = []) {
  const runtime = createExtensionRuntime();
  const entries = [...initial];
  let leaf = "leaf-a";
  let branch: SessionEntry[] = [];
  const commands: SlashCommandInfo[] = [
    {
      name: "skill:sample",
      source: "skill",
      description: "A sample skill",
      sourceInfo: {
        path: "/tmp/sample/SKILL.md",
        scope: "user",
        source: "fixture",
        origin: "top-level",
      },
    },
    {
      name: "review",
      source: "prompt",
      description: "Review code",
      sourceInfo: { path: "/tmp/review.md", scope: "user", source: "fixture", origin: "top-level" },
    },
  ];
  runtime.getCommands = () => commands;
  runtime.getAllTools = () => [];
  runtime.appendEntry = (customType: string, data: unknown) => {
    entries.push({
      type: "custom",
      id: `settings-${entries.length}`,
      parentId: null,
      timestamp: new Date().toISOString(),
      customType,
      data,
    });
  };
  const loaded = await loadExtensions([extensionPath], process.cwd(), undefined, runtime);
  assert.deepEqual(loaded.errors, []);
  assert.equal(loaded.extensions.length, 1);
  const extension = loaded.extensions[0];
  assert.equal(extension.tools.size, 0);
  assert.equal(extension.handlers.has("mcp_servers_change"), false, "must not claim MCP connection ownership");
  const command = extension.commands.get("sidebar");
  assert.ok(command);
  const terminal = new NullTerminal();
  const tui = new TuiAltScreen(terminal) as unknown as TestTui;
  const chat = new Text("native chat and editor", 0, 0);
  tui.setLayoutRoot(chat);
  let widget: (Component & { dispose?(): void }) | undefined;
  const notifications: { message: string; type: string }[] = [];
  const selections: string[][] = [];
  let selection: string | undefined;
  const details: string[] = [];
  let detailCompletion: Promise<void> | undefined;
  let branchReads = 0;
  const ctx = {
    mode,
    cwd: "/tmp",
    thinkingLevel: "medium",
    model: { id: "test-model", contextWindow: 200000 },
    modelRegistry: { isUsingOAuth: () => false },
    isIdle: () => true,
    isProjectTrusted: () => false,
    getContextUsage: () => ({ tokens: 12000, percent: 6, contextWindow: 200000 }),
    sessionManager: {
      getEntries: () => entries,
      getBranch: () => {
        branchReads++;
        return branch;
      },
      getLeafId: () => leaf,
      getSessionId: () => "session-a",
      getSessionName: () => "My session",
      buildContextEntries: () => [],
    },
    ui: {
      theme,
      setWidget(key: string, factory: ((tui: TUI, theme: Theme) => Component & { dispose?(): void }) | undefined) {
        assert.equal(key, "pi-sidebar-host");
        widget?.dispose?.();
        widget = factory?.(tui, theme);
      },
      setEditorComponent() {
        assert.fail("must not replace the editor");
      },
      setFooter() {
        assert.fail("must not replace the footer");
      },
      setTheme() {
        assert.fail("must not replace the theme");
      },
      notify: (message: string, type: string) => notifications.push({ message, type }),
      select: async (_title: string, choices: string[]) => {
        selections.push(choices);
        return selection;
      },
      custom: async (factory: (tui: TUI, theme: Theme, keys: unknown, done: () => void) => Component) => {
        const component = factory(tui, theme, {}, () => {});
        details.push(component.render(80).join("\n"));
        await detailCompletion;
      },
    },
  } as unknown as ExtensionCommandContext;
  async function emit(name: string, event: Record<string, unknown> = {}) {
    for (const handler of extension.handlers.get(name) ?? []) {
      await handler({ type: name, ...event }, ctx);
    }
  }
  t.after(async () => {
    await emit("session_shutdown");
    widget?.dispose?.();
    tui.stop({ preserveScreen: true });
  });
  await emit("session_start");
  return {
    runtime,
    ctx,
    tui,
    terminal,
    chat,
    entries,
    notifications,
    selections,
    details,
    emit,
    run: (args: string) => command.handler(args, { ...ctx }),
    widget: () => widget,
    choose: (value?: string) => {
      selection = value;
    },
    waitForDetails: (completion?: Promise<void>) => {
      detailCompletion = completion;
    },
    setBranch: (value: SessionEntry[]) => {
      branch = value;
      leaf = `leaf-${leaf}`;
    },
    branchReads: () => branchReads,
  };
}

function pane(tui: TestTui): Component {
  const split = tui.layoutRoot as SidebarSplit;
  assert.ok(split.children[1]);
  return split.children[1];
}

test("loads through Pi and mounts alongside the original editor without a widget row", async (t) => {
  const app = await setup(t);
  assert.notEqual(app.tui.layoutRoot, app.chat);
  assert.equal((app.tui.layoutRoot as SidebarSplit).children[0], app.chat);
  assert.deepEqual(app.widget()?.render(100), []);
  const lines = pane(app.tui).render(32).join("\n");
  assert.match(lines, /test-model/);
  assert.match(lines, /CONTEXT/);
  assert.match(lines, /SPEED/);
  assert.match(lines, /CACHE/);
  assert.match(lines, /MCP/);
  assert.doesNotMatch(lines, /Preview/);
  await app.emit("session_shutdown");
  assert.equal(app.tui.layoutRoot, app.chat);
});

test("commands persist and restore validated preferences in session entries", async (t) => {
  const app = await setup(t);
  await app.run("width 35%");
  await app.run("style compact");
  await app.run("tokens on");
  await app.run("fold skills");
  await app.run("off");
  const last = app.entries.at(-1);
  assert.equal(last?.type, "custom");
  assert.deepEqual(last.type === "custom" && last.data, {
    hidden: true,
    width: 35,
    style: "compact",
    tokenDetails: true,
    folds: { mcp: false, skills: true, prompts: false },
  });
  const before = app.entries.length;
  for (const input of [
    "width 81",
    "width -1",
    "width NaN",
    "style unknown",
    "tokens yes",
    "fold constructor",
    "on extra",
    "width 30 extra",
  ]) {
    await app.run(input);
    assert.equal(app.notifications.at(-1)?.type, "error");
  }
  assert.equal(app.entries.length, before);
  await app.emit("session_start");
  assert.doesNotMatch(app.tui.layoutRoot!.render(160).join("\n"), /CONTEXT/);
  await app.run("on");
  assert.match(app.tui.layoutRoot!.render(160).join("\n"), /CONTEXT/);
  assert.match(pane(app.tui).render(56).join("\n"), /sample/);
});

test("headless modes do not mount UI, read session state, or save preferences", async (t) => {
  for (const mode of ["rpc", "print"]) {
    const app = await setup(t, mode);
    assert.equal(app.widget(), undefined);
    assert.equal(app.tui.layoutRoot, app.chat);
    assert.equal(app.branchReads(), 0);
    await app.run("on");
    await app.emit("resources_discover");
    assert.equal(app.entries.length, 0);
    assert.match(app.notifications.at(-1)!.message, /terminal mode/);
  }
});

test("resource commands and usage details work with a distinct command context", async (t) => {
  const app = await setup(t);
  app.choose("review");
  await app.run("prompts");
  assert.deepEqual(app.selections, [["review"]]);
  assert.match(app.details.at(-1)!, /Review code/);
  app.choose("sample");
  await app.run("skills");
  assert.match(app.details.at(-1)!, /SKILL.md/);
  await app.run("usage");
  assert.match(app.details.at(-1)!, /Active-branch usage/);
});

test("keyboard MCP inspection includes the same call activity and errors as clicking", async (t) => {
  const app = await setup(t);
  app.runtime.mcpServers.register({
    name: "sidebar-test",
    config: { command: "test" },
    extensionPath: "fixture",
  });
  app.runtime.getAllTools = () => [
    {
      name: "mcp__sidebar_test__search",
      namespace: { name: "mcp__sidebar_test", aliases: ["sidebar-test"] },
    },
  ];
  await app.emit("tool_execution_start", {
    toolCallId: "call-a",
    toolName: "mcp__sidebar_test__search",
    args: {},
  });
  await app.emit("tool_execution_end", {
    toolCallId: "call-a",
    toolName: "mcp__sidebar_test__search",
    isError: true,
    durationMs: 10,
    result: { content: [{ type: "text", text: "Search failed" }] },
  });
  app.choose("sidebar-test");
  await app.run("mcp");
  const keyboardDetails = app.details.at(-1)!;
  assert.match(keyboardDetails, /Calls this session: 1/);
  assert.match(keyboardDetails, /Last error: Search failed/);
  assert.match(keyboardDetails, /configuration, not connection status/);
  await app.run("fold mcp");
  const component = pane(app.tui);
  const y = component.render(32).findIndex((line) => line.includes("sidebar-test"));
  assert.ok(y >= 0);
  component.handleMouse?.({
    type: "click",
    button: "left",
    x: 2,
    y,
    screenX: 130,
    screenY: y,
    width: 32,
    height: 50,
    shift: false,
    alt: false,
    ctrl: false,
  });
  assert.match(app.details.at(-1)!, /Calls this session: 1/);
  assert.match(app.details.at(-1)!, /Last error: Search failed/);
});

test("branch navigation restores skill evidence and reload keeps the native root", async (t) => {
  const app = await setup(t);
  await app.run("fold skills");
  app.setBranch([
    {
      type: "message",
      id: "a",
      parentId: null,
      timestamp: "",
      message: {
        role: "assistant",
        content: [
          {
            type: "toolCall",
            id: "read-1",
            name: "read",
            arguments: { path: "/tmp/sample/SKILL.md" },
          },
        ],
      },
    },
    {
      type: "message",
      id: "b",
      parentId: "a",
      timestamp: "",
      message: {
        role: "toolResult",
        toolCallId: "read-1",
        toolName: "read",
        content: [],
        isError: false,
        timestamp: 0,
      },
    },
  ] as SessionEntry[]);
  await app.emit("session_tree");
  assert.match(pane(app.tui).render(32).join("\n"), /1 Loaded/);
  app.setBranch([]);
  await app.emit("session_tree");
  assert.match(pane(app.tui).render(32).join("\n"), /0 Loaded/);
  await app.emit("session_start");
  assert.equal((app.tui.layoutRoot as SidebarSplit).children[0], app.chat);
});

test("later layout owners keep their root through updates and shutdown", async (t) => {
  const app = await setup(t);
  const successor = new Text("other extension", 0, 0);
  app.tui.setLayoutRoot(successor);
  await app.emit("model_select");
  await app.run("off");
  await app.emit("session_shutdown");
  assert.equal(app.tui.layoutRoot, successor);
});

test("small terminals retain the native main pane without allocating sidebar columns", async (t) => {
  const app = await setup(t);
  app.terminal.columns = 99;
  const split = app.tui.layoutRoot as SidebarSplit;
  assert.doesNotMatch(split.render(99).join("\n"), /CONTEXT/);
  app.terminal.columns = 160;
  app.terminal.rows = 29;
  assert.doesNotMatch(split.render(160).join("\n"), /CONTEXT/);
  app.terminal.rows = 30;
  assert.match(split.render(160).join("\n"), /CONTEXT/);
});

test("a stale context stops the dashboard clock and restores its owned layout", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const app = await setup(t);
  Object.defineProperty(app.ctx, "mode", {
    get() {
      throw new Error("stale context");
    },
  });
  assert.doesNotThrow(() => t.mock.timers.tick(1000));
  assert.equal(app.tui.layoutRoot, app.chat);
  assert.doesNotThrow(() => t.mock.timers.tick(10000));
});

test("session reset releases a pending inspector without an old completion unlocking a new one", async (t) => {
  const app = await setup(t);
  let closeFirst!: () => void;
  app.waitForDetails(
    new Promise<void>((resolve) => {
      closeFirst = resolve;
    }),
  );
  const first = app.run("usage");
  assert.equal(app.details.length, 1);
  await app.emit("session_start");
  let closeSecond!: () => void;
  app.waitForDetails(
    new Promise<void>((resolve) => {
      closeSecond = resolve;
    }),
  );
  const second = app.run("usage");
  assert.equal(app.details.length, 2);
  closeFirst();
  await first;
  await app.run("usage");
  assert.equal(app.details.length, 2, "the second inspector still owns the interaction");
  closeSecond();
  await second;
  app.waitForDetails();
  await app.run("usage");
  assert.equal(app.details.length, 3);
});
