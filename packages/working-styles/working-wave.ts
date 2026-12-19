// Adapted from pi-slate. See LICENSE and README.md for attribution.

const BLOCKS = "▁▂▃▄▅▆▇█";
const COLUMNS = 7;

export const WAVE_PERIOD = 8;
export const WAVE_STEP_MS = 120;

export function waveFrame(tick: number): string {
  const safe = Number.isFinite(tick) ? Math.max(0, Math.floor(tick)) : 0;
  const step = safe % WAVE_PERIOD;
  let frame = "";

  for (let x = 0; x < COLUMNS; x++) {
    frame += BLOCKS[Math.round(3.5 + 3.5 * Math.sin(((x - step) * Math.PI) / 4))];
  }

  return frame;
}
