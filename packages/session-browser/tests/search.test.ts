import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SessionInfo } from "@earendil-works/pi-coding-agent";
import {
  filterAndSortSessions,
  formatRelativeTime,
  isCurrentSession,
  sessionTitle,
  shortenHomePath,
} from "../search.ts";

function makeSession(overrides: Partial<SessionInfo> = {}): SessionInfo {
  return {
    path: "/tmp/sessions/a.jsonl",
    id: "a",
    cwd: "/home/dev/project",
    created: new Date("2026-12-01T10:00:00Z"),
    modified: new Date("2026-12-01T12:00:00Z"),
    messageCount: 4,
    firstMessage: "Help me refactor auth",
    allMessagesText: "Help me refactor auth middleware and JWT checks",
    ...overrides,
  };
}

describe("filterAndSortSessions", () => {
  it("sorts by modified descending, then created descending, then path", () => {
    const older = makeSession({
      path: "/tmp/sessions/old.jsonl",
      modified: new Date("2026-12-01T08:00:00Z"),
    });
    const newer = makeSession({
      path: "/tmp/sessions/new.jsonl",
      modified: new Date("2026-12-01T14:00:00Z"),
    });
    const sameModifiedOlderCreated = makeSession({
      path: "/tmp/sessions/b.jsonl",
      modified: new Date("2026-12-01T12:00:00Z"),
      created: new Date("2026-12-01T09:00:00Z"),
    });
    const sameModifiedNewerCreated = makeSession({
      path: "/tmp/sessions/a.jsonl",
      modified: new Date("2026-12-01T12:00:00Z"),
      created: new Date("2026-12-01T11:00:00Z"),
    });

    const result = filterAndSortSessions([older, sameModifiedOlderCreated, newer, sameModifiedNewerCreated], "");
    assert.deepEqual(
      result.map((s) => s.path),
      ["/tmp/sessions/new.jsonl", "/tmp/sessions/a.jsonl", "/tmp/sessions/b.jsonl", "/tmp/sessions/old.jsonl"],
    );
  });

  it("matches multi-token case-insensitive queries across name, messages, and cwd", () => {
    const auth = makeSession({
      path: "/tmp/sessions/auth.jsonl",
      name: "Auth Cleanup",
      cwd: "/home/dev/api",
      firstMessage: "Remove old tokens",
      allMessagesText: "Remove old tokens from Redis",
    });
    const ui = makeSession({
      path: "/tmp/sessions/ui.jsonl",
      name: "Sidebar Tweaks",
      cwd: "/home/dev/web",
      firstMessage: "Fix CSS layout",
      allMessagesText: "Fix CSS layout in header",
    });

    assert.deepEqual(
      filterAndSortSessions([auth, ui], "cleanup redis API").map((s) => s.path),
      ["/tmp/sessions/auth.jsonl"],
    );
    assert.deepEqual(
      filterAndSortSessions([auth, ui], "header web").map((s) => s.path),
      ["/tmp/sessions/ui.jsonl"],
    );
    assert.deepEqual(filterAndSortSessions([auth, ui], "cleanup header"), []);
  });
});

describe("formatRelativeTime", () => {
  const now = new Date("2026-12-19T12:00:00Z");

  it("formats elapsed durations across units", () => {
    assert.equal(formatRelativeTime(new Date("2026-12-19T11:59:45Z"), now), "now");
    assert.equal(formatRelativeTime(new Date("2026-12-19T11:55:00Z"), now), "5m");
    assert.equal(formatRelativeTime(new Date("2026-12-19T09:00:00Z"), now), "3h");
    assert.equal(formatRelativeTime(new Date("2026-12-16T12:00:00Z"), now), "3d");
    assert.equal(formatRelativeTime(new Date("2026-12-05T12:00:00Z"), now), "2w");
    assert.equal(formatRelativeTime(new Date("2026-09-19T12:00:00Z"), now), "3mo");
    assert.equal(formatRelativeTime(new Date("2025-11-19T12:00:00Z"), now), "1y");
  });
});

describe("shortenHomePath", () => {
  it("replaces leading home directory with tilde", () => {
    assert.equal(shortenHomePath("/home/peter/dev/pi", "/home/peter"), "~/dev/pi");
    assert.equal(shortenHomePath("/home/peter", "/home/peter"), "~");
    assert.equal(shortenHomePath("/home/peter2/dev", "/home/peter"), "/home/peter2/dev");
    assert.equal(shortenHomePath("/var/log", "/home/peter"), "/var/log");
    assert.equal(shortenHomePath("", "/home/peter"), "");
  });
});

describe("sessionTitle", () => {
  it("prefers session name, falls back to collapsed first message, then empty label", () => {
    assert.equal(sessionTitle(makeSession({ name: "  My Session  ", firstMessage: "Hello" })), "My Session");
    assert.equal(sessionTitle(makeSession({ name: "   ", firstMessage: "Line 1\n  Line 2" })), "Line 1 Line 2");
    assert.equal(sessionTitle(makeSession({ name: undefined, firstMessage: "   " })), "(empty session)");
  });
});

describe("isCurrentSession", () => {
  it("matches resolved paths and returns false when unset", () => {
    assert.equal(isCurrentSession("/tmp/sessions/a.jsonl", undefined), false);
    assert.equal(isCurrentSession("/tmp/sessions/./a.jsonl", "/tmp/sessions/a.jsonl"), true);
    assert.equal(isCurrentSession("/tmp/sessions/b.jsonl", "/tmp/sessions/a.jsonl"), false);
  });
});
