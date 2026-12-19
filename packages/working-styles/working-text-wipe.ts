import { thinkingShades, type MatrixTheme, type ThinkingLevel } from "./working-matrix.ts";

const MESSAGE = "Working";
export const TEXT_WIPE_PERIOD = MESSAGE.length + 4;
export const TEXT_WIPE_STEP_MS = 100;

export function textWipeFrame(tick: number, theme: MatrixTheme, thinkingLevel?: ThinkingLevel): string {
  const step = (Number.isFinite(tick) ? Math.max(0, Math.floor(tick)) : 0) % TEXT_WIPE_PERIOD;
  const position = step - 1;
  const shades = thinkingShades(theme, thinkingLevel);

  return [...MESSAGE]
    .map((letter, index) => {
      const distance = Math.abs(index - position);
      let fg = shades.dim;
      if (distance === 0) {
        fg = shades.head;
      } else if (distance === 1) {
        fg = shades.bright;
      }
      return theme.style(letter, { fg });
    })
    .join("");
}
