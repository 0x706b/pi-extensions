import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { clearInspectors, coreRequest, ensureInspector, inspectorLabels } from "../core.mjs";

// Opt-in only: never run tests against the person's real core or agents.
const bin = process.env.HC_TEST_BIN;
const piEntry = process.env.PI_HERDR_TEST_PI;
test(
  "real isolated core: child transcript, OSC status, deduplication and safe close",
  { skip: !bin, timeout: 30000 },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), "pi-hc-"));
    const runtime = join(root, "rt");
    mkdirSync(runtime, { mode: 0o700 });
    const env = {
      ...process.env,
      HC_SESSION: "smoke",
      XDG_RUNTIME_DIR: runtime,
      XDG_STATE_HOME: join(root, "state"),
      XDG_CONFIG_HOME: join(root, "config"),
    };
    for (const key of ["HC_TERMINAL_SOCKET", "HC_TERMINAL_ID", "HC_SCOPE", "HC_SOCKET"]) delete env[key];
    const cli = (...args) => {
      const r = spawnSync(bin, args, { env, encoding: "utf8", timeout: 10000 });
      if (r.status !== 0) throw new Error(`${args.join(" ")}: ${r.stderr || r.error}`);
      return r.stdout;
    };
    t.after(() => {
      try {
        cli("server", "stop");
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
    cli("server", "start");
    const endpoint = join(runtime, "herdr-core", "smoke.sock");
    const request = (method, params) => coreRequest(endpoint, method, params);
    const parent = await request("terminal.run", {
      argv: [process.execPath, "-e", "setInterval(()=>{},1000)"],
      no_parent: true,
      no_notify: true,
    });
    const status = {
      runId: "smoke-run-123",
      sessionId: "smoke-session",
      mode: "single",
      state: "running",
      cwd: root,
      startedAt: Date.now(),
      lastUpdate: Date.now(),
      currentStep: 0,
      steps: [{ agent: "reviewer", status: "running" }],
    };
    const save = () => writeFileSync(join(root, "status.json"), JSON.stringify(status));
    const options = {
      request,
      parent: parent.address,
      sessionId: "smoke-session",
      run: { id: status.runId, asyncDir: root, cwd: root, agent: "reviewer" },
      piEntry,
      palette: { accent: "\x1b[36m", success: "\x1b[32m" },
      wrapper: fileURLToPath(new URL("../inspector.mjs", import.meta.url)),
    };
    const first = await ensureInspector(options);
    assert.equal(first.created, true);
    assert.equal((await ensureInspector(options)).address, first.address);
    async function waitStatus(word) {
      const deadline = Date.now() + 10000;
      let terminal;
      do {
        terminal = await request("terminal.get", { terminal: first.address });
        if (terminal.status?.state === word) return terminal;
        await new Promise((resolve) => setTimeout(resolve, 100));
      } while (Date.now() < deadline);
      throw new Error(`Expected ${word}: ${JSON.stringify(terminal)}`);
    }
    async function waitScreen(pattern) {
      const deadline = Date.now() + 10000;
      let screen;
      do {
        screen = JSON.stringify(await request("terminal.read", { terminal: first.address, lines: 50 }));
        if (pattern.test(screen)) return screen;
        await new Promise((resolve) => setTimeout(resolve, 100));
      } while (Date.now() < deadline);
      throw new Error(`Expected ${pattern}: ${screen}`);
    }
    await waitScreen(/Waiting for the run’s status file/);
    save();
    const working = await waitStatus("working");
    assert.equal(working.status.app, "pi-subagents");
    assert.equal(working.parent, parent.address);
    await waitScreen(/reviewer/);
    const log = join(root, "output-0.log");
    writeFileSync(log, "read: sample.md\n");
    await waitScreen(/read: sample\.md/);
    appendFileSync(log, "## Sample findings\n");
    const staged = await waitScreen(/Sample findings/);
    assert.match(staged, /read: sample\.md/);
    if (piEntry) assert.doesNotMatch(staged, /## Sample findings/);
    status.state = "complete";
    status.steps[0].status = "complete";
    save();
    await waitStatus("done");
    await waitScreen(/reviewer · complete/);
    assert.deepEqual(await clearInspectors({ request, sessionId: "smoke-session", parent: parent.address }), []);
    const remaining = await request("terminal.list", {
      all: true,
      labels: inspectorLabels("smoke-session", status.runId),
    });
    assert.equal(remaining.terminals.length, 0);
    assert.equal((await request("terminal.get", { terminal: parent.address })).state, "live");
    assert.equal(status.state, "complete");
  },
);
