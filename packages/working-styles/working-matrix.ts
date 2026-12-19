/**
 * Matrix digital rain for the composer working-status slot: twelve single-width
 * columns of half-width Katakana and digits cascading through a one-row window.
 * Each column runs on its own phase and speed (divisors of MATRIX_PERIOD) so
 * bright heads flash through and fade down through three shades derived from
 * Pi's current thinking level color, while glyphs subtly shimmer.
 * Pure and deterministic: the tick, theme, and thinking level alone pick the frame.
 */

import type { ExtensionContext, Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import { mixColors, rgbColor } from "@earendil-works/pi-tui";

const GLYPHS = "ｦｧｨｩｪｫｬｭｮｯｰｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓﾔﾕﾖﾗﾘﾙﾚﾛﾜﾝ0123456789";

interface StreamSpec {
  readonly cycle: number;
  readonly offset: number;
  readonly tail: number;
}

// Every cycle divides MATRIX_PERIOD (60), so columns drift naturally yet loop seamlessly.
const STREAMS: readonly StreamSpec[] = [
  { cycle: 12, offset: 0, tail: 6 },
  { cycle: 15, offset: 9, tail: 7 },
  { cycle: 20, offset: 4, tail: 7 },
  { cycle: 12, offset: 7, tail: 5 },
  { cycle: 15, offset: 2, tail: 6 },
  { cycle: 20, offset: 14, tail: 7 },
  { cycle: 12, offset: 4, tail: 6 },
  { cycle: 15, offset: 12, tail: 6 },
  { cycle: 20, offset: 8, tail: 7 },
  { cycle: 12, offset: 10, tail: 5 },
  { cycle: 15, offset: 5, tail: 6 },
  { cycle: 20, offset: 17, tail: 7 },
];

export type ThinkingLevel = NonNullable<ExtensionContext["thinkingLevel"]>;
export type MatrixTheme = Pick<Theme, "appearance" | "colors" | "style">;

const THINKING_TOKENS: Record<ThinkingLevel, ThemeColor> = {
  off: "thinkingOff",
  minimal: "thinkingMinimal",
  low: "thinkingLow",
  medium: "thinkingMedium",
  high: "thinkingHigh",
  xhigh: "thinkingXhigh",
  max: "thinkingMax",
};

export function thinkingShades(theme: MatrixTheme, level: ThinkingLevel = "off") {
  const base = theme.colors[THINKING_TOKENS[level] ?? "thinkingOff"];
  const fade = theme.appearance === "light" ? rgbColor(255, 255, 255) : rgbColor(0, 0, 0);
  return {
    head: mixColors(base, theme.colors.text, 0.55),
    bright: base,
    mid: mixColors(base, fade, 0.35),
    dim: mixColors(base, fade, 0.65),
  };
}

/** Natural width in terminal columns. */
export const MATRIX_COLUMNS = STREAMS.length;

/** Ticks after which the animation repeats exactly: lcm(12, 15, 20). */
export const MATRIX_PERIOD = 60;

/** Frame interval in milliseconds. */
export const MATRIX_STEP_MS = 100;

/**
 * One fixed-width Matrix frame (12 visible columns shaded from the thinking level color).
 * When `theme` is omitted, returns plain uncolored characters.
 * Never throws; degenerate ticks render frame zero.
 */
export function matrixFrame(tick: number, theme?: MatrixTheme, thinkingLevel?: ThinkingLevel): string {
  const safe = Number.isFinite(tick) ? Math.max(0, Math.floor(tick)) : 0;
  const step = safe % MATRIX_PERIOD;
  const shimmer = Math.floor(step / 2);
  const shades = theme ? thinkingShades(theme, thinkingLevel) : undefined;

  let frame = "";
  for (let col = 0; col < STREAMS.length; col++) {
    const { cycle, offset, tail } = STREAMS[col];
    const phase = (step + offset) % cycle;
    if (phase > tail) {
      frame += " ";
      continue;
    }

    const glyph = GLYPHS[(col * 17 + shimmer * 7 + phase * 11) % GLYPHS.length];
    if (!theme || !shades) {
      frame += glyph;
      continue;
    }

    frame +=
      phase === 0
        ? theme.style(glyph, { fg: shades.head, bold: true })
        : theme.style(glyph, { fg: phase <= 2 ? shades.bright : phase <= 4 ? shades.mid : shades.dim });
  }

  return frame;
}
