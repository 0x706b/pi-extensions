import net from "node:net";
import { randomUUID, createHash } from "node:crypto";

/** Plain JSON-RPC 2.0, not the unrelated Herdr TUI socket protocol. */
export function coreRequest(endpoint, method, params = {}, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const id = randomUUID();
    const socket = net.createConnection(endpoint);
    let buffer = "";
    let settled = false;
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      error ? reject(error) : resolve(result);
    };
    const timer = setTimeout(() => finish(new Error(`herdr-core ${method} timed out`)), timeoutMs);
    socket.setEncoding("utf8");
    socket.on("error", (error) => finish(error));
    socket.on("close", () => finish(new Error(`herdr-core closed before replying to ${method}`)));
    socket.on("connect", () => socket.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`));
    socket.on("data", (chunk) => {
      buffer += chunk;
      if (buffer.length > 4 * 1024 * 1024) return finish(new Error("herdr-core reply too large"));
      for (;;) {
        const newline = buffer.indexOf("\n");
        if (newline < 0) return;
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        let reply;
        try {
          reply = JSON.parse(line);
        } catch {
          return finish(new Error("Malformed herdr-core reply"));
        }
        if (reply.id !== id) continue;
        if (reply.error) return finish(new Error(reply.error.message ?? "herdr-core request failed"));
        return finish(undefined, reply.result);
      }
    });
  });
}

export const SOURCE = "pi-herdr-subagents";
export const activeState = (state) => state === "queued" || state === "running";

export function displayState(state) {
  if (activeState(state)) return "working";
  if (state === "failed" || state === "rejected" || state === "partial") return "error";
  if (state === "complete" || state === "completed" || state === "stopped") return "done";
  return "idle";
}

export function statusEscape(state, title, message = "") {
  const encode = (value) => Buffer.from(String(value).slice(0, 512)).toString("base64");
  return `\x1b]7501;state=${displayState(state)}:app=pi-subagents:title=${encode(title)}:msg=${encode(message)}\x1b\\`;
}

export function inspectorLabels(sessionId, runId) {
  return { "pi.bridge": SOURCE, "pi.session": sessionId, "pi.run": runId };
}

/** Stable name also lets core reject concurrent duplicate launches. */
export function inspectorName(sessionId, runId) {
  return `pi-sub-${createHash("sha256").update(`${sessionId}\0${runId}`).digest("hex").slice(0, 24)}`;
}

/** Clear display terminals only; detached subagent execution is not owned here. */
export async function clearInspectors({ request, sessionId, exceptSessionId, parent }) {
  if (!parent) throw new Error("Inspector cleanup requires a parent terminal");
  const labels = { "pi.bridge": SOURCE, ...(sessionId ? { "pi.session": sessionId } : {}) };
  const owns = (terminal) =>
    terminal.parent === parent &&
    typeof terminal.labels?.["pi.session"] === "string" &&
    terminal.labels["pi.session"] !== exceptSessionId &&
    Object.entries(labels).every(([key, value]) => terminal.labels?.[key] === value);
  const listed = await request("terminal.list", { all: true, labels });
  const errors = [];
  for (const terminal of listed.terminals ?? []) {
    try {
      // Re-read full facts: list rows may omit ownership fields. Never trust an address alone.
      const current = await request("terminal.get", { terminal: terminal.address });
      if (!owns(current)) continue;
      if (current.state === "live") await request("terminal.kill", { terminal: terminal.address });
      const finished = await request("terminal.get", { terminal: terminal.address });
      if (owns(finished) && finished.state === "finished") await request("terminal.rm", { terminal: terminal.address });
    } catch (error) {
      errors.push(error);
    }
  }
  return errors;
}

export async function ensureInspector({
  request,
  sessionId,
  parent,
  run,
  wrapper,
  piEntry,
  palette,
  node = process.execPath,
}) {
  const labels = inspectorLabels(sessionId, run.id);
  const find = async () => {
    const result = await request("terminal.list", { labels });
    return result.terminals?.find((t) => t.state === "live");
  };
  const existing = await find();
  if (existing) return { address: existing.address, created: false };
  const argv = [node, wrapper, "--async-dir", run.asyncDir, "--run-id", run.id, "--label", run.agent || "subagent"];
  if (piEntry) argv.push("--pi-entry", piEntry);
  if (palette) argv.push("--palette", JSON.stringify(palette));
  try {
    const result = await request("terminal.run", {
      argv,
      cwd: run.cwd,
      parent,
      caller: parent,
      no_notify: true,
      wait: false,
      keep: false,
      labels,
      name: inspectorName(sessionId, run.id),
    });
    return { address: result.address, created: true };
  } catch (error) {
    // A timeout can mean the launch succeeded. Reconcile; never blindly retry a spawn.
    const found = await find().catch(() => undefined);
    if (found) return { address: found.address, created: false };
    throw error;
  }
}
