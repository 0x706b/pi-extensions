import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { visibleWidth } from "@earendil-works/pi-tui";
import {
  classifyWindowLabel,
  formatCountdown,
  parseRateLimitHeaders,
  parseSnapshot,
  parseStreamRateLimits,
  renderLimitLine,
  type LimitSnapshot,
  type LimitTheme,
} from "./limits.ts";

const agentDir = mkdtempSync(join(tmpdir(), "openai-limit-test-"));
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

const statePath = join(agentDir, "extensions", "openai-limit", "state.json");
const root = fileURLToPath(new URL("../", import.meta.resolve("@earendil-works/pi-coding-agent")));
const { loadExtensions } = await import(pathToFileURL(join(root, "dist/core/extensions/loader.js")).href);
const extensionPath = fileURLToPath(new URL("./index.ts", import.meta.url));

const plainTheme: LimitTheme = {
  fg: (_color, text) => text,
};

const taggedTheme: LimitTheme = {
  fg: (color, text) => `<${color}>${text}</${color}>`,
};

const NOW = 1_700_000_000_000;

interface MockModel {
  provider: string;
  id: string;
}

interface WidgetCall {
  key: string;
  factory: unknown;
  options: { placement?: string } | undefined;
}

async function setup({
  mode = "tui",
  model = { provider: "openai-codex", id: "gpt-5" } as MockModel | undefined,
  oauth = false,
  preserveState = false,
} = {}) {
  if (!preserveState) {
    rmSync(statePath, { force: true });
  }

  const loaded = await loadExtensions([extensionPath], process.cwd());
  assert.deepEqual(loaded.errors, []);
  assert.equal(loaded.extensions.length, 1);
  const extension = loaded.extensions[0];
  assert.equal(extension.tools.size, 0);
  assert.equal(extension.commands.size, 0);

  const widgetCalls: WidgetCall[] = [];
  let mountedComponent: { render(width: number): string[]; invalidate(): void; dispose?(): void } | undefined;
  let renderRequests = 0;
  let getProviderAuthCalls = 0;

  const tui = {
    requestRender: () => {
      renderRequests++;
    },
  };

  const ctx = {
    mode,
    model,
    modelRegistry: {
      isUsingOAuth: (candidate: MockModel | undefined) => candidate?.provider === "openai" && oauth,
      getProviderAuth: () => {
        getProviderAuthCalls++;
        throw new Error("getProviderAuth must never be called");
      },
    },
    ui: {
      theme: plainTheme,
      setWidget: (
        key: string,
        content: ((t: typeof tui, theme: LimitTheme) => typeof mountedComponent) | undefined,
        options?: { placement?: string },
      ) => {
        widgetCalls.push({ key, factory: content, options });
        if (typeof content === "function") {
          mountedComponent = content(tui, plainTheme);
        } else {
          mountedComponent?.dispose?.();
          mountedComponent = undefined;
        }
      },
    },
  };

  const emit = async (type: string, event: Record<string, unknown> = {}) => {
    for (const handler of extension.handlers.get(type) ?? []) {
      await handler({ type, ...event }, ctx);
    }
  };

  await emit("session_start", { reason: "startup" });

  return {
    ctx,
    emit,
    widgetCalls,
    getMounted: () => mountedComponent,
    getRenderRequests: () => renderRequests,
    getProviderAuthCalls: () => getProviderAuthCalls,
    setModel: async (nextModel: MockModel | undefined, nextOauth = false) => {
      const previousModel = ctx.model;
      ctx.model = nextModel;
      oauth = nextOauth;
      await emit("model_select", { model: nextModel, previousModel, source: "set" });
    },
  };
}

test("classifyWindowLabel derives labels from duration before slot fallback", () => {
  assert.equal(classifyWindowLabel(300, "primary"), "5h");
  assert.equal(classifyWindowLabel(360, "secondary"), "5h");
  assert.equal(classifyWindowLabel(720, "primary"), "12h");
  assert.equal(classifyWindowLabel(1440, "primary"), "1d");
  assert.equal(classifyWindowLabel(2880, "primary"), "2d");
  assert.equal(classifyWindowLabel(6 * 1440, "primary"), "wk");
  assert.equal(classifyWindowLabel(10080, "primary"), "wk");
  assert.equal(classifyWindowLabel(8 * 1440, "secondary"), "wk");
  assert.equal(classifyWindowLabel(14400, "secondary"), "10d");
  assert.equal(classifyWindowLabel(undefined, "primary"), "5h");
  assert.equal(classifyWindowLabel(undefined, "secondary"), "wk");
  assert.equal(classifyWindowLabel(0, "secondary"), "wk");
  assert.equal(classifyWindowLabel(-300, "primary"), "5h");
  assert.equal(classifyWindowLabel(Number.NaN, "secondary"), "wk");
});

test("parseStreamRateLimits parses normal, weekly-only, reversed, and malformed payloads", () => {
  const normal = parseStreamRateLimits(
    {
      type: "codex.rate_limits",
      plan_type: " plus ",
      extra: "ignored",
      rate_limits: {
        primary: { used_percent: 28, window_minutes: 300, resets_at: 1_700_008_040, extra: true },
        secondary: { used_percent: 59, window_minutes: 10080, resets_at: 1_700_277_200 },
      },
    },
    NOW,
  );
  assert.deepEqual(normal, {
    planType: "plus",
    updatedAt: NOW,
    windows: [
      { label: "5h", usedPercent: 28, windowMinutes: 300, resetsAt: 1_700_008_040_000 },
      { label: "wk", usedPercent: 59, windowMinutes: 10080, resetsAt: 1_700_277_200_000 },
    ],
  });

  // Pro weekly-only plan omits secondary and puts weekly window in primary.
  const weeklyOnly = parseStreamRateLimits(
    {
      type: "codex.rate_limits",
      plan_type: "pro",
      rate_limits: {
        primary: { used_percent: 12, window_minutes: 10080, resets_at: 1_700_277_200 },
      },
    },
    NOW,
  );
  assert.deepEqual(weeklyOnly, {
    planType: "pro",
    updatedAt: NOW,
    windows: [{ label: "wk", usedPercent: 12, windowMinutes: 10080, resetsAt: 1_700_277_200_000 }],
  });

  // Reversed durations still sort shortest first.
  const reversed = parseStreamRateLimits(
    {
      type: "codex.rate_limits",
      rate_limits: {
        primary: { used_percent: 50, window_minutes: 10080 },
        secondary: { used_percent: 10, window_minutes: 300 },
      },
    },
    NOW,
  );
  assert.deepEqual(
    reversed?.windows.map((w) => w.label),
    ["5h", "wk"],
  );

  // Missing window_minutes preserves primary before secondary.
  const noDuration = parseStreamRateLimits(
    {
      type: "codex.rate_limits",
      rate_limits: {
        primary: { used_percent: 25 },
        secondary: { used_percent: 40 },
      },
    },
    NOW,
  );
  assert.deepEqual(
    noDuration?.windows.map((w) => w.label),
    ["5h", "wk"],
  );

  // Rejects invalid primary percentage while keeping valid secondary window.
  const partial = parseStreamRateLimits(
    {
      type: "codex.rate_limits",
      rate_limits: {
        primary: { used_percent: 101, window_minutes: 300 },
        secondary: { used_percent: 20, window_minutes: 10080 },
      },
    },
    NOW,
  );
  assert.equal(partial?.windows.length, 1);
  assert.equal(partial?.windows[0].label, "wk");

  for (const invalid of [
    null,
    undefined,
    [],
    "bad",
    { type: "other", rate_limits: { primary: { used_percent: 10 } } },
    { type: "codex.rate_limits", rate_limits: null },
    { type: "codex.rate_limits", rate_limits: {} },
    { type: "codex.rate_limits", rate_limits: { primary: { used_percent: -1 } } },
    { type: "codex.rate_limits", rate_limits: { primary: { used_percent: Number.NaN } } },
    { type: "codex.rate_limits", rate_limits: { primary: { used_percent: Number.POSITIVE_INFINITY } } },
    { type: "codex.rate_limits", rate_limits: { primary: { used_percent: "50" } } },
  ]) {
    assert.equal(parseStreamRateLimits(invalid, NOW), undefined);
  }
});

test("parseRateLimitHeaders handles mixed case, reset-at preference, reset-after-seconds fallback, and invalid values", () => {
  const mixed = parseRateLimitHeaders(
    {
      "X-Codex-Plan-Type": "plus",
      "X-Codex-Primary-Used-Percent": "28",
      "x-codex-PRIMARY-window-minutes": "300",
      "X-Codex-Primary-Reset-At": "1700008040",
      "X-Codex-Primary-Reset-After-Seconds": "999",
      "x-codex-secondary-used-percent": "59",
      "x-codex-secondary-window-minutes": "10080",
      "x-codex-secondary-reset-at": "invalid",
      "x-codex-secondary-reset-after-seconds": "3600",
    },
    NOW,
  );
  assert.deepEqual(mixed, {
    planType: "plus",
    updatedAt: NOW,
    windows: [
      { label: "5h", usedPercent: 28, windowMinutes: 300, resetsAt: 1_700_008_040_000 },
      { label: "wk", usedPercent: 59, windowMinutes: 10080, resetsAt: NOW + 3_600_000 },
    ],
  });

  // Negative reset-at is invalid and falls back to reset-after-seconds.
  const fallback = parseRateLimitHeaders(
    {
      "x-codex-primary-used-percent": "40",
      "x-codex-primary-reset-at": "-5",
      "x-codex-primary-reset-after-seconds": "120",
    },
    NOW,
  );
  assert.equal(fallback?.windows[0].resetsAt, NOW + 120_000);

  // Negative reset-after-seconds yields no resetsAt.
  const noReset = parseRateLimitHeaders(
    {
      "x-codex-primary-used-percent": "40",
      "x-codex-primary-reset-after-seconds": "-10",
    },
    NOW,
  );
  assert.equal("resetsAt" in noReset!.windows[0], false);

  assert.equal(parseRateLimitHeaders({ "x-ratelimit-remaining": "100" }, NOW), undefined);
  assert.equal(parseRateLimitHeaders({ "x-codex-primary-used-percent": "101" }, NOW), undefined);
  assert.equal(parseRateLimitHeaders({ "x-codex-primary-used-percent": "-0.1" }, NOW), undefined);
  assert.equal(parseRateLimitHeaders({ "x-codex-primary-used-percent": "   " }, NOW), undefined);
  assert.equal(parseRateLimitHeaders({ "x-codex-primary-used-percent": "NaN" }, NOW), undefined);
});

test("parseSnapshot accepts valid objects, strips extra fields, and rejects invalid schemas", () => {
  const valid = parseSnapshot({
    planType: "pro",
    updatedAt: NOW,
    extra: "strip-me",
    windows: [
      { label: "5h", usedPercent: 25, windowMinutes: 300, resetsAt: NOW + 60_000, injected: true },
      { label: "wk", usedPercent: 50 },
    ],
  });
  assert.deepEqual(valid, {
    planType: "pro",
    updatedAt: NOW,
    windows: [
      { label: "5h", usedPercent: 25, windowMinutes: 300, resetsAt: NOW + 60_000 },
      { label: "wk", usedPercent: 50 },
    ],
  });
  assert.equal(Object.hasOwn(valid!, "extra"), false);
  assert.equal(Object.hasOwn(valid!.windows[0], "injected"), false);

  for (const invalid of [
    null,
    [],
    { updatedAt: -1, windows: [{ label: "5h", usedPercent: 10 }] },
    { updatedAt: "bad", windows: [{ label: "5h", usedPercent: 10 }] },
    { updatedAt: NOW, windows: [] },
    { updatedAt: NOW, windows: [{ label: " ", usedPercent: 10 }] },
    { updatedAt: NOW, windows: [{ label: "5h", usedPercent: 120 }] },
    { updatedAt: NOW, windows: [{ label: "5h", usedPercent: 10, windowMinutes: 0 }] },
    { updatedAt: NOW, windows: [{ label: "5h", usedPercent: 10, resetsAt: -5 }] },
    { updatedAt: NOW, planType: "", windows: [{ label: "5h", usedPercent: 10 }] },
    { updatedAt: NOW, planType: 42, windows: [{ label: "5h", usedPercent: 10 }] },
  ]) {
    assert.equal(parseSnapshot(invalid), undefined);
  }
});

test("formatCountdown formats days, hours, minutes, and sub-minute intervals", () => {
  assert.equal(formatCountdown(NOW + 30_000, NOW), "<1m");
  assert.equal(formatCountdown(NOW + 59_999, NOW), "<1m");
  assert.equal(formatCountdown(NOW + 60_000, NOW), "1m");
  assert.equal(formatCountdown(NOW + 45 * 60_000, NOW), "45m");
  assert.equal(formatCountdown(NOW + 60 * 60_000, NOW), "1h0m");
  assert.equal(formatCountdown(NOW + (2 * 60 + 14) * 60_000, NOW), "2h14m");
  assert.equal(formatCountdown(NOW + 24 * 60 * 60_000, NOW), "1d0h");
  assert.equal(formatCountdown(NOW + (3 * 24 + 5) * 60 * 60_000, NOW), "3d5h");
  assert.equal(formatCountdown(NOW, NOW), "reset");
  assert.equal(formatCountdown(NOW - 1000, NOW), "reset");
});

test("renderLimitLine handles full bars, color thresholds, expired reset, missing reset, and narrow width", () => {
  const snapshot: LimitSnapshot = {
    updatedAt: NOW,
    windows: [
      { label: "5h", usedPercent: 28, windowMinutes: 300, resetsAt: NOW + (2 * 60 + 14) * 60_000 },
      { label: "wk", usedPercent: 59, windowMinutes: 10080, resetsAt: NOW + (3 * 24 + 5) * 60 * 60_000 },
    ],
  };

  assert.equal(renderLimitLine(snapshot, 80, plainTheme, NOW), "5h ███████░░░ 72% · 2h14m  wk ████░░░░░░ 41% · 3d5h");

  // Color thresholds: >50 success, 21..50 warning, <=20 error.
  for (const [usedPercent, expectedColor] of [
    [0, "success"],
    [49, "success"],
    [50, "warning"],
    [79, "warning"],
    [80, "error"],
    [100, "error"],
  ] as const) {
    const line = renderLimitLine({ updatedAt: NOW, windows: [{ label: "5h", usedPercent }] }, 80, taggedTheme, NOW);
    assert.match(line, new RegExp(`<${expectedColor}>[█░]{10} ${100 - usedPercent}%</${expectedColor}>`));
    assert.doesNotMatch(line, /·/);
  }

  // Expired window renders dimmed reset text without stale percentage or bar.
  const expiredLine = renderLimitLine(
    {
      updatedAt: NOW,
      windows: [
        { label: "5h", usedPercent: 95, resetsAt: NOW },
        { label: "wk", usedPercent: 59, resetsAt: NOW + (3 * 24 + 5) * 60 * 60_000 },
      ],
    },
    80,
    taggedTheme,
    NOW,
  );
  assert.ok(expiredLine.startsWith("<dim>5h reset</dim>  "));
  assert.doesNotMatch(expiredLine, /5%/);

  // Drops bars before percentages on narrow width.
  const noBars = renderLimitLine(snapshot, 35, plainTheme, NOW);
  assert.equal(noBars, "5h 72% · 2h14m  wk 41% · 3d5h");
  assert.ok(visibleWidth(noBars) <= 35);

  // Truncates when even bar-less text exceeds terminal width.
  const truncated = renderLimitLine(snapshot, 12, plainTheme, NOW);
  assert.ok(visibleWidth(truncated) <= 12);
  assert.equal(renderLimitLine(snapshot, 0, plainTheme, NOW), "");
});

test("stays hidden without snapshot, gates eligibility, and never calls fetch or getProviderAuth", async () => {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = (async () => {
    fetchCalls++;
    throw new Error("fetch must never be called");
  }) as typeof fetch;

  try {
    const app = await setup({ model: { provider: "openai-codex", id: "gpt-5" } });
    assert.equal(app.getMounted(), undefined);
    assert.equal(app.widgetCalls.at(-1)?.factory, undefined);
    assert.equal(app.getProviderAuthCalls(), 0);
    assert.equal(fetchCalls, 0);

    // Stream event on ineligible provider is ignored.
    await app.setModel({ provider: "anthropic", id: "claude" });
    await app.emit("provider_stream_event", {
      provider: "openai-codex",
      api: "openai-codex-responses",
      model: "gpt-5",
      data: { type: "codex.rate_limits", rate_limits: { primary: { used_percent: 20, window_minutes: 300 } } },
    });
    assert.equal(app.getMounted(), undefined);
    assert.equal(existsSync(statePath), false);

    // Stream event on openai API key (isUsingOAuth === false) is ignored.
    await app.setModel({ provider: "openai", id: "gpt-5" }, false);
    await app.emit("provider_stream_event", {
      provider: "openai",
      api: "openai-responses",
      model: "gpt-5",
      data: { type: "codex.rate_limits", rate_limits: { primary: { used_percent: 20, window_minutes: 300 } } },
    });
    assert.equal(app.getMounted(), undefined);
    assert.equal(existsSync(statePath), false);

    // Stream event on openai-codex mounts aboveEditor and writes state.json with mode 0o600.
    await app.setModel({ provider: "openai-codex", id: "gpt-5" });
    await app.emit("provider_stream_event", {
      provider: "openai-codex",
      api: "openai-codex-responses",
      model: "gpt-5",
      data: {
        type: "codex.rate_limits",
        plan_type: "plus",
        rate_limits: {
          primary: { used_percent: 28, window_minutes: 300, resets_at: Math.floor((Date.now() + 3_600_000) / 1000) },
          secondary: {
            used_percent: 59,
            window_minutes: 10080,
            resets_at: Math.floor((Date.now() + 86_400_000) / 1000),
          },
        },
      },
    });
    assert.ok(app.getMounted());
    const mountCall = app.widgetCalls.findLast((call) => typeof call.factory === "function");
    assert.equal(mountCall?.key, "openai-limit");
    assert.deepEqual(mountCall?.options, { placement: "aboveEditor" });
    assert.equal(statSync(statePath).mode & 0o777, 0o600);
    assert.match(app.getMounted()!.render(80)[0], /5h.*72%.*wk.*41%/);

    // Switching to openai API key hides the widget; openai OAuth shows it again.
    await app.setModel({ provider: "openai", id: "gpt-5" }, false);
    assert.equal(app.getMounted(), undefined);
    assert.equal(app.widgetCalls.at(-1)?.factory, undefined);

    await app.setModel({ provider: "openai", id: "gpt-5" }, true);
    assert.ok(app.getMounted());

    // Header update on openai OAuth updates snapshot.
    await app.emit("after_provider_response", {
      status: 200,
      headers: {
        "X-Codex-Primary-Used-Percent": "10",
        "X-Codex-Primary-Window-Minutes": "300",
        "X-Codex-Primary-Reset-After-Seconds": "7200",
      },
    });
    assert.match(app.getMounted()!.render(80)[0], /5h.*90%/);

    // Undefined model hides the widget.
    await app.setModel(undefined);
    assert.equal(app.getMounted(), undefined);

    assert.equal(app.getProviderAuthCalls(), 0);
    assert.equal(fetchCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("persists across reloads for openai-codex and openai OAuth, and ignores corrupt files", async () => {
  const first = await setup({ model: { provider: "openai-codex", id: "gpt-5" } });
  await first.emit("provider_stream_event", {
    provider: "openai-codex",
    api: "openai-codex-responses",
    model: "gpt-5",
    data: {
      type: "codex.rate_limits",
      rate_limits: { primary: { used_percent: 35, window_minutes: 300 } },
    },
  });
  await first.emit("session_shutdown", { reason: "quit" });

  const reloadedCodex = await setup({ model: { provider: "openai-codex", id: "gpt-5" }, preserveState: true });
  assert.ok(reloadedCodex.getMounted());
  assert.match(reloadedCodex.getMounted()!.render(80)[0], /5h.*65%/);
  await reloadedCodex.emit("session_shutdown", { reason: "quit" });

  const reloadedOAuth = await setup({ model: { provider: "openai", id: "gpt-5" }, oauth: true, preserveState: true });
  assert.ok(reloadedOAuth.getMounted());
  assert.match(reloadedOAuth.getMounted()!.render(80)[0], /5h.*65%/);
  await reloadedOAuth.emit("session_shutdown", { reason: "quit" });

  // Non-TUI modes stay inactive even when state.json exists.
  for (const mode of ["rpc", "json", "print"]) {
    const app = await setup({ mode, preserveState: true });
    assert.equal(app.widgetCalls.length, 0);
    assert.equal(app.getMounted(), undefined);
  }

  // Corrupt state.json is ignored without overwriting it.
  mkdirSync(dirname(statePath), { recursive: true });
  for (const content of ["not json", '{"updatedAt":123,"windows":[]}', '{"windows":"bad"}']) {
    writeFileSync(statePath, content);
    const app = await setup({ preserveState: true });
    assert.equal(app.getMounted(), undefined);
    assert.equal(readFileSync(statePath, "utf8"), content);
  }
});

test("event handlers never throw on malformed payloads or save failures", async () => {
  const app = await setup({ model: { provider: "openai-codex", id: "gpt-5" } });
  const tempDir = `${statePath}.${process.pid}.tmp`;
  mkdirSync(tempDir, { recursive: true });
  try {
    await app.emit("provider_stream_event", {
      provider: "openai-codex",
      api: "openai-codex-responses",
      model: "gpt-5",
      data: { type: "codex.rate_limits", rate_limits: { primary: { used_percent: 30, window_minutes: 300 } } },
    });
    assert.ok(app.getMounted());
    assert.match(app.getMounted()!.render(80)[0], /5h.*70%/);

    await app.emit("provider_stream_event", {
      provider: "openai-codex",
      api: "openai-codex-responses",
      model: "gpt-5",
      data: "not-an-object",
    });
    await app.emit("after_provider_response", {
      status: 200,
      headers: { "x-codex-primary-used-percent": "15", "x-codex-primary-window-minutes": "300" },
    });
    assert.match(app.getMounted()!.render(80)[0], /5h.*85%/);
    await app.emit("after_provider_response", {
      status: 500,
      headers: null as unknown as Record<string, string>,
    });
    assert.match(app.getMounted()!.render(80)[0], /5h.*85%/);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
    await app.emit("session_shutdown", { reason: "quit" });
  }
});

test("60-second timer refreshes visible widget and clears on hide or shutdown", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: NOW });
  const app = await setup({ model: { provider: "openai-codex", id: "gpt-5" } });

  await app.emit("provider_stream_event", {
    provider: "openai-codex",
    api: "openai-codex-responses",
    model: "gpt-5",
    data: {
      type: "codex.rate_limits",
      rate_limits: {
        primary: { used_percent: 25, window_minutes: 300, resets_at: Math.floor((NOW + 120_000) / 1000) },
      },
    },
  });
  assert.match(app.getMounted()!.render(80)[0], /5h.*75% · 2m/);
  const initialRenders = app.getRenderRequests();

  t.mock.timers.tick(60_000);
  assert.equal(app.getRenderRequests(), initialRenders + 1);
  assert.match(app.getMounted()!.render(80)[0], /5h.*75% · 1m/);

  t.mock.timers.tick(60_000);
  assert.equal(app.getRenderRequests(), initialRenders + 2);
  assert.equal(app.getMounted()!.render(80)[0], "5h reset");

  // Switching to an ineligible model stops the timer.
  await app.setModel({ provider: "anthropic", id: "claude" });
  const hiddenRenders = app.getRenderRequests();
  t.mock.timers.tick(180_000);
  assert.equal(app.getRenderRequests(), hiddenRenders);

  // Returning restarts the timer; session_shutdown stops it and unmounts the widget.
  await app.setModel({ provider: "openai-codex", id: "gpt-5" });
  t.mock.timers.tick(60_000);
  assert.equal(app.getRenderRequests(), hiddenRenders + 1);

  await app.emit("session_shutdown", { reason: "quit" });
  assert.equal(app.getMounted(), undefined);
  assert.equal(app.widgetCalls.at(-1)?.factory, undefined);
  const shutdownRenders = app.getRenderRequests();
  t.mock.timers.tick(180_000);
  assert.equal(app.getRenderRequests(), shutdownRenders);
});
