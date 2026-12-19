/**
 * Matrix digital rain for the composer working-status slot: twelve single-width
 * columns of half-width Katakana and digits cascading through a one-row window.
 * Each column runs on its own phase and speed (divisors of MATRIX_PERIOD) so
 * bright mint-white heads flash through and fade down through three shades of
 * Matrix green into darkness, while glyphs subtly shimmer.
 * Pure and deterministic: the tick and terminal color mode alone pick the frame.
 */

import type { Theme } from "@earendil-works/pi-coding-agent";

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

const RESET = "\x1b[0m";

type ColorMode = ReturnType<Theme["getColorMode"]>;

const PALETTES: Record<
  ColorMode,
  { readonly head: string; readonly bright: string; readonly mid: string; readonly dim: string }
> = {
  truecolor: {
    head: "\x1b[1;38;2;216;255;216m",
    bright: "\x1b[38;2;0;255;65m",
    mid: "\x1b[38;2;0;184;46m",
    dim: "\x1b[38;2;0;107;27m",
  },
  "256color": {
    head: "\x1b[1;38;5;194m",
    bright: "\x1b[38;5;46m",
    mid: "\x1b[38;5;34m",
    dim: "\x1b[38;5;22m",
  },
};

/** Natural width in terminal columns. */
export const MATRIX_COLUMNS = STREAMS.length;

/** Ticks after which the animation repeats exactly: lcm(12, 15, 20). */
export const MATRIX_PERIOD = 60;

/** Frame interval in milliseconds. */
export const MATRIX_STEP_MS = 100;

/**
 * One fixed-width Matrix frame (12 visible columns with ANSI Matrix-green shading).
 * Never throws; degenerate ticks render frame zero.
 */
export function matrixFrame(tick: number, theme?: Pick<Theme, "getColorMode">): string {
  const safe = Number.isFinite(tick) ? Math.max(0, Math.floor(tick)) : 0;
  const step = safe % MATRIX_PERIOD;
  const shimmer = Math.floor(step / 2);
  const mode = theme?.getColorMode() ?? "truecolor";
  const palette = PALETTES[mode] ?? PALETTES.truecolor;

  let frame = "";
  for (let col = 0; col < STREAMS.length; col++) {
    const { cycle, offset, tail } = STREAMS[col];
    const phase = (step + offset) % cycle;
    if (phase > tail) {
      frame += " ";
      continue;
    }

    const glyph = GLYPHS[(col * 17 + shimmer * 7 + phase * 11) % GLYPHS.length];
    const color = phase === 0 ? palette.head : phase <= 2 ? palette.bright : phase <= 4 ? palette.mid : palette.dim;
    frame += `${color}${glyph}${RESET}`;
  }

  return frame;
}
