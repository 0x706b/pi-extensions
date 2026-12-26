# OpenAI limit extension specification

Status: draft, ready for implementation.
Package: `packages/openai-limit`.
Source design: [openai-limit.md](../designs/openai-limit.md).
Target runtime: Pi (`@earendil-works/pi-coding-agent` `1.11.0`, `@earendil-works/pi-tui` `1.11.0`, Node.js `>=22.19.0`).

## Phase 1: Requirements

### User stories

US-1 (quota visibility): As a Pi user with a ChatGPT subscription (`openai-codex`, or `openai` through Sign in with ChatGPT), I want to see my remaining 5-hour and weekly usage limits and reset times above the editor so that I can pace my work before I reach a quota cap.

US-2 (clean workspace for other providers): As a Pi user who switches between providers and API keys, I want the limit widget to appear only when I use an eligible ChatGPT-backed OpenAI model and to stay hidden when no limit data exists so that unrelated sessions stay uncluttered.

US-3 (zero-request safety): As a Pi user who cares about credentials and network traffic, I want the extension to read quota data passively from existing responses without HTTP requests or token reads so that it cannot leak credentials, add latency, or stop active streams.

US-4 (cross-session continuity): As a Pi user who restarts Pi or opens new sessions, I want the last known quota snapshot to persist globally and mark expired windows as reset so that I keep visibility across restarts and do not mistake stale data for current quota.

### Acceptance criteria (EARS)

#### Eligibility and display (R1)

- R1.1: IF `ctx.mode === "tui"` AND (`ctx.model.provider === "openai-codex"` OR (`ctx.model.provider === "openai"` AND `ctx.modelRegistry.isUsingOAuth(ctx.model) === true`)), THEN the system SHALL treat the active model as eligible.
- R1.2: IF the active model is eligible AND a valid snapshot exists in memory, THEN the system SHALL render a single-line widget with `ctx.ui.setWidget("openai-limit", factory, { placement: "aboveEditor" })`.
- R1.3: IF the active model is not eligible (including `openai` with an API key, `ctx.model === undefined`, and all other providers), THEN the system SHALL clear the widget with `setWidget("openai-limit", undefined)`.
- R1.4: IF `ctx.mode !== "tui"` (`rpc`, `json`, or `print`), THEN the system SHALL NOT mount the widget or start any timer.
- R1.5: IF no valid snapshot exists in memory or on disk, THEN the system SHALL keep the widget hidden and SHALL NOT render a placeholder row.

#### Passive data capture (R2)

- R2.1: WHEN `provider_stream_event` fires with `event.provider === "openai-codex"` OR `event.provider === "openai"`, AND the active model is eligible, AND `event.data` is an object with `type === "codex.rate_limits"`, THEN the system SHALL parse `plan_type`, `rate_limits.primary`, and `rate_limits.secondary`, update the in-memory snapshot, save it to disk, and refresh the widget.
- R2.2: WHEN `after_provider_response` fires AND the active model is eligible AND `event.headers` contains valid `x-codex-*` rate-limit headers (matched without regard to letter case), THEN the system SHALL parse those headers, update the in-memory snapshot, save it to disk, and refresh the widget.
- R2.3: WHEN a `provider_stream_event` or `after_provider_response` event arrives for an ineligible model OR contains no valid rate-limit window, THEN the system SHALL ignore the event and keep the previous snapshot unchanged.
- R2.4: The system SHALL make zero `fetch` or HTTP requests, SHALL NOT read `auth.json`, and SHALL NOT call `ctx.modelRegistry.getProviderAuth`.

#### Window parsing and formatting (R3)

- R3.1: WHEN the system parses a rate-limit window, THEN the system SHALL require `used_percent` (or its header equivalent) to be a finite number in `[0, 100]` and SHALL reject invalid or out-of-range values.
- R3.2: WHEN the system assigns a window label, THEN the system SHALL use the window duration. A duration of 360 minutes or less gets the label `"5h"`. A duration of 1440 minutes or more gets the label `"wk"` when it is near 7 days (`6 * 1440` to `8 * 1440` minutes), or `"<N>d"` where `N` is `Math.round(windowMinutes / 1440)`. When `windowMinutes` is missing, `primary` gets `"5h"` and `secondary` gets `"wk"`.
- R3.3: WHEN both windows are present, THEN the system SHALL place the shorter window first (for example, `5h` before `wk`).
- R3.4: WHEN the system computes `resetsAt` from HTTP headers, THEN the system SHALL prefer `reset-at` (Unix seconds converted to milliseconds). When `reset-at` is missing or invalid and `reset-after-seconds` is a non-negative finite number, the system SHALL fall back to `now + resetAfterSeconds * 1000`.
- R3.5: WHEN the system renders a window that has not expired, THEN the system SHALL display `<label> <10-cell bar> <remaining>% · <countdown>`, where `remaining = Math.max(0, Math.min(100, Math.round(100 - usedPercent)))`. The bar and percentage use Pi theme foreground tokens: `success` when `remaining > 50`, `warning` when `21 <= remaining <= 50`, and `error` when `remaining <= 20`.
- R3.6: WHEN the system renders a window with `resetsAt <= now`, THEN the system SHALL render `<label> reset` in `dim` text without a stale percentage or bar.
- R3.7: WHEN the system renders a window with no `resetsAt`, THEN the system SHALL render `<label> <bar> <remaining>%` without a countdown separator.
- R3.8: WHEN the formatted single line is wider than the terminal width, THEN the system SHALL drop the progress bars first. If the line is still too wide, the system SHALL truncate it with `truncateToWidth` from `@earendil-works/pi-tui`.
- R3.9: WHEN the system formats a positive reset countdown, THEN the system SHALL use `<D>d<H>h` for 24 hours or more, `<H>h<M>m` for 1 hour or more, `<M>m` for 1 minute or more, and `<1m` for less than 1 minute.

#### Persistence and lifecycle (R4)

- R4.1: WHEN the system parses a valid snapshot, THEN the system SHALL save it globally to `join(getAgentDir(), "extensions", "openai-limit", "state.json")`. The write must go to `${statePath}.${process.pid}.tmp` with mode `0o600`, and then move into place with `renameSync`.
- R4.2: WHEN `session_start` fires in TUI mode, THEN the system SHALL reset any existing timer, load `state.json` if it is valid, and sync widget visibility.
- R4.3: IF `state.json` is missing, unreadable, invalid JSON, or fails schema rules, THEN the system SHALL ignore the file without overwriting it and treat the snapshot as absent.
- R4.4: WHEN `model_select` fires, THEN the system SHALL evaluate eligibility again and sync widget visibility.
- R4.5: WHEN the widget is visible in TUI mode, THEN the system SHALL run a 60-second `setInterval(...).unref()` timer so that countdowns and expired states re-render.
- R4.6: WHEN the widget becomes hidden OR `session_shutdown` fires, THEN the system SHALL clear the interval timer and unmount the widget.

#### Resilience (R5)

- R5.1: IF parsing `provider_stream_event`, parsing `after_provider_response`, or saving `state.json` throws an error, THEN the system SHALL catch and suppress the error inside the handler so that it never rejects or stops the active stream.

### Edge cases and constraints

- Pro weekly-only plans can omit `secondary` and send a single weekly window in `primary` with `window_minutes: 10080`. Duration-based labeling gives that window the label `wk` instead of `5h`.
- The `openai` Sign in with ChatGPT endpoint (`api.openai.com/v1/responses` with `chatgpt.tokens.use.direct`) is reported not to emit `codex.rate_limits` and usually omits `x-codex-*` headers. In that setup, the extension shows data only if it captured a snapshot earlier from `openai-codex` or if OpenAI sends compatible headers or events.
- If multiple Pi processes write `state.json` at the same time, the last write wins. Using `process.pid` in the temporary file name prevents partial writes from corrupting the file.
- The `after_provider_response` event does not include a `provider` field. If a user switches models during a request, gating on `isEligibleModel(ctx)` and requiring `x-codex-*` header names keeps parsing limited to Codex-format responses.
- This version includes no slash command, no new dependencies, and no footer replacement.
- Existing uncommitted changes in the working tree touch `README.md`, `package.json`, `packages/compact-tools/index.test.ts`, `packages/compact-tools/sticky-header.ts`, `packages/kanagawa/themes/kanagawa-dragon.json`, `pnpm-lock.yaml`, `.pi/`, and `packages/mellifluous/`. Do not edit or overwrite those changes.

## Phase 2: Design

### Overview

`packages/openai-limit` is a standalone Pi extension with zero runtime dependencies. It follows the conventions already used by `packages/working-styles` and `packages/sidebar`. Pure parsing and formatting live in `limits.ts`, Pi lifecycle and file I/O live in `index.ts`, and tests run through `node --test` in `index.test.ts`.

### Architecture

```mermaid
flowchart LR
    SE["provider_stream_event\n(codex.rate_limits)"] --> G["Eligibility & try/catch guard\n(index.ts)"]
    HR["after_provider_response\n(x-codex-* headers)"] --> G
    MS["model_select / session_start"] --> S["sync(ctx)"]
    G --> P["Pure parsers\n(limits.ts)"]
    P -->|"valid LimitSnapshot"| ST["Atomic state.json\n(getAgentDir())"]
    P -->|"valid LimitSnapshot"| MEM["In-memory snapshot"]
    ST -->|"load on session_start"| MEM
    MEM --> S
    T["60s interval timer (.unref)"] -->|"invalidate/requestRender"| W["setWidget('openai-limit',\naboveEditor)"]
    S -->|"eligible && snapshot"| W
    S -->|"ineligible || !snapshot"| CLR["clear widget & stop timer"]
    W --> R["renderLimitLine()\n(limits.ts)"]
```

### Components and interfaces

#### `packages/openai-limit/package.json`

This file defines the package for the monorepo:

- `name`: `"openai-limit"`
- `version`: `"0.1.0"`
- `private`: `true`
- `type`: `"module"`
- `scripts`: `{ "test": "node --test index.test.ts" }`
- `pi`: `{ "extensions": ["./index.ts"] }`
- `peerDependencies`: `{ "@earendil-works/pi-coding-agent": "*", "@earendil-works/pi-tui": "*" }`

#### `packages/openai-limit/limits.ts`

This module contains pure functions with no file I/O or network calls:

- `classifyWindowLabel(windowMinutes: number | undefined, slot: "primary" | "secondary"): string`
- `parseStreamRateLimits(data: unknown, now?: number): LimitSnapshot | undefined`
- `parseRateLimitHeaders(headers: Record<string, string>, now?: number): LimitSnapshot | undefined`
- `parseSnapshot(value: unknown): LimitSnapshot | undefined`
- `formatCountdown(resetsAt: number, now: number): string`
- `renderLimitLine(snapshot: LimitSnapshot, width: number, theme: LimitTheme, now?: number): string`

`LimitTheme` describes the minimal part of Pi's `Theme` that rendering and unit tests need:

```ts
export interface LimitTheme {
  fg(color: "success" | "warning" | "error" | "muted" | "dim" | "text", text: string): string;
}
```

During implementation, make sure that `Theme` in `@earendil-works/pi-coding-agent` `1.11.0` exposes `theme.fg(token, text)` with this signature. If the signature differs, adjust `LimitTheme` to match it.

#### `packages/openai-limit/index.ts`

This file connects the pure helpers to Pi events, widget rendering, and global state storage:

- Resolve `statePath` as `join(getAgentDir(), "extensions", "openai-limit", "state.json")`.
- `isEligibleModel(ctx)` returns `true` when `ctx.model?.provider === "openai-codex"`, or when `ctx.model?.provider === "openai"` and `ctx.modelRegistry.isUsingOAuth(ctx.model)` is `true`.
- `loadSnapshot(path)` reads JSON and passes it to `parseSnapshot`. If reading or parsing fails, it returns `undefined` and leaves the file unchanged.
- `saveSnapshot(path, snapshot)` calls `mkdirSync(dirname(path), { recursive: true })`, writes JSON to `${path}.${process.pid}.tmp` with `{ mode: 0o600 }`, and calls `renameSync`. It suppresses errors so that streaming does not stop.
- `sync(ctx)` stops the timer and returns if `ctx.mode !== "tui"`. If the active model is ineligible or no snapshot exists, it clears the timer, unmounts the widget with `ctx.ui.setWidget("openai-limit", undefined)`, and returns. Otherwise it mounts the widget factory with `{ placement: "aboveEditor" }` if it is not already mounted, calls `tui.requestRender()` when data updates, and makes sure that the 60-second `setInterval(...).unref()` timer is running.
- On `session_start`, the handler resets the timer and mounted flag, loads the snapshot from disk, and calls `sync(ctx)`.
- On `model_select`, the handler calls `sync(ctx)`.
- On `provider_stream_event`, the handler runs inside `try/catch`. It makes sure that `event.provider` is `"openai-codex"` or `"openai"` and that `isEligibleModel(ctx)` is `true`. If `parseStreamRateLimits(event.data)` returns a snapshot, it updates memory, calls `saveSnapshot`, and calls `sync(ctx)`.
- On `after_provider_response`, the handler runs inside `try/catch`. If `isEligibleModel(ctx)` is `true` and `parseRateLimitHeaders(event.headers)` returns a snapshot, it updates memory, calls `saveSnapshot`, and calls `sync(ctx)`.
- On `session_shutdown`, the handler stops the timer, clears the widget, and resets the mounted flag.

#### Existing files to update

- `package.json`: append `"./packages/openai-limit/index.ts"` to `pi.extensions`. Keep all existing uncommitted changes intact.
- `README.md`: add one table row for `openai-limit`. Keep all existing uncommitted changes intact.

### Data models

```ts
export interface LimitWindow {
  label: string; // e.g. "5h", "wk", "2d"
  usedPercent: number; // finite number in [0, 100]
  windowMinutes?: number; // finite positive number when known
  resetsAt?: number; // Unix epoch milliseconds when known
}

export interface LimitSnapshot {
  windows: LimitWindow[]; // non-empty, sorted short window first
  planType?: string; // optional non-empty string (e.g. "plus", "pro")
  updatedAt: number; // Unix epoch milliseconds (finite non-negative)
}
```

#### Stream event mapping (`codex.rate_limits`)

```json
{
  "type": "codex.rate_limits",
  "plan_type": "plus",
  "rate_limits": {
    "primary": { "used_percent": 28, "window_minutes": 300, "resets_at": 1796775772 },
    "secondary": { "used_percent": 59, "window_minutes": 10080, "resets_at": 1797062093 }
  }
}
```

The parser multiplies `resets_at` (Unix seconds) by `1000`. It skips missing or null `primary` and `secondary` objects. It sorts windows by ascending `windowMinutes`, and when `windowMinutes` is absent it keeps `primary` before `secondary`.

#### HTTP header mapping (`after_provider_response`)

The parser converts header names to lowercase before lookup:

- Primary window: `x-codex-primary-used-percent`, `x-codex-primary-window-minutes`, `x-codex-primary-reset-at`, `x-codex-primary-reset-after-seconds`.
- Secondary window: `x-codex-secondary-used-percent`, `x-codex-secondary-window-minutes`, `x-codex-secondary-reset-at`, `x-codex-secondary-reset-after-seconds`.
- Plan name: `x-codex-plan-type`.

#### Rendering examples

At full width, when 10-cell bars fit:

```text
5h ███████░░░ 72% · 2h14m  wk ████░░░░░░ 41% · 3d5h
```

At narrow width, the renderer drops the bars first and truncates with `truncateToWidth` only if the line is still too wide:

```text
5h 72% · 2h14m  wk 41% · 3d5h
```

When a window's reset time has already passed:

```text
5h reset  wk ████░░░░░░ 41% · 3d5h
```

### Error handling

| Scenario                                               | Behavior                                                                                                |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| Malformed `provider_stream_event` payload              | Return `undefined`, keep the previous snapshot, and never throw.                                        |
| Unexpected exception inside an event handler           | Catch and suppress the error so that `mapCodexEvents` never emits `ProviderStreamEventCallbackError`.   |
| Invalid or out-of-range `used_percent`                 | Reject that window. If no valid window remains, ignore the event.                                       |
| Missing or corrupt `state.json`                        | Ignore the file on load without overwriting it, and keep the widget hidden until a valid event arrives. |
| Read-only filesystem or write failure for `state.json` | Catch and suppress the error during streaming, and keep the in-memory snapshot active.                  |
| Non-TUI mode (`rpc`, `json`, or `print`)               | Skip widget mounting and timers.                                                                        |

### Security and privacy

- The extension makes zero outbound network calls.
- The extension never reads, stores, or logs OAuth tokens, API keys, emails, or account IDs.
- The extension writes only quota numbers, window labels, window durations, optional `planType`, and timestamps to `state.json` with file mode `0o600`.
- The parsers construct new typed objects so that arbitrary or prototype-polluting fields cannot enter state.

### Key decisions

#### Decision: passive dual-source capture (stream event and SSE headers)

Context: `openai-codex-responses` uses WebSocket by default (`transport: "auto"`), so `after_provider_response` fires only on SSE fallback.

Options considered:

1. Poll `https://chatgpt.com/backend-api/wham/usage`. This works before the first turn, but it adds network requests, reads OAuth tokens, and fails with `401 / no_matching_rule` on `openai` Sign in with ChatGPT tokens.
2. Read `x-codex-*` headers only. This makes zero extra requests, but it misses updates on the default WebSocket transport.
3. Read both `provider_stream_event` (`codex.rate_limits`) and `after_provider_response` (`x-codex-*` headers). This makes zero extra requests and covers both WebSocket and SSE (including HTTP 429 responses), but it shows nothing before the first qualifying event.

Decision: option 3. This satisfies the zero-request requirement while covering WebSocket sessions.

#### Decision: support `openai` only in OAuth mode

Context: Pi's `openai` provider accepts both pay-as-you-go API keys (no 5-hour or weekly limits) and Sign in with ChatGPT OAuth (shared 5-hour and weekly pool).

Decision: allow `model.provider === "openai" && ctx.modelRegistry.isUsingOAuth(model)` alongside `openai-codex`.

Rationale: this keeps the widget hidden for API key billing while reusing the last saved Codex snapshot and capturing any compatible headers or events during ChatGPT sign-in sessions.

#### Decision: duration-based window labeling

Context: Pro plans can omit `secondary` and send a single weekly window in `primary`.

Decision: derive labels from `window_minutes` before falling back to slot position.

Rationale: this prevents a 10,080-minute weekly window from displaying as `5h`.

#### Decision: widget placement above the editor

Context: Pi supports `setStatus`, `setWidget`, `setFooter`, and `sidebar`.

Decision: use `ctx.ui.setWidget("openai-limit", factory, { placement: "aboveEditor" })`.

Rationale: a widget supports colored mini progress bars on a dedicated row without replacing Pi's footer or requiring fullscreen mode.

### Testing strategy

Unit tests in `packages/openai-limit/index.test.ts` cover `classifyWindowLabel`, `parseStreamRateLimits`, `parseRateLimitHeaders`, `parseSnapshot`, `formatCountdown`, and `renderLimitLine`. They test normal payloads, weekly-only payloads, mixed-case headers, `reset-after-seconds` fallback, invalid and out-of-range values, color thresholds, expired windows, and narrow-width fallback.

Integration tests in `packages/openai-limit/index.test.ts` load `packages/openai-limit/index.ts` through Pi's `loadExtensions` with a temporary `PI_CODING_AGENT_DIR`, matching `packages/working-styles/index.test.ts`. They test eligibility gating (`openai-codex`, `openai` OAuth, `openai` API key, and other providers), non-TUI modes, hidden initial state, persistence and reload, corrupt file preservation, forced save failures, non-throwing handlers, zero `fetch` and `getProviderAuth` calls, and the 60-second mock timer lifecycle.

Run these commands from the repository root after implementation:

- `pnpm --filter openai-limit test`
- `pnpm typecheck`

### Pi SDK reference points

From `@earendil-works/pi-ai` `1.11.0`:

- `dist/providers/openai-codex.js`: `openai-codex` provider configuration.
- `dist/providers/openai.js`: `openai` provider configuration (API key and ChatGPT OAuth).
- `dist/api/openai-codex-responses.js` (lines 195, 294, and 550 to 558): `transport`, SSE `onResponse`, and `mapCodexEvents`.
- `dist/api/openai-responses.js` (lines 154 to 159): `onResponse` and `onProviderStreamEvent`.

From `@earendil-works/pi-coding-agent` `1.11.0`:

- `dist/core/model-registry.js` (lines 113 to 115) and `dist/core/model-runtime.js` (lines 381 to 383): `isUsingOAuth`.
- `dist/core/sdk.js` (lines 227 to 246): `after_provider_response` and `provider_stream_event` payloads.
- `dist/core/extensions/types.d.ts` (lines 55 to 58 and 118 to 121): `setWidget` and `placement: "aboveEditor"`.
- `dist/modes/interactive/theme/theme-tokens.d.ts`: theme color tokens.

## Phase 3: Tasks

- [ ] 1. Scaffold the `openai-limit` package
- [ ] 1.1 Create `packages/openai-limit/package.json` following `packages/working-styles/package.json` (`name: "openai-limit"`, `type: "module"`, `test: "node --test index.test.ts"`, `pi.extensions: ["./index.ts"]`, peer dependencies on `@earendil-works/pi-coding-agent` and `@earendil-works/pi-tui`, and zero runtime dependencies).
  - Requirements: R1, R2.4

- [ ] 2. Implement pure parsing, formatting, and rendering in `packages/openai-limit/limits.ts`
- [ ] 2.1 Define `LimitWindow`, `LimitSnapshot`, and `LimitTheme`, and implement `classifyWindowLabel` and window sorting.
  - Requirements: R3.1, R3.2, R3.3
- [ ] 2.2 Implement `parseStreamRateLimits` for `codex.rate_limits` events with finite `[0, 100]` rules and Unix-seconds-to-milliseconds conversion.
  - Requirements: R2.1, R2.3, R3.1, R3.2, R3.3
- [ ] 2.3 Implement `parseRateLimitHeaders` with lowercase header lookup and `reset-at` or `reset-after-seconds` fallback.
  - Requirements: R2.2, R2.3, R3.1, R3.2, R3.3, R3.4
- [ ] 2.4 Implement `parseSnapshot` to accept only valid persisted JSON from `state.json` and ignore arbitrary fields.
  - Requirements: R4.2, R4.3
- [ ] 2.5 Implement `formatCountdown` and `renderLimitLine` with 10-cell mini progress bars, theme color thresholds, `dim` expired `reset` text, missing-reset handling, bar-drop fallback, and `truncateToWidth`.
  - Requirements: R3.5, R3.6, R3.7, R3.8, R3.9

- [ ] 3. Implement the Pi extension entry point in `packages/openai-limit/index.ts`
- [ ] 3.1 Implement `isEligibleModel(ctx)` to accept `openai-codex` or `openai` with `ctx.modelRegistry.isUsingOAuth(ctx.model)`.
  - Requirements: R1.1, R1.3
- [ ] 3.2 Implement `loadSnapshot` and atomic `saveSnapshot` (`join(getAgentDir(), "extensions", "openai-limit", "state.json")`, temporary file with `process.pid`, mode `0o600`, `renameSync`, and suppressed write errors).
  - Requirements: R4.1, R4.3, R5.1
- [ ] 3.3 Make sure that the `Theme` foreground method signature in `@earendil-works/pi-coding-agent` `1.11.0` matches `LimitTheme`. Wire the widget factory with `ctx.ui.setWidget("openai-limit", ..., { placement: "aboveEditor" })` and the 60-second `.unref()` countdown timer.
  - Requirements: R1.2, R1.3, R1.4, R1.5, R4.5, R4.6
- [ ] 3.4 Wire `session_start`, `model_select`, `provider_stream_event`, `after_provider_response`, and `session_shutdown` handlers with `try/catch` guards around parsing and saving.
  - Requirements: R2.1, R2.2, R2.3, R2.4, R4.2, R4.4, R4.6, R5.1

- [ ] 4. Write tests in `packages/openai-limit/index.test.ts`
- [ ] 4.1 Add unit tests for `classifyWindowLabel`, `parseStreamRateLimits` (including Pro weekly-only and malformed payloads), `parseRateLimitHeaders` (mixed case, `reset-at`, `reset-after-seconds`, and invalid values), `parseSnapshot`, `formatCountdown`, and `renderLimitLine` (thresholds, expired `reset`, missing reset time, and narrow width).
  - Requirements: R3.1 to R3.9, R4.3
- [ ] 4.2 Add `loadExtensions` integration tests for eligibility gating (`openai-codex`, `openai` OAuth, `openai` API key, and other providers), non-TUI modes, hidden empty state, persistence and reload, corrupt `state.json` preservation, forced save failures, non-throwing handlers, zero `fetch` and `getProviderAuth` calls, and the mock 60-second timer lifecycle.
  - Requirements: R1.1 to R1.5, R2.1 to R2.4, R4.1 to R4.6, R5.1

- [ ] 5. Register the package and test the build
- [ ] 5.1 Append `"./packages/openai-limit/index.ts"` to root `package.json` `pi.extensions` and add one table row for `openai-limit` in `README.md`. Keep all existing uncommitted working tree changes intact.
  - Requirements: R1
- [ ] 5.2 Run `pnpm --filter openai-limit test` and `pnpm typecheck` from the repository root, and make sure that both pass.
  - Requirements: R1 to R5
