import { once } from "node:events";
import { realpath } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { activeState, statusEscape } from "./core.mjs";
import { createReadout, loadTui } from "./readout.mjs";
import { openArtifact, TranscriptTail } from "./transcript.mjs";

const args = new Map();
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i], process.argv[i + 1]);
const asyncDir = args.get("--async-dir");
const runId = args.get("--run-id");
const label = args.get("--label") || "subagent";
if (!asyncDir || !runId) throw new Error("Missing inspector launch arguments");

const out = process.stdout;
const tui = await loadTui(args.get("--pi-entry"));
const palette = JSON.parse(args.get("--palette") ?? "{}");
const view = createReadout({ out, tui, palette });
const children = new Map();
const finishedStep = (state) => !activeState(state) && state !== "pending";
let reportedState;
let summaryState;
let lastRunError;
let problem;
let lastOutput;
let seenNoRows;

async function readStatus(dir, id) {
  const { file } = await openArtifact(join(dir, "status.json"));
  try {
    const status = JSON.parse(await file.readFile("utf8"));
    if (status?.runId !== id) throw new Error("Run identity mismatch");
    if (typeof status.state !== "string") throw new Error("Missing run state");
    return status;
  } finally {
    await file.close();
  }
}

function stepsOf(status) {
  return Array.isArray(status.steps) && status.steps.length ? status.steps : [];
}

async function workflowRows(status) {
  const root = await realpath(dirname(resolve(asyncDir)));
  const rows = [];
  for (const [index, entry] of stepsOf(status).entries()) {
    const step = entry ?? {};
    const key = `workflow:${step.workflowKey || index}`;
    const order = String(index + 1);
    let linked;
    const id = step.runId;
    if (
      step.async === true &&
      typeof id === "string" &&
      /^[\w-]+$/.test(id) &&
      id !== runId &&
      step.workflowKey &&
      status.sessionId
    ) {
      const dir = join(root, id);
      try {
        // A workflow may name only a sibling with the same owner and workflow key.
        if ((await realpath(dir)) === dir) {
          const childRun = await readStatus(dir, id);
          if (
            childRun.sessionId === status.sessionId &&
            childRun.parentWorkflowRunId === runId &&
            childRun.workflowKey === step.workflowKey
          ) {
            linked = { dir, childRun };
          }
        }
      } catch {
        /* The child can be announced before its status is readable. */
      }
    }
    if (!linked) {
      rows.push({ key, order, step, snapshot: step.async !== true });
      continue;
    }
    const nested = stepsOf(linked.childRun);
    for (const [index, child] of (nested.length ? nested : [{}]).entries()) {
      const group = nested.length > 1;
      rows.push({
        key: group ? `${key}:${index}` : key,
        order: group ? `${order}.${index + 1}` : order,
        dir: linked.dir,
        index,
        step: { ...step, ...child, status: child?.status ?? linked.childRun.state },
      });
    }
  }
  return rows;
}

function childAt(key) {
  if (!children.has(key))
    children.set(key, {
      output: new TranscriptTail(),
      stdout: new TranscriptTail(),
      stderr: new TranscriptTail(),
      errors: new Set(),
    });
  return children.get(key);
}

async function readOutput({ child, key, dir, index, step, name, multi, final, snapshot }) {
  let more = false;
  const heading = () => {
    if (!multi || lastOutput === key) return;
    view.line("");
    view.line(name, 2, "toolTitle");
    lastOutput = key;
  };
  if (snapshot) {
    const lines = Array.isArray(step.recentOutput) ? step.recentOutput : [];
    const previous = child.snapshot ?? [];
    let overlap = Math.min(previous.length, lines.length);
    while (
      overlap &&
      !lines.slice(0, overlap).every((line, index) => line === previous[previous.length - overlap + index])
    )
      overlap--;
    if (lines.length > overlap) {
      heading();
      view.output(lines.slice(overlap).join("\n"), step, 4, "output");
    }
    child.snapshot = lines;
  }
  if (!dir) return false;
  const read = async (source, filename) => {
    const path = join(dir, filename);
    try {
      const update = await child[source].read(path, final);
      child.errors.delete(source);
      more ||= !!update.more;
      if (update.restarted || update.text?.trim()) {
        heading();
        if (update.restarted) view.line("⎿ Output restarted", multi ? 4 : 2, "warning");
        if (update.text?.trim()) {
          if (source === "stdout") child.hasStdout = true;
          if (source === "stderr" && child.lastSource !== source) view.line("⎿ stderr", multi ? 4 : 2, "warning");
          if (source === "stdout" && child.lastSource === "stderr") view.line("⎿ stdout", multi ? 4 : 2);
          view.output(update.text, step, multi ? 4 : 2, source);
          child.lastSource = source;
        }
      }
    } catch (error) {
      if (child.errors.has(source)) return;
      child.errors.add(source);
      heading();
      view.line(`⎿ Cannot read ${filename}: ${error.code ?? error.message}`, multi ? 4 : 2, "warning");
    }
  };
  if (step.runner?.type === "external-cli") {
    await read("stdout", `external-${index}.stdout.log`);
    await read("stderr", `external-${index}.stderr.log`);
    if (child.hasStdout || !final || more) return more;
  }
  await read("output", `output-${index}.log`);
  return more;
}

async function refresh() {
  let status;
  try {
    status = await readStatus(asyncDir, runId);
  } catch (error) {
    const message =
      error.code === "ENOENT"
        ? "Waiting for the run’s status file…"
        : `Cannot read run status: ${error.code ?? (error instanceof SyntaxError ? "invalid JSON" : error.message)}. Retrying…`;
    if (message !== problem) view.line(message, 0, error.code === "ENOENT" ? "muted" : "warning");
    problem = message;
    return 250;
  }
  if (problem && reportedState) view.line("Run status restored.");
  problem = undefined;

  const steps = stepsOf(status);
  const multi = steps.length > 1 || ["parallel", "chain", "workflow"].includes(status.mode);
  const rows =
    status.mode === "workflow"
      ? await workflowRows(status)
      : (steps.length ? steps : [{}]).map((step, index) => ({
          key: index,
          order: String(index + 1),
          dir: asyncDir,
          index,
          step,
        }));
  const title = multi ? `Subagents · ${typeof status.mode === "string" ? status.mode : "run"}` : label;
  if (reportedState !== status.state) {
    out.write(statusEscape(status.state, `${label} · ${runId.slice(0, 8)}`, status.state));
    if (multi && (reportedState === undefined || activeState(status.state))) {
      view.header(title, status.state);
      summaryState = status.state;
    }
    reportedState = status.state;
  }

  let backlog = false;
  let workRemaining = activeState(status.state);
  if (!rows.length && seenNoRows !== status.state && workRemaining) view.line("⎿ Waiting for child runs…", 2);
  seenNoRows = rows.length ? undefined : status.state;
  for (const row of rows) {
    const step = row.step ?? {};
    const child = childAt(row.key);
    const state = typeof step.status === "string" ? step.status : status.state;
    const agent =
      step.label && step.label !== step.agent ? `${step.agent || label}: ${step.label}` : step.agent || label;
    const name = multi ? `${agent} [${row.order}]` : agent;
    const newChild = name !== child.name;
    const final = finishedStep(state);
    workRemaining ||= activeState(state);
    const indent = multi ? 2 : 0;
    if (newChild || (!final && state !== child.state)) {
      view.header(name, state, step, indent);
      child.state = state;
      lastOutput = undefined;
    }
    const task = step.description || step.task;
    if (newChild && task) view.line(`Task: ${task}`, indent + 2);
    child.name = name;
    const more = await readOutput({ ...row, child, step, name, multi, final });
    backlog ||= more;
    if (newChild && !multi && !final && !child.lastSource) view.line("⎿ Waiting for output…", 2);
    if (!final) child.settled = undefined;
    else if (!more && (state !== child.settled || step.error !== child.error)) {
      if (state !== child.state) {
        view.line("");
        view.header(name, state, step, indent);
      }
      if (step.error) view.line(`⎿ ${step.error}`, indent + 2, "error");
      if (step.model) view.line([step.model, step.thinking].filter(Boolean).join(" · "), indent + 2);
      child.state = child.settled = state;
      child.error = step.error;
      lastOutput = undefined;
    }
  }
  if (multi && !activeState(status.state) && status.state !== summaryState && !backlog) {
    view.line("");
    view.header(title, status.state);
    summaryState = status.state;
  }
  if (status.error && status.error !== lastRunError && !steps.some((step) => step?.error === status.error)) {
    view.line(`⎿ ${status.error}`, 2, "error");
  }
  lastRunError = status.error;
  return backlog ? 0 : workRemaining ? 250 : 1000;
}

for (;;) {
  const wait = await refresh();
  if (out.writableNeedDrain) await once(out, "drain");
  await delay(wait);
}
