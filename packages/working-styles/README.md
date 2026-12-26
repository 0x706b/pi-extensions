# Working styles

Four working animations from [pi-slate](https://github.com/GaganSD/coding-agent-toolkit/tree/main/pi-slate), plus two Matrix-inspired cascading Unicode animations, without Slate's editor or layout changes.

## Install

```sh
pi install /absolute/path/to/pi-extensions/packages/working-styles
```

Run `/reload` in Pi after installation. To try the extension without installing it:

```sh
pi -e ./packages/working-styles/index.ts
```

## Use

Run `/working-style` to open the picker. You can also select an animation directly:

| Command                        | Animation                                                                       |
| ------------------------------ | ------------------------------------------------------------------------------- |
| `/working-style waves`         | Seven-column sine wave. This is the initial style.                              |
| `/working-style dna-helix`     | Seven-column rotating DNA helix.                                                |
| `/working-style snake`         | Twenty-four-column snake with moving scales.                                    |
| `/working-style cylon-scanner` | Twelve-column scanner with a bouncing `==` eye.                                 |
| `/working-style matrix`        | Twelve-column half-width Katakana cascade shaded from the thinking level color. |
| `/working-style matrix-rain`   | Ten-column Braille vertical rain shaded from the thinking level color.          |
| `/working-style default`       | Restore Pi's built-in spinner.                                                  |

The command supports argument completion. Changes apply immediately, including while Pi is working. The choice is saved globally to `~/.pi/agent/extensions/working-styles/config.json` (respecting `PI_CODING_AGENT_DIR`) and persists across `/reload` and new sessions.

Run `/working-text-wipe` to open a separate on/off picker, or use `/working-text-wipe on` and `/working-text-wipe off` directly. The text wipe is off by default. When enabled, a bright highlight moves left to right across “Working” every 100 ms, with a short subdued gap between sweeps. Its colors follow the current theme and thinking level.

The text wipe works with every working style, including Pi's built-in spinner. It leaves the selected spinner and its timing unchanged.

Run `/working-speed` to open a speed picker (`0.25x`, `0.5x`, `0.75x`, `1x`, `1.25x`, `1.5x`, `2x`, `3x`, `4x`), or pass a multiplier directly (for example `/working-speed 2x` or `/working-speed 0.5`). Any value from `0.25x` to `4x` is accepted, and `1x` is the default. Speed scales both the spinner interval (including Pi's built-in 80 ms spinner) and the working text wipe interval immediately, including while Pi is working.

All three commands support argument completion, apply immediately, and save their choices independently in the same global configuration file. Disabling the text wipe restores Pi's normal working message. Its timer stops when the agent run ends or the session closes or reloads.

Pi runs and stops the animation through its built-in working indicator. At `1x`, Slate's animations tick every 120 ms, the Matrix animations and text wipe tick every 100 ms, and Pi's built-in spinner ticks every 80 ms. The extension keeps Pi's working message and uses each animation's original width.

Animations require Pi's interactive terminal mode. They do not run in RPC, print, or JSON mode. Other extensions that replace or hide the working indicator can override this extension. The text wipe controls the working message while enabled, so it can conflict with other extensions that set that message. Layouts that display only the spinner do not show the text effect. Retry and compaction messages do not change.

## Development

```sh
pnpm --filter working-styles test
pnpm typecheck
```

## Source and license

`waves`, `dna-helix`, `snake`, `cylon-scanner` come from pi-slate at commit [`2f9187546359d68d59b82b357005296e577d273a`](https://github.com/GaganSD/coding-agent-toolkit/tree/2f9187546359d68d59b82b357005296e577d273a/pi-slate). The wave module omits Slate's global animation state because Pi manages playback here. The `matrix` and `matrix-rain` animations are original additions.

The ported code is copyright © 2026 Gagan Devagiri and distributed under the [MIT license](LICENSE).
