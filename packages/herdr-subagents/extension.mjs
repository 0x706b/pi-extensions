import { readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { activeState, clearInspectors, coreRequest, ensureInspector } from "./core.mjs";
import { readoutPalette } from "./readout.mjs";

const REF = "herdr-subagents:run:v1";
const OPENED = "herdr-subagents:opened:v1";
const SETTING = "herdr-subagents:enabled:v1";
const wrapper = fileURLToPath(new URL("./inspector.mjs", import.meta.url));

/** Only persisted lifecycle facts establish ownership, not event traffic or file age. */
export function ownedRun(ref, identities) {
  if (!ref || typeof ref.id !== "string" || typeof ref.asyncDir !== "string" || !isAbsolute(ref.asyncDir)) return;
  const status = JSON.parse(readFileSync(join(ref.asyncDir, "status.json"), "utf8"));
  if (status.runId !== ref.id || !identities.includes(status.sessionId)) return;
  return {
    id: ref.id,
    asyncDir: ref.asyncDir,
    state: status.state,
    cwd: typeof status.cwd === "string" ? status.cwd : undefined,
    // Never put raw task/goal prompts into terminal names, titles or labels.
    agent: String(status.steps?.[0]?.agent || ref.agent || "subagent")
      .replace(/[\x00-\x1f\x7f]/g, "")
      .slice(0, 80),
  };
}

export default function install(pi, options = {}) {
  const env = options.env ?? process.env;
  const request = options.request ?? ((method, params) => coreRequest(env.HC_TERMINAL_SOCKET, method, params));
  const piEntry = options.piEntry ?? process.argv[1];
  let ctx;
  let enabled = true;
  let closed = false;
  let chain = Promise.resolve();
  const refs = new Map();
  const opened = new Set();
  const warned = new Set();
  const unsubscribers = [];
  const supported = () => ctx?.mode === "tui" && !!env.HC_TERMINAL_SOCKET && !!env.HC_TERMINAL_ID && !closed;
  const identities = () => [ctx.sessionManager.getSessionId(), ctx.sessionManager.getSessionFile()].filter(Boolean);

  function warn(id, error) {
    if (closed || warned.has(id)) return;
    warned.add(id);
    ctx?.ui.notify(`Herdr subagent inspector: ${error.message ?? error}`, "warning");
  }
  async function open(ref) {
    if (!supported() || !enabled || opened.has(ref.id)) return;
    try {
      const run = ownedRun(ref, identities());
      if (!run || !activeState(run.state)) return;
      const result = await ensureInspector({
        request,
        sessionId: ctx.sessionManager.getSessionId(),
        parent: env.HC_TERMINAL_ID,
        run,
        wrapper,
        piEntry,
        palette: readoutPalette(ctx.ui.theme),
      });
      opened.add(run.id);
      if (!closed) pi.appendEntry(OPENED, { id: run.id, address: result.address });
    } catch (error) {
      warn(ref.id, error);
    }
  }
  function enqueue(ref) {
    if (!supported()) return;
    // Serialize launch reconciliation, without blocking the agent's tool or event handler.
    chain = chain.then(() => open(ref)).catch((error) => warn(ref.id, error));
  }
  function remember(ref, persist = true) {
    if (!supported() || !ref || typeof ref.id !== "string" || typeof ref.asyncDir !== "string") return;
    if (!refs.has(ref.id)) {
      const saved = { id: ref.id, asyncDir: ref.asyncDir, agent: ref.agent };
      refs.set(ref.id, saved);
      if (persist) pi.appendEntry(REF, saved);
    }
    enqueue(refs.get(ref.id));
  }
  function fromDetails(details, persist = true) {
    if (details?.asyncDir) remember({ id: details.asyncId ?? details.runId, asyncDir: details.asyncDir }, persist);
  }

  unsubscribers.push(
    pi.events.on("subagent:async-started", (data) => {
      if (!supported() || !identities().includes(data?.sessionId)) return;
      remember(data);
    }),
  );
  pi.on("session_start", async (_event, context) => {
    ctx = context;
    if (!supported()) return;
    // Reconcile leftovers from sessions that ended before cleanup was installed or could finish.
    try {
      const errors = await clearInspectors({
        request,
        parent: env.HC_TERMINAL_ID,
        exceptSessionId: ctx.sessionManager.getSessionId(),
      });
      if (errors.length) throw errors[0];
    } catch (error) {
      warn("startup-cleanup", error);
    }
    // Replay current branch, including async launches made before this extension was installed.
    for (const entry of ctx.sessionManager.getBranch()) {
      if (entry.type === "custom" && entry.customType === SETTING) enabled = entry.data?.enabled !== false;
      if (entry.type === "custom" && entry.customType === OPENED && typeof entry.data?.id === "string")
        opened.add(entry.data.id);
      if (entry.type === "custom" && entry.customType === REF && entry.data?.id) refs.set(entry.data.id, entry.data);
      if (entry.type === "message" && entry.message?.role === "toolResult" && entry.message.toolName === "subagent") {
        const d = entry.message.details;
        if (d?.asyncDir && (d.asyncId || d.runId))
          refs.set(d.asyncId ?? d.runId, { id: d.asyncId ?? d.runId, asyncDir: d.asyncDir });
      }
    }
    for (const ref of refs.values()) enqueue(ref);
  });
  pi.on("tool_result", (event) => {
    if (event.toolName === "subagent") fromDetails(event.details);
  });
  pi.registerCommand("herdr-subagents", {
    description: "Desktop Herdr inspectors: status | on | off | refresh",
    handler: async (args, context) => {
      ctx = context;
      if (!supported()) {
        ctx.ui.notify(
          "Run Pi in a herdr-core terminal (HC_TERMINAL_ID and HC_TERMINAL_SOCKET are required). This is not the Herdr TUI integration.",
          "warning",
        );
        return;
      }
      const action = args.trim() || "status";
      if (action === "on" || action === "off") {
        enabled = action === "on";
        pi.appendEntry(SETTING, { enabled });
      } else if (action !== "status" && action !== "refresh") {
        ctx.ui.notify("Usage: /herdr-subagents [status|on|off|refresh]", "warning");
        return;
      }
      if (action === "on" || action === "refresh") {
        warned.clear();
        for (const ref of refs.values()) enqueue(ref);
        await chain;
      }
      ctx.ui.notify(
        `Herdr inspectors ${enabled ? "on" : "off"}; ${opened.size} opened in this session. Existing inspectors stay open; closing one never stops its subagent.`,
        "info",
      );
    },
  });
  pi.on("session_shutdown", async (event) => {
    const clear = event?.reason === "new" && supported();
    closed = true;
    for (const unsubscribe of unsubscribers) unsubscribe();
    // Drain any launch already in flight before enumerating the old session's displays.
    await chain;
    if (clear) {
      try {
        // Include older orphaned sessions in this parent, not just the session being left.
        const errors = await clearInspectors({ request, parent: env.HC_TERMINAL_ID });
        if (errors.length) throw new Error(`${errors.length} inspector(s) could not be cleared: ${errors[0].message}`);
      } catch (error) {
        ctx.ui.notify(`Herdr inspector cleanup: ${error.message ?? error}`, "warning");
      }
    }
    // Reload preserves inspectors; /new clears only displays, never detached work.
  });
}
