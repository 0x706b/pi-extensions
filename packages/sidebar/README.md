# Sidebar

A standalone port of [pi-slate’s sidebar](https://github.com/GaganSD/coding-agent-toolkit/tree/main/pi-slate).
It keeps Pi’s current editor, footer, theme, and tool renderers.

The sidebar shows session identity, model, thinking level, context use, token speed, cache use, turn duration, and cost.
Its resource lists show MCP servers, skills, and prompt templates.
MCP enabled states describe configuration, not connection health. Use `/mcp` for live status.

## Install

From this checkout, run:

```sh
pi install /home/peter/dev/pi-extensions/packages/sidebar
```

Run `/reload` in Pi. In `/settings`, select fullscreen mode.
If you change to fullscreen after loading the extension, run `/sidebar on`.
The sidebar appears when the terminal has at least 100 columns and 30 rows.
Smaller terminals keep the main pane at full width.

To try the extension without installing it, run:

```sh
pi -e ./packages/sidebar/index.ts
```

Do not load this package alongside pi-slate’s sidebar. Both packages use the same layout area.
The port is tested against Pi 1.10.0. It needs Pi’s fullscreen layout support.

## Controls

Run `/sidebar` to show or hide the sidebar.
Click a resource heading to expand its list. Use the mouse wheel over a list to scroll it.
Click a resource to open its details. Drag the left border to resize the sidebar.
Click the short session ID to copy the full ID.

All resource details are also available through keyboard commands:

| Command                                              | Action                                                                                        |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `/sidebar on` or `/sidebar off`                      | Show or hide the sidebar.                                                                     |
| `/sidebar width default`                             | Use 20% of terminal width, up to 40 columns.                                                  |
| `/sidebar width narrow`                              | Use the minimum width of 28 columns.                                                          |
| `/sidebar width medium` or `/sidebar width wide`     | Use 30% or 40% of terminal width.                                                             |
| `/sidebar width 35%`                                 | Set a width from 0% to 80%, subject to minimum pane widths. A value of 0 selects the minimum. |
| `/sidebar style default` or `/sidebar style compact` | Stack the speed and cache sections or place them side by side.                                |
| `/sidebar tokens on` or `/sidebar tokens off`        | Show or hide extra token details when the default layout has room.                            |
| `/sidebar fold mcp`                                  | Expand or collapse the MCP list. Also accepts `skills` or `prompts`.                          |
| `/sidebar usage`                                     | Open the session and usage details.                                                           |
| `/sidebar mcp`                                       | Select an MCP server and read its configuration details.                                      |
| `/sidebar skills`                                    | Select a skill and read its path and observed load state.                                     |
| `/sidebar prompts`                                   | Select a prompt template and read its description.                                            |

Width, visibility, style, token details, and expanded sections are saved as custom entries in the current Pi session.
They survive `/reload` and session resume. New sessions use the defaults.
These entries do not add model-facing messages.

Usage totals follow the active conversation branch, including recorded usage for summaries and nested tools.
Missing provider data appears as unknown, not zero.
Speed uses recorded output tokens and provider-stream duration, not total turn duration.
A skill is marked loaded only after an observed successful read or explicit skill invocation.

## Subagent conversations

Use pi-subagents’ own conversation UI. This extension does not replace it.
Current upstream pi-subagents removed the older Slate conversation-host integration and opens conversations in its own overlay.

This port excludes Slate’s custom editor, image previews, transcript styling, theme selection, and working animations.
It adds no model tools or runtime dependencies.
If another extension replaces the fullscreen layout, this sidebar yields rather than restoring an old layout over it.
Run `/sidebar on` to mount it again explicitly.

## Development and source

From the repository root, run:

```sh
pnpm --filter sidebar test
pnpm typecheck
```

The rendering, data, layout, and regression tests come from pi-slate at commit
`2f9187546359d68d59b82b357005296e577d273a` in `GaganSD/coding-agent-toolkit`.
The standalone entry point uses a zero-row widget to access Pi’s TUI without replacing the editor or footer.
The split adapter reads Pi’s internal `layoutRoot` and optionally uses `requestViewRender`.
Changes to those host internals can require a compatibility update.

Upstream code is MIT licensed, copyright 2026 Gagan Devagiri.
The upstream notice is retained in [LICENSE](LICENSE).
