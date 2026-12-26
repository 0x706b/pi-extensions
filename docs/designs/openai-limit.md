# OpenAI limit extension design

Status: draft awaiting approval (implementation has not started).

## 1. Goal and acceptance criteria

The extension displays the current OpenAI 5-hour and weekly usage limits in Pi as a single-line widget above the editor. Each window shows a colored mini progress bar, the remaining percentage, and the time until reset (for example, `5h ███████░░░ 72% · 2h14m  wk ████░░░░░░ 41% · 3d5h`).

The extension succeeds when all of these conditions are true:

1. In TUI mode, the active model is eligible when `ctx.model.provider === "openai-codex"` or when `ctx.model.provider === "openai" && ctx.modelRegistry.isUsingOAuth(ctx.model)`.
2. When the active model is eligible and at least one limit snapshot is available, the widget appears above the editor with the remaining percentage, mini bar, and reset countdown for each present window.
3. When the active model is not eligible (including `openai` with an API key and all other providers), or when Pi runs outside TUI mode (`rpc`, `json`, `print`), the widget is hidden.
4. When no snapshot exists yet (in memory or on disk), the widget is hidden and shows no placeholder row.
5. When a `provider_stream_event` arrives for an eligible model with `data.type === "codex.rate_limits"`, the extension parses the rate-limit windows, saves them to disk, and updates the widget.
6. When an `after_provider_response` event arrives while the active model is eligible and contains `x-codex-*` headers, the extension parses those headers, saves them to disk, and updates the widget.
7. The extension makes zero extra HTTP requests and reads no credentials or tokens.
8. A failure inside `provider_stream_event` parsing, `after_provider_response` parsing, or file saving never throws out of the handler and never aborts the active model stream.
9. When the reset time of a stored window has already passed, the widget renders that window as `reset` in dimmed text instead of showing stale percentages as active.
10. The last known snapshot persists globally across sessions and restarts in `join(getAgentDir(), "extensions", "openai-limit", "state.json")`.
11. When the widget is visible, a background timer updates the reset countdown every 60 seconds and stops when the widget hides or the session shuts down.

## 2. Agreed scope and explicit exclusions

Included in this design:

- A new standalone package at `packages/openai-limit/` registered in root `package.json`.
- A single-line widget placed with `ctx.ui.setWidget("openai-limit", ..., { placement: "aboveEditor" })`.
- Eligibility gating for `openai-codex` and for `openai` when `openai` uses Sign in with ChatGPT OAuth (`ctx.modelRegistry.isUsingOAuth(model)`), reusing the pattern already used in `packages/sidebar/index.ts`.
- Colored mini progress bars using Pi theme tokens (`success` above 50% remaining, `warning` from 21% to 50% remaining, `error` at or below 20% remaining, `dim` or `muted` for expired windows).
- Window labels derived from window duration (360 minutes or less displays as `5h`, 1440 minutes or more displays as `wk` when near 7 days or `<N>d` otherwise, and missing duration falls back to `primary` as `5h` and `secondary` as `wk`).
- Zero-request parsing of `codex.rate_limits` stream events and `x-codex-*` HTTP response headers.
- Global snapshot persistence under `getAgentDir()`, written atomically with file mode `0o600`.
- Graceful truncation for narrow terminals so percentages remain readable before bars are dropped.

Excluded from this design:

- Polling `https://chatgpt.com/backend-api/wham/usage` or making any network request.
- Reading OAuth tokens or `auth.json` from disk or through `ctx.modelRegistry.getProviderAuth`.
- Supporting `openai` API key per-minute `x-ratelimit-*` headers.
- Modifying `packages/sidebar`, the built-in footer, or Pi settings.
- Showing limits while an ineligible provider or `openai` API key is active.
- Showing a placeholder row before the first limit event arrives.
- Adding a slash command in this version.
- Modifying any unrelated local changes already present in the working tree.

## 3. Current behavior and relevant code references

Pi 1.11.0 defines two OpenAI providers with different transports and authentication modes:

- In `@earendil-works/pi-ai` 1.11.0 (`dist/providers/openai-codex.js`), `openai-codex` uses ChatGPT OAuth against `https://chatgpt.com/backend-api` via `openai-codex-responses`.
- In `@earendil-works/pi-ai` 1.11.0 (`dist/providers/openai.js`), `openai` points at `https://api.openai.com/v1` via `openai-responses` and accepts either `OPENAI_API_KEY` or `"OpenAI (ChatGPT subscription)"` OAuth (`dist/auth/oauth/openai-chatgpt.js`, scope `chatgpt.tokens.use.direct`).
- In `@earendil-works/pi-coding-agent` (`dist/core/model-registry.js`, lines 113 to 115) and (`dist/core/model-runtime.js`, lines 381 to 383), `ctx.modelRegistry.isUsingOAuth(model)` synchronously returns `true` when the active provider credential has `type === "oauth"`. `packages/sidebar/index.ts` (line 133) already uses this helper.
- In `@earendil-works/pi-ai` 1.11.0 (`dist/api/openai-codex-responses.js`, lines 195, 294, and 550 to 558), the Codex transport defaults to WebSocket before SSE fallback. `options?.onResponse` fires only on the SSE path, while `mapCodexEvents` forwards every raw JSON event from both WebSocket and SSE to `options?.onProviderStreamEvent`. If that callback throws, `mapCodexEvents` aborts the stream with `ProviderStreamEventCallbackError`.
- In `@earendil-works/pi-ai` 1.11.0 (`dist/api/openai-responses.js`, lines 154 to 159), `openai-responses` calls both `options?.onResponse` (including error responses) and `options?.onProviderStreamEvent`.
- In `@earendil-works/pi-coding-agent` (`dist/core/sdk.js`, lines 227 to 246), `after_provider_response` emits `{ type: "after_provider_response", status, headers }`, and `provider_stream_event` emits `{ type: "provider_stream_event", provider, api, model, data }`.
- In `@earendil-works/pi-coding-agent` (`dist/core/extensions/types.d.ts`, lines 55 to 58 and 118 to 121), `ExtensionUIContext.setWidget` accepts `placement: "aboveEditor"`.
- In `@earendil-works/pi-coding-agent` (`dist/modes/interactive/theme/theme-tokens.d.ts`), Pi provides semantic foreground tokens including `success`, `warning`, `error`, `muted`, `dim`, and `text`.

Repository conventions from `packages/working-styles/index.ts` and `packages/working-styles/index.test.ts` supply the patterns to reuse:

- Store extension state under `join(getAgentDir(), "extensions", "<package>", "<file>.json")`.
- Write JSON atomically to `${path}.${process.pid}.tmp` with `{ mode: 0o600 }`, then call `renameSync`.
- Guard all UI calls with `ctx.mode === "tui"`.
- Test extensions with `node --test index.test.ts` and `loadExtensions` from `@earendil-works/pi-coding-agent` (`dist/core/extensions/loader.js`).
- Keep zero runtime dependencies, with `@earendil-works/pi-coding-agent` and `@earendil-works/pi-tui` as `peerDependencies`.

Existing uncommitted changes in the working tree touch `README.md`, `package.json`, `packages/compact-tools/index.test.ts`, `packages/compact-tools/sticky-header.ts`, `packages/kanagawa/themes/kanagawa-dragon.json`, `pnpm-lock.yaml`, `.pi/`, and `packages/mellifluous/`. Those changes must remain intact.

## 4. Selected approach, key decisions, and reasons

The design creates a new standalone extension package named `openai-limit` under `packages/openai-limit/` that listens passively to both `provider_stream_event` and `after_provider_response` for `openai-codex` and for `openai` when `ctx.modelRegistry.isUsingOAuth(model)` is `true`.

Key decisions and reasons:

- Gate eligibility with `isEligibleModel(ctx)` returning `true` when `model.provider === "openai-codex"` or when `model.provider === "openai" && ctx.modelRegistry.isUsingOAuth(model)`. This hides the widget for pay-as-you-go `openai` API keys and all other providers, while supporting Sign in with ChatGPT sessions and reusing the last saved Codex snapshot.
- Listen to both `provider_stream_event` (`codex.rate_limits`) and `after_provider_response` (`x-codex-*` headers). This requires zero extra HTTP requests, works on both WebSocket and SSE, and captures `x-codex-*` headers if `api.openai.com/v1/responses` returns them for ChatGPT sign-in tokens.
- Use `setWidget` with `placement: "aboveEditor"`. The user selected a dedicated row that supports colored mini progress bars without replacing Pi's footer.
- Hide the widget until a snapshot exists. This avoids a permanent waiting line on fresh setups or on `openai` OAuth sessions where no quota event arrived yet.
- Persist the last snapshot globally in `getAgentDir()/extensions/openai-limit/state.json`. This preserves the latest snapshot across restarts and lets `openai` OAuth sessions show the last snapshot captured from `openai-codex`.
- Show remaining percentage and reset countdown (`100 - usedPercent`), because users budget remaining headroom.
- Classify windows by `window_minutes` rather than assuming `primary` is always 5 hours. Pro plans can omit the secondary window or return a single weekly window, so duration-based labeling prevents mislabeling.
- Compute countdown text and expired state from `Date.now()` against `resetsAt` (Unix seconds converted to milliseconds). An expired window displays `reset` in dimmed style until the next provider event replaces it.

## 5. Affected files, interfaces, and compatibility or data changes

New files:

- `packages/openai-limit/package.json` (new): package manifest with `name: "openai-limit"`, `type: "module"`, `scripts.test: "node --test index.test.ts"`, `pi.extensions: ["./index.ts"]`, and peer dependencies on `@earendil-works/pi-coding-agent` and `@earendil-works/pi-tui`.
- `packages/openai-limit/limits.ts` (new): pure parsing, window classification, persistence schema validation, countdown formatting, and row rendering helpers.
- `packages/openai-limit/index.ts` (new): Pi extension entry point wiring eligibility gating, events, widget lifecycle, global state file I/O, and the 60-second countdown timer.
- `packages/openai-limit/index.test.ts` (new): unit tests for parsers and formatting plus integration tests using `loadExtensions`.

Existing files to update carefully (preserving existing uncommitted changes):

- `package.json`: append `"./packages/openai-limit/index.ts"` to `pi.extensions`.
- `README.md`: add one table row for `openai-limit`.

Data structures in `packages/openai-limit/limits.ts`:

```ts
export interface LimitWindow {
  label: string; // e.g. "5h" or "wk"
  usedPercent: number; // finite number in [0, 100]
  windowMinutes?: number;
  resetsAt?: number; // Unix epoch milliseconds
}

export interface LimitSnapshot {
  windows: LimitWindow[]; // ordered short window first, then long window
  planType?: string;
  updatedAt: number; // Unix epoch milliseconds
}
```

Eligibility helper in `packages/openai-limit/index.ts`:

```ts
function isEligibleModel(ctx: ExtensionContext): boolean {
  const model = ctx.model;
  if (!model) return false;
  if (model.provider === "openai-codex") return true;
  return model.provider === "openai" && ctx.modelRegistry.isUsingOAuth(model);
}
```

Parser inputs:

- From `provider_stream_event`: accept only when `event.provider` is `"openai-codex"` or `"openai"`, `isEligibleModel(ctx)` is `true`, and `event.data` is an object with `type === "codex.rate_limits"`. Read `data.plan_type`, `data.rate_limits.primary`, and `data.rate_limits.secondary` (`used_percent`, `window_minutes`, `resets_at` in Unix seconds).
- From `after_provider_response`: accept only when `isEligibleModel(ctx)` is `true`. Read headers case-insensitively:
  - `x-codex-primary-used-percent`, `x-codex-primary-window-minutes`, `x-codex-primary-reset-at`, `x-codex-primary-reset-after-seconds`
  - `x-codex-secondary-used-percent`, `x-codex-secondary-window-minutes`, `x-codex-secondary-reset-at`, `x-codex-secondary-reset-after-seconds`
  - `x-codex-plan-type`
- When `reset-at` is missing or invalid and `reset-after-seconds` is a valid non-negative finite number, compute `resetsAt = now + resetAfterSeconds * 1000`.
- Reject non-finite or out-of-range percentages. If neither window parses validly, return `undefined` and leave the previous snapshot unchanged.

State file format at `join(getAgentDir(), "extensions", "openai-limit", "state.json")`:

- JSON matching `LimitSnapshot`.
- Missing, unreadable, or invalid files are ignored without overwriting them.
- Save failures are ignored silently during streaming so they never interrupt the model stream.

Widget rendering behavior:

- Use a component factory in `ctx.ui.setWidget("openai-limit", (tui, theme) => ..., { placement: "aboveEditor" })` so rendering adapts to terminal width on resize and reads the current theme colors.
- Render a single line joining present windows with two spaces, for example: `5h ███████░░░ 72% · 2h14m  wk ████░░░░░░ 41% · 3d5h`.
- Color each window's bar and percentage using `theme.fg` with `success` (above 50% remaining), `warning` (21% to 50% remaining), or `error` (20% or less remaining).
- Render labels, separators, and reset countdowns in `muted` or `dim`.
- If a window's `resetsAt <= now`, render that window in `dim` as `5h reset` (or `wk reset`) without a stale percentage.
- If the formatted line exceeds the available terminal width, drop the progress bars first and then truncate with `truncateToWidth` from `@earendil-works/pi-tui`.

Extension lifecycle:

- On `session_start`: reset the countdown timer, load `state.json`, and call `sync(ctx)`.
- On `model_select`: call `sync(ctx)`.
- On `provider_stream_event`: wrap the entire handler in `try/catch`. When `isEligibleModel(ctx)` is `true` and a valid snapshot parses, update memory, save to disk, and call `sync(ctx)`.
- On `after_provider_response`: wrap the entire handler in `try/catch`. When `isEligibleModel(ctx)` is `true` and a valid snapshot parses, update memory, save to disk, and call `sync(ctx)`.
- On `session_shutdown`: clear the countdown timer and clear the widget.
- Start the 60-second `setInterval(...).unref()` countdown timer only when the widget is mounted and visible in TUI mode. Clear it whenever the widget hides.

No migration or backwards-compatibility changes are needed because this is a new package.

## 6. Implementation steps in order and a test plan

Implementation order:

1. Create `packages/openai-limit/package.json`.
2. Create `packages/openai-limit/limits.ts` with `parseStreamRateLimits`, `parseRateLimitHeaders`, `parseSnapshot`, `formatCountdown`, `classifyWindowLabel`, and `renderLimitLine`.
3. Create `packages/openai-limit/index.ts` implementing `isEligibleModel`, state load/save, non-throwing event handlers, widget mounting/unmounting, and the 60-second refresh timer.
4. Create `packages/openai-limit/index.test.ts`.
5. Register `./packages/openai-limit/index.ts` in root `package.json` and add a row to `README.md`, keeping all existing uncommitted edits unchanged.
6. Run validation commands from the repository root:
   - `pnpm --filter openai-limit test`
   - `pnpm typecheck`

Test plan mapped to acceptance criteria:

- Criteria 1, 2, 3, 4: integration tests make sure that the widget renders above the editor for `openai-codex` and for `openai` with `isUsingOAuth(model) === true` when data exists, clears for `openai` with `isUsingOAuth(model) === false` and for other providers, stays hidden with no data, and stays inactive in `rpc`, `json`, and `print` modes.
- Criterion 5: parser and integration tests feed valid and malformed `codex.rate_limits` events (for `openai-codex`, for `openai` OAuth, for `openai` API key, and for Pro weekly-only payloads with `secondary` omitted) and make sure that eligibility gating, window ordering, labels, and remaining percentages match the spec.
- Criterion 6: parser and integration tests feed mixed-case `x-codex-*` header maps (with `reset-at`, with only `reset-after-seconds`, for `openai-codex`, for `openai` OAuth, and for ineligible providers) and make sure that parsing and gating behave correctly.
- Criterion 7: integration test makes sure that no `fetch` call and no `getProviderAuth` call occurs during session start, model selection, stream events, or header events.
- Criterion 8: integration tests pass invalid payloads and force a save failure during `provider_stream_event` and `after_provider_response`, and make sure that neither handler throws or rejects.
- Criterion 9: formatting tests make sure that future countdowns (`2h14m`, `3d5h`, `<1m`) format accurately and expired timestamps (`resetsAt <= now`) render dimmed `reset` text without stale percentages.
- Criterion 10: integration tests persist a snapshot in a temporary `PI_CODING_AGENT_DIR`, reload the extension under both `openai-codex` and `openai` OAuth, and make sure that invalid or unreadable files are ignored without overwriting.
- Criterion 11: mock-timer test makes sure that the 60-second timer updates countdown text while visible, clears when switching to an ineligible model, and clears on `session_shutdown`.
- Narrow width: rendering test makes sure that bars drop before percentages on narrow widths and the final line width never exceeds the provided width.

## 7. Risks, assumptions, dependencies, and unresolved questions

Risks and mitigations:

- Reported behavior for `openai` Sign in with ChatGPT (`api.openai.com/v1/responses` with `chatgpt.tokens.use.direct`) shows that it does not emit `codex.rate_limits` events and usually omits `x-codex-*` headers. In that setup, the widget will only display data previously captured from `openai-codex` turns unless OpenAI emits `x-codex-*` headers or `codex.rate_limits` events on that endpoint.
- OpenAI's `codex.rate_limits` stream event and `x-codex-*` headers are undocumented and can change field names or shape. The parsers inspect every field strictly and ignore unknown shapes without crashing Pi or interrupting streams.
- Because the extension does not poll the network, a fresh installation shows nothing until the first qualifying response arrives, and a window that resets while idle stays marked `reset` until the next update.
- If multiple Pi processes write `state.json` at the same time, the last write wins. Atomic rename from a temp file containing `process.pid` prevents partial JSON reads.
- `after_provider_response` does not include a `provider` field, so the handler gates on `isEligibleModel(ctx)`. If a user switches models mid-request, `x-codex-*` header names still restrict parsing to Codex-format responses.

Assumptions:

- The package name `openai-limit` and the default thresholds (above 50% `success`, 21% to 50% `warning`, 20% or less `error`) match user preferences.
- No slash command is needed in this first version.
- During implementation, if a real captured `openai` OAuth or `openai-codex` response uses different rate-limit header or event field names, the parser will need a targeted adjustment.

Dependencies:

- Existing devDependencies in the root workspace: `@earendil-works/pi-coding-agent` `1.11.0`, `@earendil-works/pi-tui` `1.11.0`, and Node.js 22.19.0 or newer.
- Zero new dependencies.

Unresolved questions:

- None that block implementation.
