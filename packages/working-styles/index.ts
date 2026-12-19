import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir, type ExtensionAPI, type ExtensionContext, type Theme } from "@earendil-works/pi-coding-agent";
import { CYLON_PERIOD, cylonFrame } from "./working-cylon.ts";
import { HELIX_PERIOD, helixFrame } from "./working-helix.ts";
import { MATRIX_RAIN_PERIOD, MATRIX_RAIN_STEP_MS, matrixRainFrame } from "./working-matrix-rain.ts";
import { MATRIX_PERIOD, MATRIX_STEP_MS, matrixFrame, type ThinkingLevel } from "./working-matrix.ts";
import { SNAKE_PERIOD, snakeFrame } from "./working-snake.ts";
import { WAVE_PERIOD, WAVE_STEP_MS, waveFrame } from "./working-wave.ts";

interface WorkingStyle {
  readonly id: string;
  readonly label: string;
  readonly period: number;
  readonly intervalMs: number;
  readonly frame: (tick: number, theme?: Theme, thinkingLevel?: ThinkingLevel) => string;
}

const STYLES: readonly WorkingStyle[] = [
  { id: "waves", label: "Waves", period: WAVE_PERIOD, intervalMs: WAVE_STEP_MS, frame: waveFrame },
  {
    id: "dna-helix",
    label: "DNA helix",
    period: HELIX_PERIOD,
    intervalMs: WAVE_STEP_MS,
    frame: helixFrame,
  },
  {
    id: "snake",
    label: "Snake",
    period: SNAKE_PERIOD,
    intervalMs: WAVE_STEP_MS,
    frame: (tick) => snakeFrame(tick),
  },
  {
    id: "cylon-scanner",
    label: "Cylon scanner",
    period: CYLON_PERIOD,
    intervalMs: WAVE_STEP_MS,
    frame: (tick) => cylonFrame(tick),
  },
  {
    id: "matrix",
    label: "Matrix",
    period: MATRIX_PERIOD,
    intervalMs: MATRIX_STEP_MS,
    frame: matrixFrame,
  },
  {
    id: "matrix-rain",
    label: "Matrix rain",
    period: MATRIX_RAIN_PERIOD,
    intervalMs: MATRIX_RAIN_STEP_MS,
    frame: matrixRainFrame,
  },
];

const CHOICES = [...STYLES.map(({ id, label }) => ({ value: id, label })), { value: "default", label: "Pi spinner" }];

function loadStyle(configPath: string): WorkingStyle | undefined {
  try {
    const config = JSON.parse(readFileSync(configPath, "utf8"));
    if (config?.style === "default") {
      return undefined;
    }
    if (typeof config?.style === "string") {
      return STYLES.find(({ id }) => id === config.style) ?? STYLES[0];
    }
  } catch {
    // Missing or unreadable config falls back to the initial style without overwriting user files.
  }
  return STYLES[0];
}

function saveStyle(configPath: string, id: string): void {
  mkdirSync(dirname(configPath), { recursive: true });
  const temporaryPath = `${configPath}.${process.pid}.tmp`;
  writeFileSync(temporaryPath, `${JSON.stringify({ style: id }, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporaryPath, configPath);
}

export default function (pi: ExtensionAPI) {
  const configPath = join(getAgentDir(), "extensions", "working-styles", "config.json");
  let style: WorkingStyle | undefined = loadStyle(configPath);

  const apply = (ctx: ExtensionContext) => {
    if (ctx.mode !== "tui") {
      return;
    }

    const current = style;
    ctx.ui.setWorkingIndicator(
      current
        ? {
            frames: Array.from({ length: current.period }, (_, tick) =>
              current.frame(tick, ctx.ui.theme, ctx.thinkingLevel),
            ),
            intervalMs: current.intervalMs,
          }
        : undefined,
    );
  };

  pi.on("session_start", (_event, ctx) => apply(ctx));
  pi.on("thinking_level_select", (_event, ctx) => {
    if (style?.id === "matrix" || style?.id === "matrix-rain") {
      apply(ctx);
    }
  });

  pi.registerCommand("working-style", {
    description: "Choose a working animation: waves, dna-helix, snake, cylon-scanner, matrix, matrix-rain, or default",
    getArgumentCompletions: (prefix) => {
      const matches = CHOICES.filter(({ value }) => value.startsWith(prefix.toLowerCase()));
      return matches.length > 0 ? matches : null;
    },
    handler: async (args, ctx) => {
      if (ctx.mode !== "tui") {
        ctx.ui.notify("Working animations require Pi's interactive terminal mode.", "warning");
        return;
      }

      const choice =
        args.trim().toLowerCase() ||
        (await ctx.ui.select(
          `Working style (current: ${style?.id ?? "default"})`,
          CHOICES.map(({ value }) => value),
        ));
      if (choice === undefined) {
        return;
      }

      const next = STYLES.find(({ id }) => id === choice);
      if (!next && choice !== "default") {
        ctx.ui.notify(`Usage: /working-style ${CHOICES.map(({ value }) => value).join(" | ")}`, "error");
        return;
      }

      style = next;
      apply(ctx);
      const label = style?.label ?? "Pi spinner";
      try {
        saveStyle(configPath, style?.id ?? "default");
        ctx.ui.notify(`Working style: ${label}`, "info");
      } catch (error) {
        ctx.ui.notify(`Working style: ${label} (could not save: ${String(error)})`, "warning");
      }
    },
  });
}
