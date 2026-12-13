# Pi subagents in desktop Herdr

Automatically gives each `pi-subagents` background run a **herdr-core child terminal**. Select it under the parent agent in desktop Herdr to see an expanded, read-only transcript with Pi-style agent headings, tool calls, and Markdown. New output appends to terminal scrollback instead of replacing earlier lines. The terminal does not steal focus, force a split, or modify the GUI's layout document.

**This is for `herdr-app` + `herdr-core`, not the old `herdr` TUI.** It never calls `pane.*` or writes to `HERDR_SOCKET_PATH`. The existing Herdr-managed `herdr-agent-state.ts` is left untouched.

## Use

This package lives at `packages/herdr-subagents` in the pnpm workspace. The existing `~/.pi/agent/extensions/herdr-subagents/` link keeps it auto-discovered by Pi. See the [workspace README](../../README.md) for installation from another checkout. Run `/reload` in a Pi TUI hosted by herdr-core, then launch an ordinary `pi-subagents` background run.

Requirements:

- Desktop Herdr backed by herdr-core (tested with core **0.1.15**).
- A current `pi-subagents` package. The readout follows the status and output artifacts used by **0.90.0**.
- `HC_TERMINAL_SOCKET` and `HC_TERMINAL_ID`, normally injected by core.
- Node.js available at Pi's `process.execPath`.

No separate dependency install or configuration changes are needed for this extension. The readout uses Pi's existing terminal renderer and the parent session's palette when available; otherwise it displays plain text. `PI_HERDR_SUBAGENTS_RUNNER` is no longer needed.

Commands:

```text
/herdr-subagents           Show enabled state and session opening count
/herdr-subagents off       Disable new inspectors for this session
/herdr-subagents on        Enable and open remembered active runs
/herdr-subagents refresh   Retry remembered active runs whose launch failed
```

## Behavior and boundaries

- One child terminal **per background run**, not per workflow step. Parallel, chain, and workflow runs show labeled output for their children in the same terminal.
- The readout streams tool activity and completed assistant messages as `pi-subagents` writes them. It does not stream individual model tokens. A terminal opened before the status file exists waits for it automatically.
- Foreground in-process subagents do not open their own terminals. Use background execution to make a run visible here.
- The inspector reads existing run artifacts. It does not replace the runner, change models or tools, spawn agent work, or consume model tokens.
- Inspectors are **read-only**. Send guidance or stop work through the parent Pi session. Closing an inspector kills only that display process, never the detached run.
- Inspectors report OSC 7501 with `app=pi-subagents`: queued/running → working, complete/stopped → done, failed/rejected/partial → error, paused/unknown → idle. Missing files do not imply completion. A child's supervisor request is not reported as a request for human attention.
- Completed dashboards stay available until closed or a new Pi session is started with `/new`. Starting a new session closes and removes all bridge-owned inspector terminals under that parent terminal, including orphaned displays from earlier sessions and finished displays. Other parent terminals and actual subagent execution are never touched. Startup and `/reload` also remove older-session displays under the same parent while preserving current-session inspectors. Core's normal parent-terminal lifetime rules still apply.
- The extension restores active launches from current-branch `subagent` tool results and its own saved records after reload/resume. Core labels and stable names prevent duplicate terminals, including after an uncertain launch reply. An inspector successfully opened and then manually closed is not reopened by refresh or reload.
- Turning the extension off does not close existing dashboards or stop work. `/reload` preserves current-session inspector terminals while reconciling stale ones; `/new` clears all bridge displays in this parent after any in-flight display launch finishes. Other shutdown reasons preserve the existing behavior. The extension only runs in the owning Pi TUI, never print/RPC child runtimes.
- Only lifecycle records matching the current parent session and exact run identity are eligible. Task/goal prompts are not copied into core terminal names, labels, or status messages. The dashboard itself displays normal pi-subagents output and should be treated as sensitive.
- The core API is preview; if it changes, the bridge warns rather than falling back to the unrelated TUI protocol.

## Tests

```sh
# From the workspace root:
pnpm --filter herdr-subagents test
```

The real-core smoke test is opt-in. It starts a separate core with scratch XDG directories and `HC_SESSION=smoke`, cleans it up, and never touches the default core or real subagents:

```sh
HC_TEST_BIN="$HOME/.local/bin/herdr-core" \
PI_HERDR_TEST_PI="$(command -v pi)" \
pnpm --filter herdr-subagents test
```

## Files

- `index.ts`: Pi entry point.
- `extension.mjs`: event subscriptions, ownership checks, session persistence, commands.
- `core.mjs`: bounded JSON-RPC socket client and idempotent terminal creation.
- `inspector.mjs`: read-only transcript follower and OSC 7501 state reporting.
- `readout.mjs`: expanded terminal formatting with Pi's Markdown renderer.
- `transcript.mjs`: incremental reads of growing run logs.
- `test/`: unit, transcript, and isolated core integration tests.
