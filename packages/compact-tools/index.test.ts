import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, type TestContext } from "node:test";
import type { Terminal } from "@earendil-works/pi-tui";
import { renderStickySummary, StickyHeaders } from "./sticky-header.ts";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stripVTControlCharacters } from "node:util";

// Match the workspace's pinned Pi version without requiring a global CLI.
const root = fileURLToPath(new URL("../", import.meta.resolve("@earendil-works/pi-coding-agent")));
const host = createRequire(join(root, "package.json"));
const { loadExtensions } = await import(pathToFileURL(join(root, "dist/core/extensions/loader.js")).href);
const { createAllToolRenderers } = await import(pathToFileURL(join(root, "dist/core/tools/renderers/index.js")).href);
const { createInteractiveTuiReference } = await import(
  pathToFileURL(join(root, "dist/modes/interactive/tui-renderer.js")).href
);
const { highlightCode, initTheme, theme } = await import(
  pathToFileURL(join(root, "dist/modes/interactive/theme/theme.js")).href
);
const { ToolExecutionComponent } = await import(
  pathToFileURL(join(root, "dist/modes/interactive/components/tool-execution.js")).href
);
const { Box, Container, HStack, ScrollView, Text, TuiAltScreen, TuiMainScreen, VStack, sliceByColumn, visibleWidth } =
  (await import(pathToFileURL(host.resolve("@earendil-works/pi-tui")).href)) as typeof import("@earendil-works/pi-tui");
initTheme("dark");
const agentDir = mkdtempSync(join(tmpdir(), "compact-tools-test-"));
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
process.env.PI_CODING_AGENT_DIR = agentDir;
after(() => {
  if (previousAgentDir === undefined) {
    delete process.env.PI_CODING_AGENT_DIR;
  } else {
    process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  }
  rmSync(agentDir, { recursive: true, force: true });
});
const configPath = join(agentDir, "extensions", "compact-tools", "config.json");
const extensionPath = fileURLToPath(new URL("./index.ts", import.meta.url));
const loaded = await loadExtensions([extensionPath], process.cwd());
assert.deepEqual(loaded.errors, []);
assert.equal(loaded.extensions.length, 1);
assert.equal(loaded.extensions[0].tools.size, 0, "Must not override tool execution");
const resolve = loaded.extensions[0].toolRenderers[0];
const builtins = createAllToolRenderers();
const compact = (name: string) => resolve(name, () => builtins[name]);
const text = (value: string) => ({ content: [{ type: "text", text: value }] });
const context = (extra: Record<string, unknown> = {}) => ({
  args: {},
  state: {},
  lastComponent: undefined,
  toolCallId: "test",
  cwd: process.cwd(),
  invalidate() {},
  executionStarted: true,
  argsComplete: true,
  isPartial: false,
  expanded: false,
  showImages: false,
  isError: false,
  durationMs: 1,
  outputPad: 0,
  keyHint: () => "ctrl+o to expand",
  keyText: () => "ctrl+o",
  ...extra,
});
const render = (component: any, width = 80) => stripVTControlCharacters(component.render(width).join("\n"));
const result = (name: string, value: any, extra = {}, expanded = false) =>
  compact(name).renderResult(value, { expanded, isPartial: false }, theme, context(extra));

async function selectSetting(choice: string | undefined, mode = "tui") {
  const notifications: string[] = [];
  let reloads = 0;
  await loaded.extensions[0].commands.get("compact-tools").handler("", {
    mode,
    ui: {
      select: async () => choice,
      notify: (message: string) => notifications.push(message),
    },
    reload: async () => {
      reloads++;
    },
  });
  return { notifications, reloads };
}

// Run from the workspace root: pnpm --filter compact-tools test

test("preserves specialized renderers and supplies a fallback without registering tools", () => {
  const specialized = { renderCall: () => new Text("question", 0, 0) };
  assert.equal(
    resolve("ask_user_question", () => specialized),
    specialized,
  );
  assert.equal(
    resolve("subagent", () => specialized),
    specialized,
  );
  assert.equal(
    resolve("constructor", () => specialized),
    specialized,
  );
  assert.equal(resolve("future_text_tool", () => undefined).renderShell, "self");
  for (const name of [...Object.keys(builtins), "fffind", "ffgrep"]) {
    assert.equal(compact(name).renderShell, "self");
  }
});

test("TUI setting persists external override and replaces collapsed and expanded renderers", async () => {
  const specialized = {
    renderShell: "default",
    renderCall() {
      throw new Error("Must not call external header renderer");
    },
    renderResult() {
      throw new Error("Must not call external result renderer");
    },
  };
  assert.deepEqual(await selectSetting("Override external renderers (text only)"), {
    notifications: [],
    reloads: 1,
  });
  assert.deepEqual(JSON.parse(readFileSync(configPath, "utf8")), { overrideExternal: true });

  try {
    const reloaded = await loadExtensions([extensionPath], process.cwd());
    assert.deepEqual(reloaded.errors, []);
    assert.equal(reloaded.extensions[0].toolRenderers[0]("external_tool", () => specialized).renderShell, "self");
    const renderer = resolve("external_tool", () => specialized);
    assert.equal(renderer.renderShell, "self");
    assert.match(render(renderer.renderCall({}, theme, context())), /✓ external_tool/);

    const value = text("first\nsecond\nthird\nfourth");
    const collapsed = renderer.renderResult(value, { expanded: false, isPartial: false }, theme, context());
    assert.doesNotMatch(render(collapsed), /fourth/);
    const expanded = renderer.renderResult(
      value,
      { expanded: true, isPartial: false },
      theme,
      context({ expanded: true }),
    );
    assert.match(render(expanded), /fourth/);
  } finally {
    assert.deepEqual(await selectSetting("Preserve external renderers"), {
      notifications: [],
      reloads: 1,
    });
  }

  assert.equal(
    resolve("external_tool", () => specialized),
    specialized,
  );
});

test("canceling, unchanged selections, and non-TUI use do not save or reload", async () => {
  const before = readFileSync(configPath, "utf8");
  assert.deepEqual(await selectSetting(undefined), { notifications: [], reloads: 0 });
  assert.deepEqual(await selectSetting("Preserve external renderers"), {
    notifications: [],
    reloads: 0,
  });
  assert.deepEqual(await selectSetting(undefined, "rpc"), {
    notifications: ["/compact-tools requires TUI mode"],
    reloads: 0,
  });
  assert.equal(readFileSync(configPath, "utf8"), before);
});

test("save failures report an error without changing the setting or reloading", async () => {
  const temporaryPath = `${configPath}.${process.pid}.tmp`;
  mkdirSync(temporaryPath);
  try {
    const response = await selectSetting("Override external renderers (text only)");
    assert.equal(response.reloads, 0);
    assert.match(response.notifications[0], /Could not save compact tool settings/);
    assert.deepEqual(JSON.parse(readFileSync(configPath, "utf8")), { overrideExternal: false });
    const specialized = { renderShell: "default" };
    assert.equal(
      resolve("external_tool", () => specialized),
      specialized,
    );
  } finally {
    rmSync(temporaryPath, { recursive: true });
  }
});

test("invalid settings fail explicitly instead of silently overriding user preferences", async () => {
  const before = readFileSync(configPath, "utf8");
  try {
    for (const value of ["not JSON", '{"overrideExternal":"yes"}']) {
      writeFileSync(configPath, value);
      const invalid = await loadExtensions([extensionPath], process.cwd());
      assert.equal(invalid.errors.length, 1);
      assert.equal(readFileSync(configPath, "utf8"), value);
    }
  } finally {
    writeFileSync(configPath, before);
  }
});

test("side-by-side diffs render only when expanded and survive collapse cycles", async () => {
  const diffPath = fileURLToPath(new URL("../side-by-side-diff/index.ts", import.meta.url));
  const combined = await loadExtensions([extensionPath, diffPath], process.cwd());
  assert.deepEqual(combined.errors, []);
  const resolvers = combined.extensions.flatMap((extension: any) => extension.toolRenderers ?? []);
  function resolveAt(index = 0): any {
    return index < resolvers.length ? resolvers[index]("edit", () => resolveAt(index + 1)) : builtins.edit;
  }
  const args = {
    path: "example.ts",
    edits: [{ oldText: "const oldValue = 1;", newText: "const newValue = 2;" }],
  };
  const row = new ToolExecutionComponent(
    "edit",
    "diff-test",
    args,
    { outputPad: 0 },
    resolveAt(),
    { requestRender() {} },
    process.cwd(),
  );
  row.setArgsComplete();
  row.updateResult({
    ...text("Applied"),
    isError: false,
    details: {
      patch: "--- a/example.ts\n+++ b/example.ts\n@@ -1 +1 @@\n-const oldValue = 1;\n+const newValue = 2;\n",
      diff: "-1 const oldValue = 1;\n+1 const newValue = 2;",
    },
  });
  assert.match(render(row, 140), /Changes applied/);
  assert.doesNotMatch(render(row, 140), /Before|oldValue|newValue/);
  for (let cycle = 0; cycle < 2; cycle++) {
    row.setExpanded(true);
    assert.match(render(row, 140), /Before[\s\S]*After[\s\S]*oldValue[\s\S]*newValue/);
    const lines = render(row, 140).split("\n");
    const labels = lines.findIndex((line: string) => line.includes("Before") && line.includes("After"));
    assert.equal(
      lines[labels + 1].indexOf("│"),
      lines[labels].indexOf("│"),
      "Hunk label must retain the column divider",
    );
    row.setExpanded(false);
    assert.doesNotMatch(render(row, 140), /Before|oldValue|newValue/);
  }

  // The viewer must also work alone, without duplicating the diff in both slots.
  const standalone = combined.extensions[1].toolRenderers[0]("edit", () => builtins.edit);
  const standaloneRow = new ToolExecutionComponent(
    "edit",
    "standalone-diff",
    args,
    { outputPad: 0 },
    standalone,
    { requestRender() {} },
    process.cwd(),
  );
  standaloneRow.setArgsComplete();
  assert.match(render(standaloneRow, 140), /Proposed[\s\S]*oldValue/);
  standaloneRow.updateResult({
    ...text("Applied"),
    isError: false,
    details: {
      patch: "--- a/example.ts\n+++ b/example.ts\n@@ -1 +1 @@\n-const oldValue = 1;\n+const newValue = 2;\n",
    },
  });
  assert.equal((render(standaloneRow, 140).match(/Before/g) ?? []).length, 1);
  assert.match(render(standaloneRow, 140), /Applied[\s\S]*newValue/);
});

test("tool headers have a dim divider only when expanded", () => {
  for (const expanded of [false, true]) {
    for (const width of [20, 80, 140]) {
      const header = compact("bash").renderCall({ command: "echo test" }, theme, context({ expanded, outputPad: 1 }));
      const lines = header.render(width);
      if (expanded) {
        assert.equal(lines[0], " " + theme.fg("dim", "─".repeat(width - 1)));
      } else {
        assert.doesNotMatch(render(header, width), /─/);
      }
      assert.match(stripVTControlCharacters(lines[expanded ? 1 : 0]), /✓ Run echo test/);
      for (const line of lines) assert.ok(visibleWidth(line) <= width);
    }
  }
});

test("headers handle partial arguments, markers, multiline commands, and search targets", () => {
  const renderer = compact("bash");
  assert.match(render(renderer.renderCall(undefined, theme, context({ isPartial: true }))), /^● Run/m);
  assert.match(
    render(renderer.renderCall({ command: "echo one\necho two" }, theme, context())),
    /✓ Run echo one ↵ echo two/,
  );
  assert.match(render(renderer.renderCall({}, theme, context({ isError: true }))), /^× Run/m);
  assert.match(
    render(compact("ffgrep").renderCall({ pattern: "needle", path: "src/" }, theme, context())),
    /Search needle in src\//,
  );
  assert.match(render(renderer.renderCall({ command: "echo ".repeat(40) }, theme, context()), 40), /to expand/);
});

test("ctx_execute headers show code with multiline expansion and clipping", () => {
  const native = new Text("native output", 0, 0);
  const renderer = resolve("ctx_execute", () => ({
    renderCall() {
      throw new Error("Must use the compact command header");
    },
    renderResult: () => native,
  }));
  const args = { language: "shell", code: "echo one\necho two", intent: "Run commands" };
  assert.match(render(renderer.renderCall(args, theme, context())), /✓ Run echo one ↵ echo two/);
  assert.match(
    render(renderer.renderCall(args, theme, context({ expanded: true }))),
    /✓ Run shell\s*\n│ echo one\s*\n│ echo two/,
  );
  assert.match(render(renderer.renderCall(undefined, theme, context({ isPartial: true }))), /^● Run/m);

  const wide = renderer.renderCall({ code: "界".repeat(80) }, theme, context());
  assert.match(render(wide, 40), /to expand/);
  for (const line of wide.render(40)) {
    assert.ok(visibleWidth(line) <= 40);
  }
  assert.equal(renderer.renderResult(text("output"), { expanded: true, isPartial: false }, theme, context()), native);
});

test("ctx_execute syntax colors use the supplied language only in expanded headers", () => {
  const renderer = compact("ctx_execute");
  const title = `${theme.fg("success", "✓")} ${theme.fg("toolTitle", "Run")}`;
  for (const [language, code] of [
    ["shell", 'echo "hello"'],
    ["javascript", "const value = 42;"],
    ["typescript", "const value: number = 42;"],
    ["python", 'print("hello")'],
  ]) {
    const args = { language, code };
    const highlighted = highlightCode(code, language === "shell" ? "bash" : language).join("\n");
    assert.notEqual(highlighted, theme.fg("mdCodeBlock", code), `${language} must have syntax colors`);
    const expanded = renderer.renderCall(args, theme, context({ expanded: true }));
    assert.deepEqual(expanded.render(80).slice(1), [
      ...new Text(`${title} ${theme.fg("dim", language)}`, 0, 0).render(80),
      ...new Text(highlighted, 0, 0).render(78).map((line) => theme.fg("dim", "│ ") + line),
    ]);
    assert.equal(render(expanded).split("\n")[1].trimEnd(), `✓ Run ${language}`);
    assert.equal(render(expanded).split("\n")[2].trimEnd(), `│ ${code}`);
    assert.deepEqual(renderer.renderCall(args, theme, context()).render(80), [`${title} ${theme.fg("muted", code)}`]);
  }
});

test("ctx_execute language fallbacks and partial arguments remain readable", () => {
  const renderer = compact("ctx_execute");
  const code = 'const value = "hello";';
  const title = `${theme.fg("success", "✓")} ${theme.fg("toolTitle", "Run")}`;
  for (const language of [undefined, "", "pyth", "not-a-language", "powershell", null, 42, {}, []]) {
    const header = renderer.renderCall({ language, code }, theme, context({ expanded: true }));
    const label = typeof language === "string" && language ? ` ${theme.fg("dim", language)}` : "";
    assert.deepEqual(header.render(80).slice(1), [
      ...new Text(title + label, 0, 0).render(80),
      ...new Text(theme.fg("mdCodeBlock", code), 0, 0).render(78).map((line) => theme.fg("dim", "│ ") + line),
    ]);
    assert.equal(render(header).split("\n")[1].trimEnd(), `✓ Run${stripVTControlCharacters(label)}`);
    assert.equal(render(header).split("\n")[2].trimEnd(), `│ ${code}`);
  }
  for (const args of [undefined, {}, { language: "python" }, { language: 42, code: 42 }]) {
    const header = renderer.renderCall(args, theme, context({ expanded: true, isPartial: true }));
    assert.equal(render(header).split("\n")[1].trimEnd(), "● Run");
    assert.ok(header.render(80)[1].includes(theme.fg("muted", "●")));
  }
  const partial = renderer.renderCall(
    { language: "javascript", code: 'const value = "' },
    theme,
    context({ expanded: true, isPartial: true }),
  );
  assert.equal(render(partial).split("\n")[1].trimEnd(), "● Run javascript");
  assert.equal(render(partial).split("\n")[2].trimEnd(), '│ const value = "');
});

test("ctx_execute highlighting preserves sanitized multiline code, padding, and wrapping", () => {
  const renderer = compact("ctx_execute");
  const code = '\x1b[41m\x1b]0;unsafe-title\x07const value = "界界界";\x1b[0m\n\tconsole.log(value);\x00\r';
  const sanitized = 'const value = "界界界";\n  console.log(value);';
  const title = `${theme.fg("error", "×")} ${theme.fg("toolTitle", "Run")}`;
  const args = { language: "javascript", code };
  const expanded = renderer.renderCall(args, theme, context({ expanded: true, isError: true, outputPad: 1 }));
  const highlighted = highlightCode(sanitized, "javascript").join("\n");
  for (const width of [1, 2, 3, 4, 12, 40, 120]) {
    const lines = expanded.render(width);
    const pad = " ".repeat(Math.min(1, width - 1));
    assert.equal(lines[0], pad + theme.fg("dim", "─".repeat(width - pad.length)));
    const titleLines = new Text(`${title} ${theme.fg("dim", "javascript")}`, 1, 0).render(width);
    assert.deepEqual(lines.slice(1, 1 + titleLines.length), titleLines);
    if (width >= 5) {
      assert.deepEqual(
        lines.slice(1 + titleLines.length),
        new Text(highlighted, 0, 0)
          .render(Math.max(1, width - 4))
          .map((line) => pad + theme.fg("dim", "│ ") + line + pad),
      );
    }
    if (width >= 12) {
      assert.ok(
        lines.slice(1 + titleLines.length).every((line: string) => stripVTControlCharacters(line).startsWith(" │ ")),
      );
    }
    for (const line of lines) assert.ok(visibleWidth(line) <= width);
    assert.doesNotMatch(lines.join("\n"), /\x1b\[41m|unsafe-title|[\x00\x07\t\r]/);
  }
  assert.equal(
    render(expanded, 120)
      .split("\n")
      .slice(2)
      .map((line) => line.trimEnd())
      .join("\n"),
    sanitized
      .split("\n")
      .map((line) => ` │ ${line}`)
      .join("\n"),
  );
  assert.deepEqual(renderer.renderCall(args, theme, context({ isError: true, outputPad: 1 })).render(120), [
    ` ${title} ${theme.fg("muted", sanitized).replace(/\n/g, " ↵ ")}`,
    ` ${theme.fg("dim", "    ctrl+o to expand")}`,
  ]);
});

test("summarizes reads, empty results, images, and edits", () => {
  assert.match(render(result("read", text("one\ntwo\n"))), /2 lines returned/);
  assert.match(render(result("read", text(""))), /0 lines returned/);
  assert.match(render(result("bash", text(""))), /Done/);
  assert.match(
    render(result("read", { content: [{ type: "image", data: "", mimeType: "image/png" }] })),
    /1 image\(s\)/,
  );
  assert.match(render(result("edit", { ...text("Applied"), details: { diff: "-1 old\n+1 new" } })), /Changes applied/);
  assert.match(render(result("bash", text(""), { isError: true })), /Tool failed/);
});

test("multiline previews align continuation lines and detect clipping at their indentation", () => {
  const component = result("bash", text("a\n12345\n  c"), { outputPad: 1 });
  assert.equal(render(component), "   └ a\n     12345\n       c");
  assert.equal(component.render(9).length, 4, "Clipped continuation lines must show the expand hint");
});

test("write rows preview written content and retain it across expand/collapse cycles", () => {
  const row = new ToolExecutionComponent(
    "write",
    "write-test",
    {
      path: "example.ts",
      content: "const first = 1;\nconst second = 2;\nconst third = 3;\nconst fourth = 4;\n",
    },
    { outputPad: 1 },
    compact("write"),
    { requestRender() {} },
    process.cwd(),
  );
  row.setArgsComplete();
  row.markExecutionStarted();
  row.updateResult({ ...text("Successfully wrote to example.ts"), isError: false });
  for (let cycle = 0; cycle < 2; cycle++) {
    const collapsed = render(row);
    assert.match(collapsed, /✓ Write example.ts[\s\S]*const first = 1;[\s\S]*const third = 3;/);
    assert.doesNotMatch(collapsed, /const fourth/);
    assert.match(collapsed, /to expand/);
    row.setExpanded(true);
    assert.match(render(row), /const first = 1;[\s\S]*const fourth = 4;/);
    assert.doesNotMatch(row.render(80).join("\n"), /\x1b\[(?:4[0-7]|48|10[0-7])(?:;|m)/);
    row.setExpanded(false);
  }
});

test("write output highlights known file types in collapsed and expanded views", () => {
  const source = "const first = 1;\nconst second = 2;";
  const highlighted = highlightCode(source, "typescript");
  assert.notEqual(highlighted.join("\n"), source);
  for (const pathKey of ["path", "file_path"]) {
    const args = { [pathKey]: "example.ts", content: source };
    assert.deepEqual(result("write", text("Successfully wrote"), { args }, true).render(80), [
      ...new Text(highlighted.join("\n"), 0, 0).render(80),
    ]);
    assert.deepEqual(result("write", text("Successfully wrote"), { args }).render(80), [
      theme.fg("muted", `  └ ${highlighted[0]}`),
      theme.fg("muted", `    ${highlighted[1]}`),
    ]);
  }
  for (const expanded of [false, true]) {
    for (const path of ["example.unknown-extension", "example.txt"]) {
      const args = { path, content: source };
      const output = result("write", text("Successfully wrote"), { args }, expanded).render(80);
      const expected = expanded
        ? new Text(source, 0, 0).render(80)
        : [theme.fg("muted", `  └ const first = 1;`), theme.fg("muted", `    const second = 2;`)];
      assert.deepEqual(output, expected);
    }
    const failed = result(
      "write",
      text("permission denied"),
      { args: { path: "example.ts", content: source }, isError: true },
      expanded,
    );
    assert.equal(render(failed).trimEnd(), expanded ? "permission denied" : "  └ permission denied");
  }
});

test("write previews handle missing content and sanitize source without hiding failures", () => {
  for (const expanded of [false, true]) {
    for (const args of [undefined, {}, { content: 42 }, { content: "" }]) {
      const component = result("write", text("Successfully wrote to empty.txt"), { args }, expanded);
      assert.match(render(component), /Successfully wrote/);
    }
    const args = {
      path: "example.ts",
      content: "\x1b[41m\x1b]0;unsafe-title\x07first\x1b[0m\n\t界界界\x00",
    };
    const component = result("write", text("Successfully wrote to example.txt"), { args, outputPad: 1 }, expanded);
    assert.match(render(component), /first[\s\S]*界界界/);
    assert.doesNotMatch(component.render(80).join("\n"), /\x1b\[41m|unsafe-title|[\x00\x07\t]/);
    for (const width of [12, 80]) {
      for (const line of component.render(width)) assert.ok(visibleWidth(line) <= width);
    }
    const failed = result("write", text("permission denied"), { args, isError: true }, expanded);
    assert.match(render(failed), /permission denied/);
    assert.doesNotMatch(render(failed), /first|界/);
  }
});

test("partial status takes precedence over errors in headers and empty results", () => {
  const header = compact("bash").renderCall({}, theme, context({ isPartial: true, isError: true }));
  assert.match(render(header), /^● Run/m);
  assert.ok(header.render(80)[0].includes(theme.fg("muted", "●")));

  const renderer = compact("read");
  for (const isError of [false, true]) {
    const component = renderer.renderResult(
      text(""),
      { expanded: false, isPartial: true },
      theme,
      context({ isError }),
    );
    assert.equal(render(component), "  └ Running…");
  }
});

test("fallback summaries preserve image, diff, and error precedence", () => {
  const image = { type: "image", data: "", mimeType: "image/png" };
  assert.equal(render(result("bash", { content: [image] })), "  └ 1 image(s)");
  assert.equal(render(result("bash", { content: [image] }, { isError: true })), "  └ Tool failed");
  assert.equal(
    render(result("edit", { ...text("denied"), details: { diff: "-1 old\n+1 new" } }, { isError: true })),
    "  └ denied\n    ctrl+o to expand",
  );

  const renderer = resolve("future_text_tool", () => undefined);
  const value = {
    content: [...text("output").content, image],
    details: {
      diff: "-1 old\n+1 new",
      truncation: { truncated: true },
      imageUnsupportedByModel: "test-model",
    },
  };
  const expanded = renderer.renderResult(value, { expanded: true, isPartial: false }, theme, context());
  assert.equal(
    render(expanded)
      .split("\n")
      .map((line: string) => line.trimEnd())
      .join("\n"),
    "-1 old\n+1 new\n1 image(s)\nTool output truncated\ntest-model does not support images; it saw a placeholder instead",
  );
});

test("caps previews and keeps real errors distinct from error-looking successful text", () => {
  const output = render(result("bash", text("first\nsecond\nthird\nfourth")));
  assert.match(output, /first\n    second\n    third/);
  assert.doesNotMatch(output, /fourth/);
  assert.match(output, /ctrl\+o to expand/);
  assert.match(render(result("read", text("permission denied"), { isError: true })), /permission denied/);
  assert.match(render(result("read", text("Error is a class name"))), /1 lines returned/);
});

test("keeps truncation and unsupported-image warnings visible", () => {
  const value = {
    ...text("first\nsecond\nthird\nfourth"),
    details: {
      truncation: { truncated: true },
      fullOutputPath: "/tmp/full-output",
      imageUnsupportedByModel: "test-model",
    },
  };
  const output = render(result("bash", value), 120);
  assert.match(output, /Tool output truncated · \/tmp\/full-output/);
  assert.match(output, /test-model does not support images/);
});

test("clips wide Unicode and control sequences within terminal width", () => {
  const value = text("\x1b[41m\x1b]0;unsafe-title\x07界界界\tlong output\x1b[0m");
  for (const width of [0, 1, 4, 12, 40]) {
    const component = result("bash", value);
    for (const line of component.render(width)) assert.ok(visibleWidth(line) <= width);
    const header = compact("bash").renderCall({ command: "界".repeat(80) }, theme, context({ outputPad: 1 }));
    for (const line of header.render(width)) assert.ok(visibleWidth(line) <= width);
  }
  assert.doesNotMatch(result("bash", value).render(120).join("\n"), /\x1b\[41m|unsafe-title/);
  assert.match(render(result("bash", text("x".repeat(100))), 40), /to expand/);
});

test("delegates expanded rendering with a separate cache across collapse cycles", () => {
  const seen: any[] = [];
  const native = new Text("native output", 0, 0);
  const renderer = resolve("bash", () => ({
    renderResult(_result: any, _options: any, _theme: any, ctx: any) {
      seen.push(ctx.lastComponent);
      return native;
    },
  }));
  const ctx = context();
  const value = text("output");
  renderer.renderResult(value, { expanded: false, isPartial: false }, theme, ctx);
  assert.equal(renderer.renderResult(value, { expanded: true, isPartial: false }, theme, ctx), native);
  renderer.renderResult(value, { expanded: false, isPartial: false }, theme, ctx);
  assert.equal(renderer.renderResult(value, { expanded: true, isPartial: false }, theme, ctx), native);
  assert.deepEqual(seen, [undefined, native]);
});

test("integrates with Pi tool rows without panel backgrounds and retains full output and diffs", () => {
  for (const name of ["bash", "read", "edit", "future_text_tool"]) {
    const row = new ToolExecutionComponent(
      name,
      "test",
      { path: "test.txt", command: "echo test" },
      { outputPad: 0 },
      compact(name),
      { requestRender() {} },
      process.cwd(),
    );
    row.markExecutionStarted();
    assert.match(render(row), /●/);
    row.updateResult({
      ...text("first\nsecond\nthird\nfourth"),
      isError: false,
      details: name === "edit" ? { diff: "-1 old\n+1 new" } : undefined,
    });
    assert.match(render(row), /✓/);
    assert.doesNotMatch(row.render(80).join("\n"), /\x1b\[(?:4[0-7]|48|10[0-7])(?:;|m)/);
    row.setExpanded(true);
    assert.match(render(row), name === "edit" ? /old[\s\S]*new/ : /fourth/);
    row.setExpanded(false);
    row.updateResult({ ...text("denied"), isError: true });
    assert.match(render(row), /×[\s\S]*denied/);
    assert.doesNotMatch(row.render(80).join("\n"), /\x1b\[(?:4[0-7]|48|10[0-7])(?:;|m)/);
  }
});

class StickyTerminal implements Terminal {
  columns = 60;
  rows = 12;
  kittyProtocolActive = false;
  input = (_data: string) => {};
  start(input: (data: string) => void, _resize: () => void): void {
    this.input = input;
  }
  stop(): void {}
  async drainInput(): Promise<void> {}
  write(_data: string): void {}
  moveBy(_lines: number): void {}
  hideCursor(): void {}
  showCursor(): void {}
  clearLine(): void {}
  clearFromCursor(): void {}
  clearScreen(): void {}
  setTitle(_title: string): void {}
  setProgress(_active: boolean): void {}
  setProgramStatus(): void {}
}

function stickyFixture(t: TestContext, command = "example.txt", renderers = compact("future_text_tool")) {
  const terminal = new StickyTerminal();
  const tui = new TuiAltScreen(terminal);
  let active = tui;
  const reference = createInteractiveTuiReference(() => active);
  const prototype = Object.getPrototypeOf(tui);
  const originalCompositor = prototype.compositeScrollToEndIndicator;
  const notifications: string[] = [];
  let widget: any;
  for (const handler of loaded.extensions[0].handlers.get("session_start") ?? []) {
    handler(
      {},
      {
        mode: "tui",
        ui: {
          setWidget(key: string, factory: any, options: any) {
            assert.equal(key, "compact-tools-sticky-header");
            assert.equal(options.placement, "belowEditor");
            widget = factory(reference, theme);
          },
          notify(message: string) {
            notifications.push(message);
          },
        },
      },
    );
  }
  assert(widget);
  assert.deepEqual(widget.render(60), []);
  const chat = new Container();
  chat.addChild(new Text("prefix\n".repeat(4) + "prefix", 0, 0));
  const row = new ToolExecutionComponent(
    "future_text_tool",
    "sticky-test",
    { command },
    { outputPad: 0, showImages: false },
    renderers,
    tui,
    process.cwd(),
  );
  row.markExecutionStarted();
  row.updateResult({ ...text(Array.from({ length: 40 }, (_, i) => `output-${i}`).join("\n")), isError: false });
  row.setExpanded(true);
  chat.addChild(row);
  const after = new Text(Array.from({ length: 25 }, (_, i) => `after-${i}`).join("\n"), 0, 0);
  chat.addChild(after);
  const document = new Container();
  document.addChild(chat);
  const scroll = new ScrollView(document, { primary: true, scrollbar: "always" });
  const main = new VStack([
    { component: scroll, basis: 0, grow: 1, minSize: 1 },
    new Text("editor\nfooter", 0, 0),
    widget,
  ]);
  tui.setLayoutRoot(main);
  t.after(() => {
    widget.dispose();
    tui.stop({ preserveScreen: true });
  });
  tui.start();
  tui.renderNow();
  function screen(top?: number) {
    if (top !== undefined) {
      scroll.scrollTo(top);
    }
    tui.renderNow();
    const lines = tui.getScreenLines();
    assert(lines.every((line) => visibleWidth(line) <= terminal.columns));
    assert.deepEqual(notifications, []);
    return lines.map((line) => stripVTControlCharacters(line).replace(/[│┃]$/, ""));
  }
  return {
    terminal,
    tui,
    prototype,
    originalCompositor,
    widget,
    chat,
    row,
    after,
    scroll,
    main,
    notifications,
    screen,
    switchReference(renderer: any) {
      active = renderer;
    },
  };
}

test("sticky summaries use only their rendered rows, capped at three with ellipsis and Unicode widths", () => {
  assert.deepEqual(
    renderStickySummary(new Text("✓ Read file", 0, 0), 40).map((line) => line.trimEnd()),
    ["✓ Read file"],
  );
  assert.deepEqual(
    renderStickySummary(new Text("one\ntwo", 0, 0), 40).map((line) => line.trimEnd()),
    ["one", "two"],
  );
  assert.deepEqual(
    renderStickySummary(new Text("one\ntwo\nthree\nfour", 0, 0), 5).map((line) =>
      stripVTControlCharacters(line).trimEnd(),
    ),
    ["one", "two", "thre…"],
  );
  for (const width of [1, 2, 5, 12, 30]) {
    const lines = renderStickySummary(new Text("✓ Read " + "漢字🙂 é ".repeat(20), 1, 0), width);
    assert.equal(lines.length, 3);
    assert(lines.every((line) => visibleWidth(line) <= width));
    assert(lines[2].endsWith("…"));
  }
});

test("pins only after the original header scrolls above the viewport without moving the scroll position", (t) => {
  const f = stickyFixture(t);
  assert.doesNotMatch(f.screen(0)[0], /future_text_tool/);
  const atHeader = f.screen(7);
  assert.match(atHeader[0], /✓ future_text_tool example.txt/);
  assert.equal(atHeader[1].trim(), "output-0");
  const pinned = f.screen(8);
  assert.match(pinned[0], /✓ future_text_tool example.txt/);
  assert.equal(pinned[1].trim(), "output-1");
  assert.equal(pinned[2].trim(), "output-2");
  assert.equal(f.scroll.scrollTop, 8);
  assert.equal(pinned[10].trim(), "editor");
  assert.equal(pinned[11].trim(), "footer");
  assert.equal(f.screen(7)[1].trim(), "output-0");
});

test("pushes the summary offscreen at the tool boundary without covering the following message", (t) => {
  const f = stickyFixture(t, "first\nsecond\nthird");
  const end = 5 + f.row.render(59).length;
  const pinned = f.screen(12);
  assert.match(pinned[0], /first/);
  assert.equal(pinned[1].trim(), "second");
  assert.equal(pinned[2].trim(), "third");
  const boundary = f.screen(end - 2);
  assert.equal(boundary[0].trim(), "second");
  assert.equal(boundary[1].trim(), "third");
  assert.equal(boundary[2].trim(), "after-0");
  assert.equal(f.screen(end)[0].trim(), "after-0");
});

for (const command of ["first", "first\nsecond"]) {
  test(`short sticky summaries preserve following content at the tool boundary (${JSON.stringify(command)})`, (t) => {
    const f = stickyFixture(t, command);
    const end = 5 + f.row.render(59).length;
    const boundary = f.screen(end - 1);
    assert.match(boundary[0], command.includes("\n") ? /second/ : /first/);
    assert.equal(boundary[1].trim(), "after-0");
    assert.equal(f.screen(end)[0].trim(), "after-0");
  });
}

test("updates pinned status and arguments during streaming and removes it on collapse", (t) => {
  const f = stickyFixture(t);
  assert.match(f.screen(12)[0], /✓/);
  f.row.updateArgs({ command: "new.txt\x1b[2J\x07" });
  f.row.updateResult({ ...text("stream\n".repeat(40)), isError: false }, true);
  f.tui.requestRender();
  assert.match(f.screen()[0], /● future_text_tool new.txt/);
  assert.doesNotMatch(f.tui.getScreenLines()[0], /\x1b\[2J/);
  f.row.updateResult({ ...text("failure\n".repeat(40)), isError: true });
  f.tui.requestRender();
  assert.match(f.screen()[0], /× future_text_tool new.txt/);
  f.row.setExpanded(false);
  f.tui.requestRender();
  assert.doesNotMatch(f.screen()[0], /future_text_tool/);
});

test("keeps summaries within a resized chat column and leaves sidebars and docked rows intact", (t) => {
  const f = stickyFixture(t, "漢字🙂 ".repeat(35));
  f.tui.setLayoutRoot(
    new HStack([
      { component: f.main, basis: 0, grow: 1, minSize: 1 },
      { component: new Text("SIDEBAR\n".repeat(11) + "SIDEBAR", 0, 0), basis: 10 },
    ]),
  );
  for (const width of [60, 35, 15]) {
    f.terminal.columns = width;
    f.tui.requestRender();
    // Let Pi restore its resize anchor before setting the test's scroll position.
    f.screen();
    const lines = f.screen(35);
    assert(lines.slice(0, 3).some((line) => line.includes("…")));
    assert(lines.every((line) => sliceByColumn(line, width - 10, 10).startsWith("SIDEBAR")));
    const dock = new Text("editor\nfooter", 0, 0).render(width - 10).map((line) => line.trimEnd());
    assert.deepEqual(
      lines.slice(-dock.length).map((line) => sliceByColumn(line, 0, width - 10).trimEnd()),
      dock,
    );
    assert.equal(f.scroll.scrollTop, 35);
  }
});

for (const scrollbar of ["auto", "always", "hidden"] as const) {
  test(`sticky summaries preserve the scrollbar column (${scrollbar})`, (t) => {
    const f = stickyFixture(t, "long-command ".repeat(100));
    f.scroll.setScrollbar(scrollbar);
    f.screen(12);
    const screen = f.tui.getScreenLines().map(stripVTControlCharacters);
    if (scrollbar === "hidden") {
      assert.equal(sliceByColumn(screen[2], 59, 1), "…");
    } else {
      assert(f.scroll.isScrollbarVisible);
      const layout = (f.tui as unknown as { currentLayout: { lines: string[] } }).currentLayout;
      for (let row = 0; row < 3; row++) {
        const original = stripVTControlCharacters(layout.lines[row]);
        assert.match(sliceByColumn(original, 59, 1), /[│┃█]/);
        assert.equal(sliceByColumn(screen[row], 59, 1), sliceByColumn(original, 59, 1));
      }
      assert.equal(sliceByColumn(screen[2], 58, 1), "…");
    }
  });
}

for (const preceding of ["padded-box", "vertical-padding", "preserved-tool"]) {
  test(`normal chat content does not disable sticky headers (${preceding})`, (t) => {
    const f = stickyFixture(t);
    let component;
    if (preceding !== "preserved-tool") {
      const box = new Box(preceding === "padded-box" ? 2 : 0, 1);
      box.addChild(new Text("boxed message", 0, 0));
      component = box;
    } else {
      const renderers = resolve("preserved_sticky_test", () => ({
        renderCall: () => new Text("external header", 0, 0),
        renderResult: () => new Text("external result", 0, 0),
      }));
      component = new ToolExecutionComponent(
        "preserved_sticky_test",
        "preserved",
        {},
        { outputPad: 1 },
        renderers,
        f.tui,
        process.cwd(),
      );
      component.updateResult({ ...text("external result"), isError: false });
    }
    f.chat.children.splice(1, 0, component);
    f.tui.requestRender();
    const toolTop = 5 + component.render(59).length;
    assert.match(f.screen(toolTop + 3)[0], /✓ future_text_tool example.txt/);
    assert.deepEqual(f.notifications, []);
    assert.match(f.screen(toolTop + 8)[0], /✓ future_text_tool example.txt/);
    assert.equal(f.screen(5)[0].includes("future_text_tool"), false);
  });
}

test("pure scrolling reuses transcript output and does not render tool components again", (t) => {
  const f = stickyFixture(t);
  let renders = 0;
  const original = f.row.render.bind(f.row);
  f.row.render = (width: number) => {
    renders++;
    return original(width);
  };
  for (const top of [10, 15, 20, 15, 10]) {
    f.scroll.scrollTo(top);
    (f.tui as unknown as { doRender(): void }).doRender();
    assert.match(stripVTControlCharacters(f.tui.getScreenLines()[0]), /future_text_tool/);
  }
  assert.equal(renders, 0);
});

test("hides summaries during selection and beneath dialogs", (t) => {
  const f = stickyFixture(t);
  assert.match(f.screen(12)[0], /future_text_tool/);
  f.terminal.input("\x1b[<0;1;4M");
  f.terminal.input("\x1b[<32;5;5M");
  f.terminal.input("\x1b[<0;5;5m");
  assert(f.tui.hasActiveSelection());
  assert.doesNotMatch(f.screen()[0], /future_text_tool/);
  f.tui.resetTextSelection();
  f.tui.requestRender();
  assert.match(f.screen()[0], /future_text_tool/);
  f.tui.showOverlay(new Text("DIALOG", 0, 0), { anchor: "top-left", width: 20 });
  assert.match(f.screen()[0], /^DIALOG/);
  f.tui.hideOverlay();
  assert.match(f.screen()[0], /future_text_tool/);
});

test("suppresses summaries across the full native-image area, not just its first line", (t) => {
  const f = stickyFixture(t, "first\nsecond\nthird");
  f.row.imageComponents = [new Text("native-image\n".repeat(6) + "native-image", 0, 0)];
  f.row.imageSpacers = [];
  f.tui.requestRender();
  f.screen(12);
  const imageStart = 5 + 1 + f.row.selfRenderHeight;
  assert.match(f.screen(imageStart - 4)[0], /future_text_tool/);
  assert.doesNotMatch(f.screen(imageStart - 2)[0], /future_text_tool/);
  assert.match(f.screen(imageStart + 2)[0], /native-image/);
});

test("does not pin preserved external renderers", (t) => {
  const renderers = resolve("external_sticky_test", () => ({
    renderCall: () => new Text("EXTERNAL HEADER", 0, 0),
    renderResult: () => new Text("external-output\n".repeat(40), 0, 0),
  }));
  const f = stickyFixture(t, "external", renderers);
  assert.doesNotMatch(f.screen(15)[0], /EXTERNAL HEADER|future_text_tool/);
});

test("widget disposal restores the compositor and remounting does not stack wrappers", (t) => {
  const f = stickyFixture(t);
  const wrapper = f.prototype.compositeScrollToEndIndicator;
  f.widget.render(60);
  f.widget.render(60);
  assert.equal(f.prototype.compositeScrollToEndIndicator, wrapper);
  assert.match(f.screen(12)[0], /future_text_tool/);
  f.main.removeChild(f.widget);
  f.widget.dispose();
  assert.equal(f.prototype.compositeScrollToEndIndicator, f.originalCompositor);
  assert.doesNotMatch(f.screen()[0], /future_text_tool/);
  f.main.addChild(f.widget);
  f.widget.render(60);
  assert.match(f.screen()[0], /future_text_tool/);
});

test("disposal does not overwrite another extension's compositor replacement", (t) => {
  const f = stickyFixture(t);
  const wrapper = f.prototype.compositeScrollToEndIndicator;
  function replacement(this: any, ...args: any[]) {
    return wrapper.apply(this, args);
  }
  f.prototype.compositeScrollToEndIndicator = replacement;
  t.after(() => {
    f.prototype.compositeScrollToEndIndicator = f.originalCompositor;
  });
  f.main.removeChild(f.widget);
  f.widget.dispose();
  assert.equal(f.prototype.compositeScrollToEndIndicator, replacement);
  assert.doesNotMatch(f.screen(12)[0], /future_text_tool/);
});

test("switches summaries between adjacent expanded tools and includes ctx_execute code", (t) => {
  const f = stickyFixture(t);
  const secondStart = 5 + f.row.render(59).length;
  const second = new ToolExecutionComponent(
    "ctx_execute",
    "second",
    { language: "shell", code: "echo first\necho second\necho third\necho fourth" },
    { outputPad: 0, showImages: false },
    compact("ctx_execute"),
    f.tui,
    process.cwd(),
  );
  second.updateResult({ ...text("second-output\n".repeat(40)), isError: false });
  second.setExpanded(true);
  f.chat.removeChild(f.after);
  f.chat.addChild(second);
  f.chat.addChild(f.after);
  f.tui.requestRender();
  assert.match(f.screen(12)[0], /future_text_tool/);
  const original = f.screen(secondStart + 2);
  assert.match(original[0], /✓ Run shell/);
  assert.match(original[1], /│ echo first/);
  const pinned = f.screen(secondStart + 3);
  assert.match(pinned[0], /✓ Run shell echo first/);
  assert.equal(pinned[1].trim(), "echo second");
  assert(pinned[2].trim().endsWith("…"));
  assert.doesNotMatch(pinned.slice(0, 3).join("\n"), /future_text_tool|echo fourth/);
});

test("respects output padding, short viewport bounds, wheel scrolling, and keyboard scrolling", (t) => {
  const f = stickyFixture(t);
  f.row.setOutputPad(2);
  f.tui.requestRender();
  assert.match(f.screen(12)[0], /^  ✓/);
  const beforeWheel = f.scroll.scrollTop;
  f.terminal.input("\x1b[<64;2;2M");
  assert(f.scroll.scrollTop < beforeWheel);
  f.screen(12);
  f.terminal.input("\x1b[6~");
  assert(f.scroll.scrollTop > 12);
  assert.match(f.screen()[0], /^  ✓/);
  f.terminal.rows = 4;
  f.tui.requestRender();
  const short = f.screen();
  assert.match(short[0], /future_text_tool/);
  assert.equal(short[2].trim(), "editor");
  assert.equal(short[3].trim(), "footer");
});

test("the runtime hook ignores other terminals and survives renderer replacement through Pi's facade", (t) => {
  const f = stickyFixture(t);
  assert.match(f.screen(12)[0], /future_text_tool/);
  const other = new TuiAltScreen(new StickyTerminal());
  const otherScroll = new ScrollView(f.chat, { primary: true });
  other.setLayoutRoot(otherScroll);
  t.after(() => other.stop({ preserveScreen: true }));
  other.start();
  otherScroll.scrollTo(12);
  other.renderNow();
  assert.doesNotMatch(stripVTControlCharacters(other.getScreenLines()[0]), /future_text_tool/);
  other.stop({ preserveScreen: true });
  f.tui.stop({ preserveScreen: true });
  f.switchReference(new TuiMainScreen(f.terminal));
  f.widget.render(60);
  const replacement = new TuiAltScreen(f.terminal);
  f.switchReference(replacement);
  replacement.setLayoutRoot(f.main);
  t.after(() => replacement.stop({ preserveScreen: true }));
  replacement.start();
  replacement.renderNow();
  assert.match(stripVTControlCharacters(replacement.getScreenLines()[0]), /future_text_tool/);
  f.main.removeChild(f.widget);
  f.widget.dispose();
  assert.equal(f.prototype.compositeScrollToEndIndicator, f.originalCompositor);
});

test("invalid private layout data disables pinning without changing normal compositor output", () => {
  const headers = new StickyHeaders();
  const tui = new TuiAltScreen(new StickyTerminal());
  const prototype = Object.getPrototypeOf(tui);
  const original = prototype.compositeScrollToEndIndicator;
  let warnings = 0;
  try {
    headers.mount(tui, () => {
      warnings++;
    });
    const screen = ["normal output"];
    const incompatible = { root: { children: [] }, primaryScrollView: {} };
    assert.equal(prototype.compositeScrollToEndIndicator.call(tui, screen, incompatible, 60), screen);
    assert.equal(prototype.compositeScrollToEndIndicator.call(tui, screen, incompatible, 60), screen);
    assert.equal(warnings, 1);
  } finally {
    headers.dispose();
    tui.stop({ preserveScreen: true });
  }
  assert.equal(prototype.compositeScrollToEndIndicator, original);
});

test("main-screen mounting is a no-op and unsupported fullscreen renderers warn only once", () => {
  const headers = new StickyHeaders();
  const terminal = new StickyTerminal();
  let warnings = 0;
  const unavailable = () => {
    warnings++;
  };
  headers.mount(new TuiMainScreen(terminal), unavailable);
  assert.equal(warnings, 0);
  const unsupported = Object.create({
    [Symbol.for("@earendil-works/pi-tui/viewport")]: true,
    terminal,
  });
  headers.mount(unsupported, unavailable);
  headers.mount(unsupported, unavailable);
  assert.equal(warnings, 1);
  headers.dispose();

  const frozenPrototype = Object.freeze({
    [Symbol.for("@earendil-works/pi-tui/viewport")]: true,
    hasActiveSelection: () => false,
    compositeScrollToEndIndicator: (screen: string[]) => screen,
  });
  const frozen = Object.create(frozenPrototype);
  frozen.terminal = terminal;
  const frozenHeaders = new StickyHeaders();
  assert.doesNotThrow(() => frozenHeaders.mount(frozen, unavailable));
  assert.equal(warnings, 2);
  frozenHeaders.dispose();
});
