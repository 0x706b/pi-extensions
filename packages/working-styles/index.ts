import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir, type ExtensionAPI, type ExtensionContext, type Theme } from "@earendil-works/pi-coding-agent";
import { CYLON_PERIOD, cylonFrame } from "./working-cylon.ts";
import { HELIX_PERIOD, helixFrame } from "./working-helix.ts";
import { MATRIX_RAIN_PERIOD, MATRIX_RAIN_STEP_MS, matrixRainFrame } from "./working-matrix-rain.ts";
import { MATRIX_PERIOD, MATRIX_STEP_MS, matrixFrame, type ThinkingLevel } from "./working-matrix.ts";
import { SNAKE_PERIOD, snakeFrame } from "./working-snake.ts";
import { WAVE_PERIOD, WAVE_STEP_MS, waveFrame } from "./working-wave.ts";
import { TEXT_WIPE_PERIOD, TEXT_WIPE_STEP_MS, textWipeFrame } from "./working-text-wipe.ts";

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
const DEFAULT_SPINNER_INTERVAL_MS = 80;
const DEFAULT_SPEED = 1;
const MIN_SPEED = 0.25;
const MAX_SPEED = 4;
const SPEED_PRESETS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4] as const;

function formatSpeed(speed: number): string {
  return `${Number(speed.toFixed(2))}x`;
}

const SPEED_CHOICES = SPEED_PRESETS.map((value) => ({
  value: formatSpeed(value),
  label: value === DEFAULT_SPEED ? "1x (default)" : formatSpeed(value),
}));

function isValidSpeed(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= MIN_SPEED && value <= MAX_SPEED;
}

function parseSpeedInput(raw: string): number | undefined {
  const normalized = raw.trim().toLowerCase();
  if (!/^(?:\d+(?:\.\d+)?|\.\d+)x?$/.test(normalized)) {
    return undefined;
  }
  const parsed = Number(normalized.endsWith("x") ? normalized.slice(0, -1) : normalized);
  return isValidSpeed(parsed) ? parsed : undefined;
}

function scaleInterval(baseMs: number, speed: number): number {
  return Math.max(1, Math.round(baseMs / speed));
}

function loadConfig(configPath: string): { style: WorkingStyle | undefined; textWipe: boolean; speed: number } {
  try {
    const config = JSON.parse(readFileSync(configPath, "utf8"));
    return {
      style: config?.style === "default" ? undefined : (STYLES.find(({ id }) => id === config?.style) ?? STYLES[0]),
      textWipe: config?.textWipe === true,
      speed: isValidSpeed(config?.speed) ? config.speed : DEFAULT_SPEED,
    };
  } catch {
    // Missing or unreadable config falls back to the defaults without overwriting user files.
  }
  return { style: STYLES[0], textWipe: false, speed: DEFAULT_SPEED };
}

function saveConfig(configPath: string, style: string, textWipe: boolean, speed: number): void {
  mkdirSync(dirname(configPath), { recursive: true });
  const temporaryPath = `${configPath}.${process.pid}.tmp`;
  writeFileSync(temporaryPath, `${JSON.stringify({ style, textWipe, speed }, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporaryPath, configPath);
}

export default function (pi: ExtensionAPI) {
  const configPath = join(getAgentDir(), "extensions", "working-styles", "config.json");
  let { style, textWipe, speed } = loadConfig(configPath);
  let running = false;
  let textTimer: ReturnType<typeof setInterval> | undefined;
  let textTick = 0;

  const stopTextWipe = (ctx: ExtensionContext) => {
    if (textTimer === undefined) {
      return;
    }
    clearInterval(textTimer);
    textTimer = undefined;
    textTick = 0;
    ctx.ui.setWorkingMessage();
  };

  const startTextWipe = (ctx: ExtensionContext, restart = false) => {
    if (ctx.mode !== "tui" || !running || !textWipe) {
      return;
    }
    if (textTimer !== undefined) {
      if (!restart) {
        return;
      }
      clearInterval(textTimer);
      textTimer = undefined;
    }
    const update = () => {
      ctx.ui.setWorkingMessage(textWipeFrame(textTick, ctx.ui.theme, ctx.thinkingLevel));
      textTick = (textTick + 1) % TEXT_WIPE_PERIOD;
    };
    if (!restart) {
      update();
    }
    textTimer = setInterval(update, scaleInterval(TEXT_WIPE_STEP_MS, speed));
  };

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
            intervalMs: scaleInterval(current.intervalMs, speed),
          }
        : speed === DEFAULT_SPEED
          ? undefined
          : { intervalMs: scaleInterval(DEFAULT_SPINNER_INTERVAL_MS, speed) },
    );
  };

  pi.on("session_start", (_event, ctx) => apply(ctx));
  pi.on("agent_start", (_event, ctx) => {
    running = true;
    startTextWipe(ctx);
  });
  pi.on("agent_end", (_event, ctx) => {
    running = false;
    stopTextWipe(ctx);
  });
  pi.on("session_shutdown", (_event, ctx) => {
    running = false;
    stopTextWipe(ctx);
  });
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
        saveConfig(configPath, style?.id ?? "default", textWipe, speed);
        ctx.ui.notify(`Working style: ${label}`, "info");
      } catch (error) {
        ctx.ui.notify(`Working style: ${label} (could not save: ${String(error)})`, "warning");
      }
    },
  });

  const textChoices = ["on", "off"].map((value) => ({ value, label: value }));
  pi.registerCommand("working-text-wipe", {
    description: "Turn the theme-colored wipe across Working text on or off",
    getArgumentCompletions: (prefix) => {
      const matches = textChoices.filter(({ value }) => value.startsWith(prefix.toLowerCase()));
      return matches.length > 0 ? matches : null;
    },
    handler: async (args, ctx) => {
      if (ctx.mode !== "tui") {
        ctx.ui.notify("Working animations require Pi's interactive terminal mode.", "warning");
        return;
      }

      const choice =
        args.trim().toLowerCase() ||
        (await ctx.ui.select(`Working text wipe (current: ${textWipe ? "on" : "off"})`, ["on", "off"]));
      if (choice === undefined) {
        return;
      }
      if (choice !== "on" && choice !== "off") {
        ctx.ui.notify("Usage: /working-text-wipe on | off", "error");
        return;
      }

      textWipe = choice === "on";
      if (textWipe) {
        startTextWipe(ctx);
      } else {
        stopTextWipe(ctx);
      }
      try {
        saveConfig(configPath, style?.id ?? "default", textWipe, speed);
        ctx.ui.notify(`Working text wipe: ${choice}`, "info");
      } catch (error) {
        ctx.ui.notify(`Working text wipe: ${choice} (could not save: ${String(error)})`, "warning");
      }
    },
  });

  pi.registerCommand("working-speed", {
    description: "Set the animation speed multiplier for the working spinner and text (0.25x to 4x)",
    getArgumentCompletions: (prefix) => {
      const normalized = prefix.trim().toLowerCase();
      const matches = SPEED_CHOICES.filter(({ value }) => value.startsWith(normalized));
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
          `Working animation speed (current: ${formatSpeed(speed)})`,
          SPEED_CHOICES.map(({ value }) => value),
        ));
      if (choice === undefined) {
        return;
      }

      const nextSpeed = parseSpeedInput(choice);
      if (nextSpeed === undefined) {
        ctx.ui.notify("Usage: /working-speed <0.25x..4x> (e.g. 0.5x, 1x, 2x)", "error");
        return;
      }

      speed = nextSpeed;
      apply(ctx);
      if (textTimer !== undefined) {
        startTextWipe(ctx, true);
      }

      const formatted = formatSpeed(speed);
      try {
        saveConfig(configPath, style?.id ?? "default", textWipe, speed);
        ctx.ui.notify(`Working animation speed: ${formatted}`, "info");
      } catch (error) {
        ctx.ui.notify(`Working animation speed: ${formatted} (could not save: ${String(error)})`, "warning");
      }
    },
  });
}
