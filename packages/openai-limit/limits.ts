import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

export interface LimitWindow {
  label: string;
  usedPercent: number;
  windowMinutes?: number;
  resetsAt?: number;
}

export interface LimitSnapshot {
  windows: LimitWindow[];
  planType?: string;
  updatedAt: number;
}

export interface LimitTheme {
  fg(color: "success" | "warning" | "error" | "muted" | "dim" | "text", text: string): string;
}

type WindowSlot = "primary" | "secondary";

const BAR_WIDTH = 10;
const MINUTES_PER_HOUR = 60;
const MINUTES_PER_DAY = 1440;
const MS_PER_MINUTE = 60_000;
const MS_PER_SECOND = 1000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNonNegative(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isFinitePositive(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function isValidPercent(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100;
}

function parseNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseFiniteNumber(raw: string | undefined): number | undefined {
  if (raw === undefined || raw.trim() === "") {
    return undefined;
  }
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function sortWindows(entries: { window: LimitWindow; order: number }[]): LimitWindow[] {
  return entries
    .toSorted((a, b) => {
      if (a.window.windowMinutes !== undefined && b.window.windowMinutes !== undefined) {
        const diff = a.window.windowMinutes - b.window.windowMinutes;
        if (diff !== 0) {
          return diff;
        }
      }
      return a.order - b.order;
    })
    .map(({ window }) => window);
}

function makeWindow(
  label: string,
  usedPercent: number,
  windowMinutes: number | undefined,
  resetsAt: number | undefined,
): LimitWindow {
  const window: LimitWindow = { label, usedPercent };
  if (windowMinutes !== undefined) {
    window.windowMinutes = windowMinutes;
  }
  if (resetsAt !== undefined) {
    window.resetsAt = resetsAt;
  }
  return window;
}

function makeSnapshot(windows: LimitWindow[], planType: string | undefined, updatedAt: number): LimitSnapshot {
  const snapshot: LimitSnapshot = { windows, updatedAt };
  if (planType !== undefined) {
    snapshot.planType = planType;
  }
  return snapshot;
}

export function classifyWindowLabel(windowMinutes: number | undefined, slot: WindowSlot): string {
  if (!isFinitePositive(windowMinutes)) {
    return slot === "secondary" ? "wk" : "5h";
  }
  if (windowMinutes <= 360) {
    return "5h";
  }
  if (windowMinutes >= MINUTES_PER_DAY) {
    if (windowMinutes >= 6 * MINUTES_PER_DAY && windowMinutes <= 8 * MINUTES_PER_DAY) {
      return "wk";
    }
    return `${Math.round(windowMinutes / MINUTES_PER_DAY)}d`;
  }
  return `${Math.round(windowMinutes / MINUTES_PER_HOUR)}h`;
}

export function parseStreamRateLimits(data: unknown, now = Date.now()): LimitSnapshot | undefined {
  if (!isRecord(data) || data.type !== "codex.rate_limits") {
    return undefined;
  }
  const rateLimits = data.rate_limits;
  if (!isRecord(rateLimits)) {
    return undefined;
  }

  const entries: { window: LimitWindow; order: number }[] = [];
  const slots: readonly WindowSlot[] = ["primary", "secondary"];
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    const raw = rateLimits[slot];
    if (!isRecord(raw)) {
      continue;
    }
    const usedPercent = raw.used_percent;
    if (!isValidPercent(usedPercent)) {
      continue;
    }
    const windowMinutes = isFinitePositive(raw.window_minutes) ? raw.window_minutes : undefined;
    const resetsAt = isFiniteNonNegative(raw.resets_at) ? raw.resets_at * MS_PER_SECOND : undefined;
    entries.push({
      window: makeWindow(classifyWindowLabel(windowMinutes, slot), usedPercent, windowMinutes, resetsAt),
      order: i,
    });
  }

  if (entries.length === 0) {
    return undefined;
  }

  return makeSnapshot(sortWindows(entries), parseNonEmptyString(data.plan_type), now);
}

export function parseRateLimitHeaders(headers: Record<string, string>, now = Date.now()): LimitSnapshot | undefined {
  if (!isRecord(headers)) {
    return undefined;
  }

  const lower = new Map<string, string>();
  for (const [key, value] of Object.entries(headers)) {
    if (typeof value === "string") {
      lower.set(key.toLowerCase(), value);
    }
  }

  const entries: { window: LimitWindow; order: number }[] = [];
  const slots: readonly WindowSlot[] = ["primary", "secondary"];
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    const usedPercent = parseFiniteNumber(lower.get(`x-codex-${slot}-used-percent`));
    if (!isValidPercent(usedPercent)) {
      continue;
    }
    const rawMinutes = parseFiniteNumber(lower.get(`x-codex-${slot}-window-minutes`));
    const windowMinutes = isFinitePositive(rawMinutes) ? rawMinutes : undefined;

    const resetAtSec = parseFiniteNumber(lower.get(`x-codex-${slot}-reset-at`));
    const resetAfterSec = parseFiniteNumber(lower.get(`x-codex-${slot}-reset-after-seconds`));
    let resetsAt: number | undefined;
    if (isFiniteNonNegative(resetAtSec)) {
      resetsAt = resetAtSec * MS_PER_SECOND;
    } else if (isFiniteNonNegative(resetAfterSec)) {
      resetsAt = now + resetAfterSec * MS_PER_SECOND;
    }

    entries.push({
      window: makeWindow(classifyWindowLabel(windowMinutes, slot), usedPercent, windowMinutes, resetsAt),
      order: i,
    });
  }

  if (entries.length === 0) {
    return undefined;
  }

  return makeSnapshot(sortWindows(entries), parseNonEmptyString(lower.get("x-codex-plan-type")), now);
}

export function parseSnapshot(value: unknown): LimitSnapshot | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  if (!isFiniteNonNegative(value.updatedAt)) {
    return undefined;
  }
  if (!Array.isArray(value.windows) || value.windows.length === 0) {
    return undefined;
  }

  let planType: string | undefined;
  if (value.planType !== undefined) {
    planType = parseNonEmptyString(value.planType);
    if (planType === undefined) {
      return undefined;
    }
  }

  const windows: LimitWindow[] = [];
  for (const item of value.windows) {
    if (!isRecord(item)) {
      return undefined;
    }
    const label = parseNonEmptyString(item.label);
    if (label === undefined || !isValidPercent(item.usedPercent)) {
      return undefined;
    }
    let windowMinutes: number | undefined;
    if (item.windowMinutes !== undefined) {
      if (!isFinitePositive(item.windowMinutes)) {
        return undefined;
      }
      windowMinutes = item.windowMinutes;
    }
    let resetsAt: number | undefined;
    if (item.resetsAt !== undefined) {
      if (!isFiniteNonNegative(item.resetsAt)) {
        return undefined;
      }
      resetsAt = item.resetsAt;
    }
    windows.push(makeWindow(label, item.usedPercent, windowMinutes, resetsAt));
  }

  return makeSnapshot(windows, planType, value.updatedAt);
}

export function formatCountdown(resetsAt: number, now: number): string {
  const diffMs = resetsAt - now;
  if (!Number.isFinite(diffMs) || diffMs <= 0) {
    return "reset";
  }
  if (diffMs < MS_PER_MINUTE) {
    return "<1m";
  }
  const totalMinutes = Math.floor(diffMs / MS_PER_MINUTE);
  if (totalMinutes < MINUTES_PER_HOUR) {
    return `${totalMinutes}m`;
  }
  if (totalMinutes < MINUTES_PER_DAY) {
    const hours = Math.floor(totalMinutes / MINUTES_PER_HOUR);
    const minutes = totalMinutes % MINUTES_PER_HOUR;
    return `${hours}h${minutes}m`;
  }
  const days = Math.floor(totalMinutes / MINUTES_PER_DAY);
  const hours = Math.floor((totalMinutes % MINUTES_PER_DAY) / MINUTES_PER_HOUR);
  return `${days}d${hours}h`;
}

function colorForRemaining(remaining: number): "success" | "warning" | "error" {
  if (remaining > 50) {
    return "success";
  }
  if (remaining >= 21) {
    return "warning";
  }
  return "error";
}

function renderBar(remaining: number): string {
  const filled = Math.round((remaining / 100) * BAR_WIDTH);
  return "█".repeat(filled) + "░".repeat(BAR_WIDTH - filled);
}

function renderWindow(window: LimitWindow, theme: LimitTheme, now: number, includeBar: boolean): string {
  if (window.resetsAt !== undefined && window.resetsAt <= now) {
    return theme.fg("dim", `${window.label} reset`);
  }

  const remaining = Math.max(0, Math.min(100, Math.round(100 - window.usedPercent)));
  const color = colorForRemaining(remaining);
  const metric = includeBar ? `${renderBar(remaining)} ${remaining}%` : `${remaining}%`;
  const base = `${theme.fg("muted", window.label)} ${theme.fg(color, metric)}`;

  if (window.resetsAt === undefined) {
    return base;
  }
  return `${base}${theme.fg("dim", " · ")}${theme.fg("muted", formatCountdown(window.resetsAt, now))}`;
}

export function renderLimitLine(snapshot: LimitSnapshot, width: number, theme: LimitTheme, now = Date.now()): string {
  if (width <= 0) {
    return "";
  }
  const withBars = snapshot.windows.map((window) => renderWindow(window, theme, now, true)).join("  ");
  if (visibleWidth(withBars) <= width) {
    return withBars;
  }
  const withoutBars = snapshot.windows.map((window) => renderWindow(window, theme, now, false)).join("  ");
  if (visibleWidth(withoutBars) <= width) {
    return withoutBars;
  }
  return truncateToWidth(withoutBars, width);
}
