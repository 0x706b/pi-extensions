import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";
import {
  parseRateLimitHeaders,
  parseSnapshot,
  parseStreamRateLimits,
  renderLimitLine,
  type LimitSnapshot,
} from "./limits.ts";

const WIDGET_KEY = "openai-limit";
const REFRESH_INTERVAL_MS = 60_000;

function isEligibleModel(ctx: ExtensionContext): boolean {
  const model = ctx.model;
  if (!model) {
    return false;
  }
  if (model.provider === "openai-codex") {
    return true;
  }
  return model.provider === "openai" && ctx.modelRegistry.isUsingOAuth(model) === true;
}

function loadSnapshot(statePath: string): LimitSnapshot | undefined {
  try {
    const raw = readFileSync(statePath, "utf8");
    return parseSnapshot(JSON.parse(raw));
  } catch {
    return undefined;
  }
}

function saveSnapshot(statePath: string, snapshot: LimitSnapshot): void {
  try {
    mkdirSync(dirname(statePath), { recursive: true });
    const temporaryPath = `${statePath}.${process.pid}.tmp`;
    writeFileSync(temporaryPath, JSON.stringify(snapshot), { mode: 0o600 });
    renameSync(temporaryPath, statePath);
  } catch {
    // Suppress persistence errors so active streams never abort.
  }
}

export default function openaiLimitExtension(pi: ExtensionAPI) {
  const statePath = join(getAgentDir(), "extensions", "openai-limit", "state.json");
  let snapshot: LimitSnapshot | undefined;
  let mounted = false;
  let activeTui: TUI | undefined;
  let refreshTimer: ReturnType<typeof setInterval> | undefined;

  const stopTimer = () => {
    if (refreshTimer !== undefined) {
      clearInterval(refreshTimer);
      refreshTimer = undefined;
    }
  };

  const startTimer = () => {
    if (refreshTimer !== undefined) {
      return;
    }
    refreshTimer = setInterval(() => {
      activeTui?.requestRender();
    }, REFRESH_INTERVAL_MS);
    refreshTimer.unref?.();
  };

  const sync = (ctx: ExtensionContext) => {
    if (ctx.mode !== "tui") {
      stopTimer();
      activeTui = undefined;
      mounted = false;
      return;
    }

    if (!isEligibleModel(ctx) || !snapshot) {
      stopTimer();
      activeTui = undefined;
      mounted = false;
      ctx.ui.setWidget(WIDGET_KEY, undefined);
      return;
    }

    if (!mounted) {
      mounted = true;
      ctx.ui.setWidget(
        WIDGET_KEY,
        (tui, theme) => {
          activeTui = tui;
          return {
            render(width: number): string[] {
              if (!snapshot) {
                return [];
              }
              return [renderLimitLine(snapshot, width, theme)];
            },
            invalidate() {},
            dispose() {
              if (activeTui === tui) {
                activeTui = undefined;
              }
            },
          };
        },
        { placement: "aboveEditor" },
      );
    } else {
      activeTui?.requestRender();
    }

    startTimer();
  };

  pi.on("session_start", (_event, ctx) => {
    stopTimer();
    activeTui = undefined;
    mounted = false;
    if (ctx.mode !== "tui") {
      return;
    }
    snapshot = loadSnapshot(statePath);
    sync(ctx);
  });

  pi.on("model_select", (_event, ctx) => {
    sync(ctx);
  });

  pi.on("provider_stream_event", (event, ctx) => {
    try {
      if (event.provider !== "openai-codex" && event.provider !== "openai") {
        return;
      }
      if (!isEligibleModel(ctx)) {
        return;
      }
      const next = parseStreamRateLimits(event.data);
      if (!next) {
        return;
      }
      snapshot = next;
      saveSnapshot(statePath, next);
      sync(ctx);
    } catch {
      // Suppress errors so mapCodexEvents never aborts the active stream.
    }
  });

  pi.on("after_provider_response", (event, ctx) => {
    try {
      if (!isEligibleModel(ctx)) {
        return;
      }
      const next = parseRateLimitHeaders(event.headers);
      if (!next) {
        return;
      }
      snapshot = next;
      saveSnapshot(statePath, next);
      sync(ctx);
    } catch {
      // Suppress errors so header parsing never aborts the active stream.
    }
  });

  pi.on("session_shutdown", (_event, ctx) => {
    stopTimer();
    activeTui = undefined;
    mounted = false;
    if (ctx.mode === "tui") {
      ctx.ui.setWidget(WIDGET_KEY, undefined);
    }
  });
}
