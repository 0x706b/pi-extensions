import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { createReadout, loadTui, terminalText } from "../readout.mjs";
import { TranscriptTail } from "../transcript.mjs";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "pi-herdr-readout-"));
  const dir = join(root, "run");
  mkdirSync(dir);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const status = {
    runId: "fixture-run",
    state: "running",
    mode: "single",
    steps: [{ agent: "reviewer", status: "running", description: "Review the report" }],
  };
  const save = (data = status) => {
    const path = join(dir, "status.json");
    writeFileSync(`${path}.tmp`, JSON.stringify(data));
    renameSync(`${path}.tmp`, path);
  };
  return { root, dir, status, save };
}

function launch(t, dir) {
  const file = fileURLToPath(new URL("../inspector.mjs", import.meta.url));
  const child = spawn(process.execPath, [file, "--async-dir", dir, "--run-id", "fixture-run"], {
    stdio: "pipe",
  });
  const closed = new Promise((resolve) => child.once("close", resolve));
  t.after(async () => {
    child.kill();
    await closed;
  });
  child.stdout.setEncoding("utf8");
  let output = "";
  let stderr = "";
  child.stderr.on("data", (data) => {
    stderr += data;
  });
  child.stdout.on("data", (data) => {
    output += data;
  });
  return {
    get output() {
      return output;
    },
    wait(pattern) {
      if (pattern.test(output)) return Promise.resolve();
      return new Promise((resolve, reject) => {
        const done = (error) => {
          clearTimeout(timer);
          child.stdout.off("data", check);
          child.off("close", onClose);
          error ? reject(error) : resolve();
        };
        const check = () => {
          if (pattern.test(output)) done();
        };
        const onClose = (code) => done(new Error(`Inspector exited ${code}: ${stderr}`));
        const timer = setTimeout(
          () => done(new Error(`Missing ${pattern} in ${JSON.stringify(output)} (${stderr})`)),
          5000,
        );
        child.stdout.on("data", check);
        child.once("close", onClose);
      });
    },
  };
}

test("readout recovers from missing and foreign status, appends once, and keeps final output", async (t) => {
  const { dir, status, save } = fixture(t);
  const runner = launch(t, dir);
  await runner.wait(/Waiting for the run’s status file/);
  save({ ...status, runId: "foreign-run" });
  await runner.wait(/Run identity mismatch/);
  const log = join(dir, "output-0.log");
  writeFileSync(log, "read: report.md\n");
  assert.doesNotMatch(runner.output, /read: report\.md/);
  save();
  await runner.wait(/read: report\.md/);
  assert.match(runner.output, /reviewer · running\n  Task: Review the report/);
  const lines = Array.from({ length: 80 }, (_, index) => `result-line-${index}\n`).join("");
  appendFileSync(log, lines);
  await runner.wait(/result-line-79/);
  appendFileSync(log, "final result without newline");
  status.state = status.steps[0].status = "complete";
  status.steps[0].tokens = { total: 1200 };
  status.steps[0].toolCount = 1;
  save();
  await runner.wait(/reviewer · complete \| 1 tool, 1.2k tok/);
  assert.match(runner.output, /result-line-0\n/);
  assert.match(runner.output, /final result without newline\n+✓ reviewer · complete/);
  assert.match(runner.output, /\x1b\]7501;state=done/);
  assert.equal(runner.output.match(/read: report\.md/g).length, 1);
  assert.equal(runner.output.match(/result-line-79/g).length, 1);
  assert.doesNotMatch(runner.output, /\x1b\[2J/);
});

test("parallel readout follows each child and shows errors alongside its status", async (t) => {
  const { dir, status, save } = fixture(t);
  status.mode = "parallel";
  status.steps.push({ agent: "scout", status: "pending" });
  save();
  const runner = launch(t, dir);
  await runner.wait(/scout \[2\] · pending/);
  const path = join(dir, "output-0.log");
  writeFileSync(path, "first child output\n");
  await runner.wait(/reviewer \[1\]\n    first child output/);
  status.steps[1].status = "running";
  status.steps[1].runner = { type: "external-cli" };
  save();
  await runner.wait(/scout \[2\] · running/);
  writeFileSync(join(dir, "external-1.stdout.log"), "second child output\n");
  await runner.wait(/scout \[2\]\n    second child output/);
  appendFileSync(path, "more from the first child\n");
  await runner.wait(/reviewer \[1\]\n    more from the first child/);
  status.state = "partial";
  status.steps[0].status = "complete";
  status.steps[1].status = "failed";
  status.steps[1].error = "Remote task failed";
  save();
  await runner.wait(/Subagents · parallel · partial/);
  assert.match(runner.output, /scout \[2\] · failed\n    ⎿ Remote task failed/);
});

test("workflow follows only owned async children and appends foreground progress snapshots", async (t) => {
  const { root, dir, status, save } = fixture(t);
  status.mode = "workflow";
  status.sessionId = "owner";
  status.steps = [
    {
      agent: "reviewer",
      status: "running",
      workflowKey: "review",
      async: true,
      runId: "review-run",
    },
    {
      agent: "scout",
      status: "running",
      workflowKey: "scout",
      recentOutput: ["first scout update"],
    },
  ];
  const linked = join(root, "review-run");
  mkdirSync(linked);
  const childRun = {
    runId: "review-run",
    state: "running",
    mode: "single",
    steps: [{ agent: "reviewer", status: "running" }],
    parentWorkflowRunId: status.runId,
    workflowKey: "review",
    sessionId: "foreign-session",
  };
  const childStatus = join(linked, "status.json");
  writeFileSync(childStatus, JSON.stringify(childRun));
  const childLog = join(linked, "output-0.log");
  writeFileSync(childLog, "asynchronous review output\n");
  save();
  const runner = launch(t, dir);
  await runner.wait(/first scout update/);
  status.steps[1].recentOutput.push("another scout update");
  save();
  await runner.wait(/another scout update/);
  assert.doesNotMatch(runner.output, /asynchronous review output/);
  assert.equal(runner.output.match(/first scout update/g).length, 1);
  childRun.sessionId = status.sessionId;
  writeFileSync(childStatus, JSON.stringify(childRun));
  await runner.wait(/reviewer \[1\]\n    asynchronous review output/);
});

test("transcript cursor preserves split UTF-8 and does not replay earlier lines", async (t) => {
  const { dir } = fixture(t);
  const path = join(dir, "output-0.log");
  const tail = new TranscriptTail();
  const text = Buffer.from("first\nsecond 🧪\n");
  writeFileSync(path, text.subarray(0, text.length - 3));
  assert.equal((await tail.read(path)).text, "first\n");
  appendFileSync(path, text.subarray(text.length - 3));
  assert.equal((await tail.read(path)).text, "second 🧪\n");
  assert.equal((await tail.read(path)).text, "");
  const replacement = "a different attempt with a longer output\n";
  writeFileSync(path, replacement);
  assert.deepEqual(await tail.read(path), { text: replacement, more: false, restarted: true });
});

test("transcript reader rejects symlink artifacts and terminal controls", async (t) => {
  const { dir } = fixture(t);
  const target = join(dir, "elsewhere");
  writeFileSync(target, "do not display\n");
  const link = join(dir, "output-0.log");
  symlinkSync(target, link);
  await assert.rejects(new TranscriptTail().read(link), { code: "ELOOP" });
  assert.equal(terminalText("a\x1b[2J\x1b]7501;state=done\x1b\\b\r\n\x07c\u009bd"), "ab\ncd");
});

const piEntry = process.env.PI_HERDR_TEST_PI;
test("Pi Markdown and theme fit a narrow terminal without injecting links", { skip: !piEntry }, async () => {
  const tui = await loadTui(piEntry);
  assert.ok(tui);
  const render = (columns, palette) => {
    let output = "";
    const out = {
      columns,
      write: (text) => {
        output += text;
      },
    };
    const view = createReadout({ out, tui, palette, color: true });
    view.header("reviewer with 界 wide characters", "running", { toolCount: 2 });
    view.output("# Findings\n**Done** with [notes](https://example.org)\n```sh\nread: sample\n```\n", {}, 4, "output");
    assert.ok(
      output
        .trimEnd()
        .split("\n")
        .every((line) => tui.visibleWidth(line) < columns),
    );
    assert.ok(output.includes(palette.accent));
    const plain = stripVTControlCharacters(output);
    assert.match(plain, /Findings/);
    assert.match(plain, /Done with/);
    assert.match(plain, /read: sample/);
    assert.doesNotMatch(plain, /# Findings|\*\*Done\*\*/);
    assert.doesNotMatch(output, /\x1b\]/);
  };
  render(24, { accent: "\x1b[34m" });
  render(72, { accent: "\x1b[96m" });
});
