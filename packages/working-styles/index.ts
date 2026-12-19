import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { CYLON_PERIOD, cylonFrame } from "./working-cylon.ts";
import { HELIX_PERIOD, helixFrame } from "./working-helix.ts";
import { MATRIX_RAIN_PERIOD, MATRIX_RAIN_STEP_MS, matrixRainFrame } from "./working-matrix-rain.ts";
import { MATRIX_PERIOD, MATRIX_STEP_MS, matrixFrame } from "./working-matrix.ts";
import { SNAKE_PERIOD, snakeFrame } from "./working-snake.ts";
import { WAVE_PERIOD, WAVE_STEP_MS, waveFrame } from "./working-wave.ts";

interface WorkingStyle {
  readonly id: string;
  readonly label: string;
  readonly period: number;
  readonly intervalMs: number;
  readonly frame: (tick: number, theme?: Theme) => string;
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

export default function (pi: ExtensionAPI) {
  let style: WorkingStyle | undefined = STYLES[0];

  const apply = (ctx: ExtensionContext) => {
    if (ctx.mode !== "tui") {
      return;
    }

    const current = style;
    ctx.ui.setWorkingIndicator(
      current
        ? {
            frames: Array.from({ length: current.period }, (_, tick) => current.frame(tick, ctx.ui.theme)),
            intervalMs: current.intervalMs,
          }
        : undefined,
    );
  };

  pi.on("session_start", (_event, ctx) => apply(ctx));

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
      ctx.ui.notify(`Working style: ${style?.label ?? "Pi spinner"}`, "info");
    },
  });
}
