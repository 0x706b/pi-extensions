import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  activeState,
  clearInspectors,
  coreRequest,
  displayState,
  ensureInspector,
  inspectorLabels,
  statusEscape,
} from "../core.mjs";
import install, { ownedRun } from "../extension.mjs";

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "pi-herdr-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const status = {
    runId: "run-123",
    sessionId: "session-file",
    state: "running",
    cwd: dir,
    steps: [{ agent: "reviewer" }],
  };
  const save = () => writeFileSync(join(dir, "status.json"), JSON.stringify(status));
  save();
  return { dir, status, save, ref: { id: status.runId, asyncDir: dir } };
}

function harness(t, { branch = [], mode = "tui", env } = {}) {
  const f = fixture(t),
    handlers = new Map(),
    commands = new Map(),
    listeners = new Map();
  const entries = [],
    notices = [],
    requests = [];
  const pi = {
    on: (name, fn) => handlers.set(name, fn),
    events: {
      on(name, fn) {
        listeners.set(name, fn);
        return () => listeners.delete(name);
      },
    },
    registerCommand: (name, spec) => commands.set(name, spec),
    appendEntry: (customType, data) => entries.push({ type: "custom", customType, data }),
  };
  const ctx = {
    mode,
    ui: {
      notify: (...a) => notices.push(a),
      theme: {
        getFgAnsi: (token) => (token === "accent" ? "\x1b[36m" : ""),
      },
    },
    sessionManager: {
      getSessionId: () => "session-uuid",
      getSessionFile: () => "session-file",
      getBranch: () => branch,
    },
  };
  const terminals = [];
  const request = async (method, params) => {
    requests.push({ method, params });
    if (method === "terminal.list")
      return {
        terminals: terminals.filter((term) => Object.entries(params.labels).every(([k, v]) => term.labels[k] === v)),
      };
    if (method === "terminal.run") {
      const term = { address: "t7", state: "live", parent: params.parent, labels: params.labels };
      terminals.push(term);
      return term;
    }
    const terminal = terminals.find((term) => term.address === params.terminal);
    if (method === "terminal.get" && terminal) return { ...terminal };
    if (method === "terminal.kill" && terminal) {
      terminal.state = "finished";
      return {};
    }
    if (method === "terminal.rm" && terminal) {
      terminals.splice(terminals.indexOf(terminal), 1);
      return {};
    }
    throw new Error(method);
  };
  install(pi, {
    env: env ?? { HC_TERMINAL_SOCKET: "fake", HC_TERMINAL_ID: "t1" },
    request,
    piEntry: "/pi/cli.js",
  });
  let startup = Promise.resolve();
  const start = () => (startup = handlers.get("session_start")({}, ctx));
  const command = async (action) => {
    await startup;
    return commands.get("herdr-subagents").handler(action, ctx);
  };
  const emit = (data) => listeners.get("subagent:async-started")?.(data);
  return {
    ...f,
    start,
    command,
    emit,
    requests,
    entries,
    notices,
    terminals,
    handlers,
    ctx,
    listeners,
  };
}

test("/new removes old-session displays, not unrelated terminals or subagent work", async (t) => {
  const h = harness(t);
  h.start();
  h.emit({ ...h.ref, sessionId: "session-file" });
  await h.command("refresh");
  h.terminals.push({
    address: "other-session",
    parent: "t1",
    state: "live",
    labels: inspectorLabels("other", "r"),
  });
  h.terminals.push({
    address: "other-parent",
    parent: "t2",
    state: "live",
    labels: inspectorLabels("session-uuid", "r"),
  });
  h.terminals.push({
    address: "finished",
    parent: "t1",
    state: "finished",
    labels: inspectorLabels("session-uuid", "finished"),
  });
  await h.handlers.get("session_shutdown")({ reason: "new" });
  assert.deepEqual(
    h.terminals.map((term) => term.address),
    ["other-parent"],
  );
  assert.deepEqual(
    h.requests.filter((r) => r.method === "terminal.kill").map((r) => r.params.terminal),
    ["t7", "other-session"],
  );
  assert.equal(h.status.state, "running");
  assert.equal(h.listeners.size, 0);
});

test("startup clears older orphaned sessions but preserves this session and other parents", async (t) => {
  const h = harness(t);
  h.terminals.push({
    address: "old",
    parent: "t1",
    state: "live",
    labels: inspectorLabels("old-session", "r"),
  });
  h.terminals.push({
    address: "current",
    parent: "t1",
    state: "live",
    labels: inspectorLabels("session-uuid", "r"),
  });
  h.terminals.push({
    address: "other-parent",
    parent: "t2",
    state: "live",
    labels: inspectorLabels("old-session", "r"),
  });
  h.terminals.push({ address: "unrelated", parent: "t1", state: "live", labels: {} });
  await h.start();
  assert.deepEqual(
    h.terminals.map((term) => term.address),
    ["current", "other-parent", "unrelated"],
  );
});

test("reload preserves existing inspector terminals", async (t) => {
  const h = harness(t);
  h.start();
  h.emit({ ...h.ref, sessionId: "session-file" });
  await h.command("refresh");
  await h.handlers.get("session_shutdown")({ reason: "reload" });
  assert.equal(h.terminals.length, 1);
  assert.ok(!h.requests.some((r) => r.method === "terminal.kill" || r.method === "terminal.rm"));
});

test("/new drains an in-flight launch before clearing it", async (t) => {
  const h = harness(t);
  await h.start();
  h.emit({ ...h.ref, sessionId: "session-file" });
  // Start the asynchronous launch, then replace the session before its continuation finishes.
  await Promise.resolve();
  await h.handlers.get("session_shutdown")({ reason: "new" });
  assert.equal(h.terminals.length, 0);
});

test("cleanup continues after one inspector fails to close", async () => {
  const removed = [];
  const errors = await clearInspectors({
    sessionId: "s",
    parent: "p",
    request: async (method, params) => {
      if (method === "terminal.list") return { terminals: [{ address: "bad" }, { address: "good" }] };
      if (params.terminal === "bad") throw new Error("unavailable");
      if (method === "terminal.get") return { state: "finished", parent: "p", labels: inspectorLabels("s", "r") };
      if (method === "terminal.rm") {
        removed.push(params.terminal);
        return {};
      }
      throw new Error(method);
    },
  });
  assert.equal(errors.length, 1);
  assert.deepEqual(removed, ["good"]);
});

test("OSC 7501 encodes display strings and maps lifecycle states conservatively", () => {
  assert.equal(activeState("paused"), false);
  assert.equal(displayState("running"), "working");
  assert.equal(displayState("complete"), "done");
  assert.equal(displayState("failed"), "error");
  assert.equal(displayState("paused"), "idle");
  const text = statusEscape("running", "safe\x1b]title", "hello:world");
  assert.match(text, /^\x1b\]7501;state=working:app=pi-subagents:title=/);
  assert.ok(text.includes(Buffer.from("hello:world").toString("base64")));
});

test("ownership requires matching session and exact lifecycle run id", (t) => {
  const f = fixture(t);
  assert.equal(ownedRun(f.ref, ["foreign"]), undefined);
  assert.equal(ownedRun({ ...f.ref, id: "different" }, ["session-file"]), undefined);
  assert.equal(ownedRun(f.ref, ["session-file"]).agent, "reviewer");
});

test("core transport handles split JSON replies and ignores unrelated messages", async (t) => {
  const f = fixture(t),
    endpoint = join(f.dir, "core.sock");
  const server = net.createServer((socket) =>
    socket.once("data", (data) => {
      const req = JSON.parse(data);
      assert.equal(req.jsonrpc, "2.0");
      const answer = `${JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { ok: true } })}\n`;
      socket.write('{"method":"heartbeat"}\n' + answer.slice(0, 8));
      setImmediate(() => socket.end(answer.slice(8)));
    }),
  );
  await new Promise((resolve) => server.listen(endpoint, resolve));
  t.after(() => server.close());
  assert.deepEqual(await coreRequest(endpoint, "server.status"), { ok: true });
});

test("core RPC errors, disconnects and timeouts reject without hanging", async (t) => {
  const f = fixture(t),
    endpoint = join(f.dir, "core.sock");
  let behavior = "error";
  const server = net.createServer((socket) =>
    socket.once("data", (data) => {
      if (behavior === "close") return socket.end();
      if (behavior === "timeout") return;
      const req = JSON.parse(data);
      socket.end(JSON.stringify({ id: req.id, error: { code: -32000, message: "denied" } }) + "\n");
    }),
  );
  await new Promise((resolve) => server.listen(endpoint, resolve));
  t.after(() => server.close());
  await assert.rejects(coreRequest(endpoint, "test"), /denied/);
  behavior = "close";
  await assert.rejects(coreRequest(endpoint, "test"), /closed/);
  behavior = "timeout";
  await assert.rejects(coreRequest(endpoint, "test", {}, 20), /timed out/);
});

test("reconciles an uncertain launch rather than spawning twice", async () => {
  let calls = 0,
    lists = 0;
  const result = await ensureInspector({
    sessionId: "s",
    parent: "t1",
    run: { id: "r", asyncDir: "/tmp/r" },
    wrapper: "/bridge/inspector",
    request: async (method) => {
      if (method === "terminal.list") return { terminals: ++lists === 1 ? [] : [{ address: "t8", state: "live" }] };
      calls++;
      throw new Error("lost reply");
    },
  });
  assert.equal(calls, 1);
  assert.deepEqual(result, { address: "t8", created: false });
});

test("one read-only child terminal per async run; no legacy pane calls or raw prompts", async (t) => {
  const h = harness(t);
  h.start();
  h.emit({ ...h.ref, sessionId: "session-file", task: "secret task", goal: "secret goal" });
  h.emit({ ...h.ref, sessionId: "session-file" });
  await h.command("refresh");
  const launches = h.requests.filter((r) => r.method === "terminal.run");
  assert.equal(launches.length, 1);
  const p = launches[0].params;
  assert.equal(p.parent, "t1");
  assert.equal(p.no_notify, true);
  assert.deepEqual(p.labels, inspectorLabels("session-uuid", "run-123"));
  assert.equal(p.argv[1].endsWith("inspector.mjs"), true);
  assert.equal(p.argv.includes("--runner"), false);
  assert.equal(p.argv[p.argv.indexOf("--pi-entry") + 1], "/pi/cli.js");
  assert.equal(JSON.parse(p.argv[p.argv.indexOf("--palette") + 1]).accent, "\x1b[36m");
  assert.equal(JSON.stringify(p).includes("secret"), false);
  assert.ok(h.entries.some((e) => e.customType === "herdr-subagents:opened:v1"));
  await h.handlers.get("session_shutdown")();
  assert.equal(h.listeners.size, 0);
  assert.ok(h.requests.every((r) => r.method === "terminal.list" || r.method === "terminal.run"));
});

test("reload restores launch details and deduplicates existing core terminals", async (t) => {
  const h = harness(t);
  h.start();
  h.emit({ ...h.ref, sessionId: "session-file" });
  await h.command("refresh");
  const branch = h.entries.slice();
  const next = harness(t, { branch });
  next.start();
  await next.command("refresh");
  assert.equal(next.requests.filter((r) => r.method === "terminal.run").length, 0);
});

test("existing tool-result async launches are recovered without scraping text", async (t) => {
  const f = fixture(t);
  const branch = [
    {
      type: "message",
      message: {
        role: "toolResult",
        toolName: "subagent",
        details: { asyncId: f.ref.id, asyncDir: f.dir },
      },
    },
  ];
  const h = harness(t, { branch });
  h.start();
  await h.command("refresh");
  assert.equal(h.requests.filter((r) => r.method === "terminal.run").length, 1);
});

test("foreign events, terminal runs, RPC/print children and Herdr TUI are ignored", async (t) => {
  for (const config of [{ mode: "rpc" }, { mode: "print" }, { env: { HERDR_ENV: "1", HERDR_PANE_ID: "w1:p1" } }]) {
    const h = harness(t, config);
    h.start();
    h.emit({ ...h.ref, sessionId: "session-file" });
    await h.command("refresh");
    assert.equal(h.requests.length, 0);
  }
  const h = harness(t);
  h.start();
  h.emit({ ...h.ref, sessionId: "other" });
  await h.command("refresh");
  assert.ok(!h.requests.some((r) => r.method === "terminal.run"));
  h.status.state = "complete";
  h.save();
  h.emit({ ...h.ref, sessionId: "session-file" });
  await h.command("refresh");
  assert.ok(!h.requests.some((r) => r.method === "terminal.run"));
});

test("off suppresses auto opening; on restores active remembered work", async (t) => {
  const h = harness(t);
  h.start();
  await h.command("off");
  h.emit({ ...h.ref, sessionId: "session-file" });
  await h.command("refresh");
  assert.ok(!h.requests.some((r) => r.method === "terminal.run"));
  await h.command("on");
  assert.equal(h.requests.filter((r) => r.method === "terminal.run").length, 1);
});
