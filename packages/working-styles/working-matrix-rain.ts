/**
 * Braille Matrix rain for the composer working-status slot: ten Braille cells
 * encoding twenty independent vertical sub-columns (2×4 dots per cell).
 * Droplets physically descend row by row through each 4-dot-tall cell and are
 * shaded from Pi's current thinking level color (bright active heads, faded
 * mid-tails, dim trailing tails).
 * Pure and deterministic: the tick, theme, and thinking level alone pick the frame.
 */

import { thinkingShades, type MatrixTheme, type ThinkingLevel } from "./working-matrix.ts";

const LEFT_BITS = [0x01, 0x02, 0x04, 0x40] as const;
const RIGHT_BITS = [0x08, 0x10, 0x20, 0x80] as const;
const ROWS = 4;

interface DropSpec {
  readonly cycle: number;
  readonly offset: number;
  readonly tail: number;
}

// 20 sub-columns (2 per Braille cell). Every cycle divides MATRIX_RAIN_PERIOD (60).
const DROPS: readonly DropSpec[] = [
  { cycle: 10, offset: 0, tail: 2 },
  { cycle: 15, offset: 7, tail: 3 },
  { cycle: 12, offset: 4, tail: 2 },
  { cycle: 20, offset: 13, tail: 3 },
  { cycle: 15, offset: 2, tail: 2 },
  { cycle: 10, offset: 6, tail: 2 },
  { cycle: 20, offset: 9, tail: 3 },
  { cycle: 12, offset: 1, tail: 2 },
  { cycle: 15, offset: 11, tail: 3 },
  { cycle: 10, offset: 3, tail: 2 },
  { cycle: 12, offset: 8, tail: 2 },
  { cycle: 20, offset: 16, tail: 3 },
  { cycle: 15, offset: 5, tail: 2 },
  { cycle: 10, offset: 9, tail: 2 },
  { cycle: 12, offset: 6, tail: 3 },
  { cycle: 20, offset: 2, tail: 2 },
  { cycle: 15, offset: 14, tail: 3 },
  { cycle: 10, offset: 4, tail: 2 },
  { cycle: 12, offset: 10, tail: 2 },
  { cycle: 20, offset: 18, tail: 3 },
];

/** Natural width in terminal columns (2 sub-columns per Braille character). */
export const MATRIX_RAIN_COLUMNS = DROPS.length / 2;

/** Ticks after which the animation repeats exactly: lcm(10, 12, 15, 20). */
export const MATRIX_RAIN_PERIOD = 60;

/** Frame interval in milliseconds. */
export const MATRIX_RAIN_STEP_MS = 100;

/**
 * One fixed-width Braille Matrix rain frame (10 visible columns).
 * When `theme` is provided, cells are shaded from the current thinking level color;
 * when omitted, returns plain uncolored Braille characters.
 * Never throws; degenerate ticks render frame zero.
 */
export function matrixRainFrame(tick: number, theme?: MatrixTheme, thinkingLevel?: ThinkingLevel): string {
  const safe = Number.isFinite(tick) ? Math.max(0, Math.floor(tick)) : 0;
  const step = safe % MATRIX_RAIN_PERIOD;
  const shades = theme ? thinkingShades(theme, thinkingLevel) : undefined;

  let frame = "";
  for (let col = 0; col < MATRIX_RAIN_COLUMNS; col++) {
    let mask = 0;
    let freshestHead = Infinity;

    for (let side = 0; side < 2; side++) {
      const { cycle, offset, tail } = DROPS[col * 2 + side];
      const headRow = (step + offset) % cycle;
      const bits = side === 0 ? LEFT_BITS : RIGHT_BITS;
      let lit = false;

      for (let row = 0; row < ROWS; row++) {
        if (row <= headRow && row >= headRow - tail) {
          mask |= bits[row];
          lit = true;
        }
      }

      if (lit && headRow < freshestHead) {
        freshestHead = headRow;
      }
    }

    if (mask === 0) {
      frame += " ";
      continue;
    }

    const glyph = String.fromCharCode(0x2800 | mask);
    if (!theme || !shades) {
      frame += glyph;
      continue;
    }

    const fg = freshestHead < ROWS ? shades.bright : freshestHead === ROWS ? shades.mid : shades.dim;
    frame += theme.style(glyph, { fg });
  }

  return frame;
}
