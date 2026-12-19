import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stripVTControlCharacters } from "node:util";

// Match the workspace's pinned Pi version without requiring a global CLI.
const root = fileURLToPath(new URL("../", import.meta.resolve("@earendil-works/pi-coding-agent")));
const host = createRequire(join(root, "package.json"));
const { loadExtensions } = await import(pathToFileURL(join(root, "dist/core/extensions/loader.js")).href);
const { createAllToolRenderers } = await import(pathToFileURL(join(root, "dist/core/tools/renderers/index.js")).href);
const { highlightCode, initTheme, theme } = await import(
  pathToFileURL(join(root, "dist/modes/interactive/theme/theme.js")).href
);
const { ToolExecutionComponent } = await import(
  pathToFileURL(join(root, "dist/modes/interactive/components/tool-execution.js")).href
);
const { Text, visibleWidth } = (await import(
  pathToFileURL(host.resolve("@earendil-works/pi-tui")).href
)) as typeof import("@earendil-works/pi-tui");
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
