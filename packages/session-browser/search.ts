import { homedir } from "node:os";
import { resolve } from "node:path";
import type { SessionInfo } from "@earendil-works/pi-coding-agent";

export function normalizeSessionPath(filePath: string): string {
  const resolved = resolve(filePath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

export function isCurrentSession(sessionPath: string, currentSessionPath: string | undefined): boolean {
  if (!currentSessionPath) {
    return false;
  }
  return normalizeSessionPath(sessionPath) === normalizeSessionPath(currentSessionPath);
}

export function filterAndSortSessions(sessions: readonly SessionInfo[], query: string): SessionInfo[] {
  const tokens = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((token) => token.length > 0);

  const matches =
    tokens.length === 0
      ? [...sessions]
      : sessions.filter((session) => {
          const fields = [
            (session.name ?? "").toLowerCase(),
            session.firstMessage.toLowerCase(),
            session.allMessagesText.toLowerCase(),
            session.cwd.toLowerCase(),
          ];
          return tokens.every((token) => fields.some((field) => field.includes(token)));
        });

  matches.sort((a, b) => {
    const modifiedDiff = b.modified.getTime() - a.modified.getTime();
    if (modifiedDiff !== 0) {
      return modifiedDiff;
    }
    const createdDiff = b.created.getTime() - a.created.getTime();
    if (createdDiff !== 0) {
      return createdDiff;
    }
    return a.path.localeCompare(b.path);
  });

  return matches;
}

export function formatRelativeTime(date: Date, now: Date = new Date()): string {
  const diffMs = Math.max(0, now.getTime() - date.getTime());
  const diffMins = Math.floor(diffMs / 60_000);
  const diffHours = Math.floor(diffMs / 3_600_000);
  const diffDays = Math.floor(diffMs / 86_400_000);

  if (diffMins < 1) {
    return "now";
  }
  if (diffMins < 60) {
    return `${diffMins}m`;
  }
  if (diffHours < 24) {
    return `${diffHours}h`;
  }
  if (diffDays < 7) {
    return `${diffDays}d`;
  }
  if (diffDays < 30) {
    return `${Math.floor(diffDays / 7)}w`;
  }
  if (diffDays < 365) {
    return `${Math.floor(diffDays / 30)}mo`;
  }
  return `${Math.floor(diffDays / 365)}y`;
}

export function shortenHomePath(targetPath: string, homeDir: string = homedir()): string {
  if (!targetPath) {
    return "";
  }
  if (!homeDir) {
    return targetPath;
  }
  const normalizedHome = homeDir.replace(/[\\/]+$/, "");
  if (!normalizedHome) {
    return targetPath;
  }
  if (targetPath === normalizedHome) {
    return "~";
  }
  const sep = targetPath.includes("\\") ? "\\" : "/";
  if (targetPath.startsWith(`${normalizedHome}/`) || targetPath.startsWith(`${normalizedHome}\\`)) {
    return `~${sep}${targetPath.slice(normalizedHome.length + 1)}`;
  }
  return targetPath;
}

export function sessionTitle(session: SessionInfo): string {
  const named = session.name?.trim();
  if (named) {
    return named.replace(/\s+/g, " ");
  }
  const first = session.firstMessage.replace(/\s+/g, " ").trim();
  if (first) {
    return first;
  }
  return "(empty session)";
}
