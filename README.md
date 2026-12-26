# Pi extensions

A pnpm monorepo for Pi extensions. Each directory under `packages/` is a separate local Pi package.

| Package                                                 | Purpose                                                                  |
| ------------------------------------------------------- | ------------------------------------------------------------------------ |
| `compact-tools`                                         | Compact tool output, with optional overrides for external renderers.     |
| `herdr-subagents`                                       | Read-only child terminals for background subagent runs in desktop Herdr. |
| `kanagawa`                                              | Kanagawa Wave, Dragon, and Lotus themes.                                 |
| `mellifluous`                                           | Mellifluous dark theme.                                                  |
| `openai-limit`                                          | Passive OpenAI 5-hour and weekly usage limit widget above the editor.    |
| [`session-browser`](packages/session-browser/README.md) | Split-pane overlay to browse, preview, and switch between sessions.      |
| `side-by-side-diff`                                     | Before-and-after views for expanded edit results.                        |
| [`sidebar`](packages/sidebar/README.md)                 | Slate’s session dashboard and resources, without replacing the editor.   |
| `vim-keys`                                              | Modal vim-style keybindings (Normal / Insert) for the Pi editor.         |
| `working-wipe`                                          | Bold Working text with a repeating left-to-right highlight.              |
| [`working-styles`](packages/working-styles/README.md)   | Working animations, with a `/working-style` picker.                      |

## Development

Use Node.js 22.19.0 or newer and pnpm 11.2.2. The root `package.json` pins the pnpm version.

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm --filter compact-tools test
```

## Installation

To install all extensions, use the root Pi manifest:

```sh
pi install /absolute/path/to/pi-extensions
```

To install one extension, use its package directory instead:

```sh
pi install /absolute/path/to/pi-extensions/packages/compact-tools
```

To install only the Kanagawa themes, use `packages/kanagawa` instead. Select
`kanagawa-wave`, `kanagawa-dragon`, or `kanagawa-lotus` in `/settings`. The
colors are adapted from [Kanagawa](https://github.com/rebelot/kanagawa.nvim).

To install only the Mellifluous theme, use `packages/mellifluous` and select
`mellifluous` in `/settings`. Its muted palette is adapted from
[Mellifluous](https://github.com/ramojus/mellifluous.nvim).
