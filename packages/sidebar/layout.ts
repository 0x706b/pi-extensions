// Sidebar layout helpers ported from pi-slate (MIT).
export const SIDEBAR_MIN_TERMINAL_WIDTH = 60;
export const SIDEBAR_MIN_WIDTH = 28;
export const SIDEBAR_DEFAULT_RATIO = 0.2;
export const SIDEBAR_DEFAULT_MAX_WIDTH = 40;
export const SIDEBAR_MAIN_MIN_WIDTH = SIDEBAR_MIN_TERMINAL_WIDTH - SIDEBAR_MIN_WIDTH;
export const SIDEBAR_HANDLE_MAX_X = 1;
export const SIDEBAR_PERCENT_MAX = 80;
export const SIDEBAR_PERCENT_NARROW = 0;
export const SIDEBAR_PERCENT_MEDIUM = 30;
export const SIDEBAR_PERCENT_WIDE = 40;
export const SIDEBAR_HIDDEN = -1;

export type SidebarStyle = "default" | "compact";
export type SessionLabel = "id" | "name" | "off";

export function formatCompactTokenCount(tokens: number | null | undefined): string {
  if (tokens === null || tokens === undefined || !Number.isFinite(tokens)) {
    return "—";
  }
  const n = Math.max(0, Math.round(tokens));
  if (n < 1000) {
    return `${n}`;
  }
  if (Math.round(n / 1000) < 1000) {
    const k = n / 1000;
    return `${k >= 100 ? Math.round(k) : Math.round(k * 10) / 10}k`;
  }
  if (n >= 1e15) {
    return n.toExponential(1);
  }
  const unit = n >= 1e12 ? 1e12 : n >= 1e9 ? 1e9 : 1e6;
  const value = n / unit;
  const suffix = unit === 1e12 ? "T" : unit === 1e9 ? "B" : "M";
  return `${value >= 100 ? Math.round(value) : Math.round(value * 10) / 10}${suffix}`;
}

export function maxSidebarWidth(totalWidth: number): number {
  return Math.max(0, totalWidth - SIDEBAR_MAIN_MIN_WIDTH);
}

export function parseSidebarPercent(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return undefined;
  }
  const percent = Math.round(value);
  return percent < 0 || percent > SIDEBAR_PERCENT_MAX ? undefined : percent;
}

export function parseSidebarWidthArg(raw: string): { ok: true; percent?: number } | { ok: false } {
  const value = raw.trim().toLowerCase().replace(/%$/, "");
  if (value === "default") {
    return { ok: true };
  }
  if (value === "narrow") {
    return { ok: true, percent: SIDEBAR_PERCENT_NARROW };
  }
  if (value === "medium") {
    return { ok: true, percent: SIDEBAR_PERCENT_MEDIUM };
  }
  if (value === "wide") {
    return { ok: true, percent: SIDEBAR_PERCENT_WIDE };
  }
  if (!/^\d+$/.test(value) || parseSidebarPercent(Number(value)) === undefined) {
    return { ok: false };
  }
  return { ok: true, percent: Number(value) };
}

export function clampSidebarColumns(totalWidth: number, columns: number): number {
  if (totalWidth < SIDEBAR_MIN_TERMINAL_WIDTH) {
    return 0;
  }
  return Math.max(SIDEBAR_MIN_WIDTH, Math.min(maxSidebarWidth(totalWidth), columns));
}

export function workspaceColumnWidth(totalWidth: number, preferredPercent?: number): number {
  if (preferredPercent === SIDEBAR_HIDDEN) {
    return 0;
  }
  if (preferredPercent === SIDEBAR_PERCENT_NARROW) {
    return clampSidebarColumns(totalWidth, SIDEBAR_MIN_WIDTH);
  }
  if (preferredPercent === undefined) {
    return clampSidebarColumns(
      totalWidth,
      Math.min(SIDEBAR_DEFAULT_MAX_WIDTH, Math.floor(totalWidth * SIDEBAR_DEFAULT_RATIO)),
    );
  }
  return clampSidebarColumns(totalWidth, Math.floor((totalWidth * preferredPercent) / 100));
}

export function dashboardColumnWidth(totalWidth: number, rows: number, preferred?: number): number {
  return totalWidth < 100 || rows < 30 ? 0 : workspaceColumnWidth(totalWidth, preferred);
}

export function percentFromColumns(totalWidth: number, columns: number): number {
  if (totalWidth < 1) {
    return Math.round(SIDEBAR_DEFAULT_RATIO * 100);
  }
  return Math.max(1, Math.min(SIDEBAR_PERCENT_MAX, Math.round((columns / totalWidth) * 100)));
}

export function sidebarPercentFromColumns(totalWidth: number, columns: number): number | undefined {
  const fallback = workspaceColumnWidth(totalWidth);
  if (columns <= SIDEBAR_MIN_WIDTH && fallback > SIDEBAR_MIN_WIDTH) {
    return SIDEBAR_PERCENT_NARROW;
  }
  if (clampSidebarColumns(totalWidth, columns) === fallback) {
    return undefined;
  }
  return percentFromColumns(totalWidth, columns);
}

export function sidebarHandleColumn(totalWidth: number, sidebarWidth: number): number {
  return Math.max(0, totalWidth - sidebarWidth);
}

export function isSidebarResizeHandle(event: { button: string; x: number }): boolean {
  return event.button === "left" && event.x <= SIDEBAR_HANDLE_MAX_X;
}
