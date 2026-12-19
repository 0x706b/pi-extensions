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

| Command                        | Animation                                                            |
| ------------------------------ | -------------------------------------------------------------------- |
| `/working-style waves`         | Seven-column sine wave. This is the initial style.                   |
| `/working-style dna-helix`     | Seven-column rotating DNA helix.                                     |
| `/working-style snake`         | Twenty-four-column snake with moving scales.                         |
| `/working-style cylon-scanner` | Twelve-column scanner with a bouncing `==` eye.                      |
| `/working-style matrix`        | Twelve-column half-width Katakana cascade shaded from the thinking level color. |
| `/working-style matrix-rain`   | Ten-column Braille vertical rain shaded from the thinking level color.          |
| `/working-style default`       | Restore Pi's built-in spinner.                                       |

The command supports argument completion. Changes apply immediately, including while Pi is working. The choice is saved globally to `~/.pi/agent/extensions/working-styles/config.json` (respecting `PI_CODING_AGENT_DIR`) and persists across `/reload` and new sessions.

Pi runs and stops the animation through its built-in working indicator. Slate's animations tick every 120 ms, and the Matrix animations tick every 100 ms. The extension keeps Pi's working message and uses each animation's original width.

Animations require Pi's interactive terminal mode. They do not run in RPC, print, or JSON mode. Other extensions that replace or hide the working indicator can override this extension.

## Development

```sh
pnpm --filter working-styles test
pnpm typecheck
```

## Source and license

`waves`, `dna-helix`, `snake`, `cylon-scanner` come from pi-slate at commit [`2f9187546359d68d59b82b357005296e577d273a`](https://github.com/GaganSD/coding-agent-toolkit/tree/2f9187546359d68d59b82b357005296e577d273a/pi-slate). The wave module omits Slate's global animation state because Pi manages playback here. The `matrix` and `matrix-rain` animations are original additions.

The ported code is copyright © 2026 Gagan Devagiri and distributed under the [MIT license](LICENSE).
