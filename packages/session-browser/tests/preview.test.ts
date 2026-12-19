import assert from "node:assert/strict";
import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import type { SessionInfo, Theme } from "@earendil-works/pi-coding-agent";
import {
  MAX_PREVIEW_CACHE_ENTRIES,
  MAX_PREVIEW_TURNS,
  SessionPreviewLoader,
  parseSessionPreview,
  renderPreviewLines,
} from "../preview.ts";

function makeInfo(path: string, overrides: Partial<SessionInfo> = {}): SessionInfo {
  return {
    path,
    id: "sess-1",
    cwd: "/home/dev/app",
    created: new Date("2026-12-19T10:00:00Z"),
    modified: new Date("2026-12-19T11:00:00Z"),
    messageCount: 3,
    firstMessage: "Check tests",
    allMessagesText: "Check tests",
    ...overrides,
  };
}

function makeMockTheme(): Theme {
  return {
    fg: (_color: string, text: string) => text,
    bg: (_color: string, text: string) => text,
    bold: (text: string) => text,
    italic: (text: string) => text,
    underline: (text: string) => text,
    inverse: (text: string) => text,
    strikethrough: (text: string) => text,
  } as unknown as Theme;
}

describe("parseSessionPreview", () => {
  it("extracts metadata, user/assistant text, tool summaries, and skips toolResult", () => {
    const lines = [
      JSON.stringify({
        type: "session",
        version: 3,
        id: "sess-1",
        timestamp: "2026-12-19T10:00:00Z",
        cwd: "/home/dev/repo",
      }),
      JSON.stringify({
        type: "model_change",
        id: "e1",
        parentId: null,
        timestamp: "2026-12-19T10:00:01Z",
        provider: "anthropic",
        modelId: "claude-sonnet-4",
      }),
      JSON.stringify({
        type: "thinking_level_change",
        id: "e2",
        parentId: "e1",
        timestamp: "2026-12-19T10:00:02Z",
        thinkingLevel: "high",
      }),
      JSON.stringify({
        type: "session_info",
        id: "e3",
        parentId: "e2",
        timestamp: "2026-12-19T10:00:03Z",
        name: "Fix Auth Flow",
      }),
      JSON.stringify({
        type: "message",
        id: "e4",
        parentId: "e3",
        timestamp: "2026-12-19T10:00:04Z",
        message: {
          role: "user",
          content: [{ type: "text", text: "Please inspect auth.ts" }],
        },
      }),
      JSON.stringify({
        type: "message",
        id: "e5",
        parentId: "e4",
        timestamp: "2026-12-19T10:00:05Z",
        message: {
          role: "assistant",
          provider: "anthropic",
          model: "claude-sonnet-4",
          content: [
            { type: "thinking", thinking: "Internal thought" },
            { type: "text", text: "Reading the file now." },
            { type: "toolCall", name: "read", arguments: { path: "auth.ts" } },
            { type: "toolCall", name: "edit", arguments: { path: "auth.ts" } },
          ],
        },
      }),
      JSON.stringify({
        type: "message",
        id: "e6",
        parentId: "e5",
        timestamp: "2026-12-19T10:00:06Z",
        message: {
          role: "toolResult",
          toolName: "read",
          content: [{ type: "text", text: "raw file dump" }],
        },
      }),
    ];

    const preview = parseSessionPreview(lines.join("\n"), makeInfo("/tmp/a.jsonl"));
    assert.equal(preview.metadata.title, "Fix Auth Flow");
    assert.equal(preview.metadata.cwd, "/home/dev/repo");
    assert.equal(preview.metadata.model, "anthropic/claude-sonnet-4");
    assert.equal(preview.metadata.thinkingLevel, "high");
    assert.equal(preview.truncatedCount, 0);
    assert.deepEqual(preview.turns, [
      { role: "user", text: "Please inspect auth.ts" },
      { role: "assistant", text: "Reading the file now.", tools: ["read", "edit"] },
    ]);

    const rendered = renderPreviewLines(preview, 60, makeMockTheme()).join("\n");
    assert.match(rendered, /Fix Auth Flow/);
    assert.match(rendered, /anthropic\/claude-sonnet-4/);
    assert.match(rendered, /thinking: high/);
    assert.match(rendered, /\[tools: read, edit\]/);
    assert.doesNotMatch(rendered, /raw file dump/);
    assert.doesNotMatch(rendered, /Internal thought/);
  });

  it("truncates to MAX_PREVIEW_TURNS and reports omitted count", () => {
    const entries: string[] = [
      JSON.stringify({
        type: "session",
        version: 3,
        id: "sess-long",
        timestamp: "2026-12-19T10:00:00Z",
        cwd: "/home/dev/repo",
      }),
    ];
    const total = MAX_PREVIEW_TURNS + 5;
    let parentId: string | null = null;
    for (let i = 0; i < total; i++) {
      const id = `m${i}`;
      entries.push(
        JSON.stringify({
          type: "message",
          id,
          parentId,
          timestamp: "2026-12-19T10:00:01Z",
          message: {
            role: i % 2 === 0 ? "user" : "assistant",
            content: `Message ${i}`,
          },
        }),
      );
      parentId = id;
    }

    const preview = parseSessionPreview(entries.join("\n"), makeInfo("/tmp/long.jsonl"));
    assert.equal(preview.turns.length, MAX_PREVIEW_TURNS);
    assert.equal(preview.truncatedCount, 5);
    assert.equal(preview.turns[0]?.text, "Message 5");
    assert.equal(preview.turns[preview.turns.length - 1]?.text, `Message ${total - 1}`);
  });

  it("includes compaction summaries", () => {
    const lines = [
      JSON.stringify({
        type: "session",
        version: 3,
        id: "sess-c",
        timestamp: "2026-12-19T10:00:00Z",
        cwd: "/home/dev/repo",
      }),
      JSON.stringify({
        type: "message",
        id: "m1",
        parentId: null,
        timestamp: "2026-12-19T10:00:01Z",
        message: { role: "user", content: "Old question" },
      }),
      JSON.stringify({
        type: "compaction",
        id: "c1",
        parentId: "m1",
        timestamp: "2026-12-19T10:00:02Z",
        summary: "Earlier discussion summary",
        firstKeptEntryId: "m1",
        tokensBefore: 12000,
      }),
    ];

    const preview = parseSessionPreview(lines.join("\n"), makeInfo("/tmp/c.jsonl"));
    assert.equal(preview.turns[0]?.role, "summary");
    assert.match(preview.turns[0]?.text ?? "", /Earlier discussion summary/);
  });

  it("migrates v1 session entries without id or parentId", () => {
    const lines = [
      JSON.stringify({
        type: "session",
        timestamp: "2026-12-19T10:00:00Z",
        cwd: "/home/dev/legacy",
      }),
      JSON.stringify({
        type: "message",
        timestamp: "2026-12-19T10:00:01Z",
        message: { role: "user", content: "Legacy v1 prompt" },
      }),
      JSON.stringify({
        type: "message",
        timestamp: "2026-12-19T10:00:02Z",
        message: { role: "assistant", content: [{ type: "text", text: "Legacy v1 reply" }] },
      }),
    ];

    const preview = parseSessionPreview(lines.join("\n"), makeInfo("/tmp/v1.jsonl"));
    assert.equal(preview.metadata.cwd, "/home/dev/legacy");
    assert.deepEqual(preview.turns, [
      { role: "user", text: "Legacy v1 prompt" },
      { role: "assistant", text: "Legacy v1 reply" },
    ]);
  });

  it("skips malformed entries with null message or missing summary", () => {
    const lines = [
      JSON.stringify({
        type: "session",
        version: 3,
        id: "sess-bad",
        timestamp: "2026-12-19T10:00:00Z",
        cwd: "/home/dev/repo",
      }),
      JSON.stringify({
        type: "message",
        id: "m1",
        parentId: null,
        timestamp: "2026-12-19T10:00:01Z",
        message: null,
      }),
      JSON.stringify({
        type: "compaction",
        id: "c1",
        parentId: "m1",
        timestamp: "2026-12-19T10:00:02Z",
        summary: null,
        firstKeptEntryId: "m1",
        tokensBefore: 1000,
      }),
      JSON.stringify({
        type: "message",
        id: "m2",
        parentId: "c1",
        timestamp: "2026-12-19T10:00:03Z",
        message: { role: "user", content: "Valid message" },
      }),
    ];

    const preview = parseSessionPreview(lines.join("\n"), makeInfo("/tmp/bad.jsonl"));
    assert.deepEqual(preview.turns, [{ role: "user", text: "Valid message" }]);
  });

  it("reads model and thinking level from the active branch only", () => {
    const lines = [
      JSON.stringify({
        type: "session",
        version: 3,
        id: "sess-branch",
        timestamp: "2026-12-19T10:00:00Z",
        cwd: "/home/dev/repo",
      }),
      JSON.stringify({
        type: "model_change",
        id: "m1",
        parentId: null,
        timestamp: "2026-12-19T10:00:01Z",
        provider: "anthropic",
        modelId: "model-a",
      }),
      JSON.stringify({
        type: "thinking_level_change",
        id: "t1",
        parentId: "m1",
        timestamp: "2026-12-19T10:00:02Z",
        thinkingLevel: "low",
      }),
      JSON.stringify({
        type: "model_change",
        id: "m-abandoned",
        parentId: "t1",
        timestamp: "2026-12-19T10:00:03Z",
        provider: "openai",
        modelId: "model-b",
      }),
      JSON.stringify({
        type: "thinking_level_change",
        id: "t-abandoned",
        parentId: "m-abandoned",
        timestamp: "2026-12-19T10:00:04Z",
        thinkingLevel: "max",
      }),
      // Active branch forks back from t1, so last entry ignores model-b/max
      JSON.stringify({
        type: "message",
        id: "u1",
        parentId: "t1",
        timestamp: "2026-12-19T10:00:05Z",
        message: { role: "user", content: "Stay on branch A" },
      }),
    ];

    const preview = parseSessionPreview(lines.join("\n"), makeInfo("/tmp/branch.jsonl"));
    assert.equal(preview.metadata.model, "anthropic/model-a");
    assert.equal(preview.metadata.thinkingLevel, "low");
  });
});

describe("SessionPreviewLoader", () => {
  it("evicts least-recently-used entries past MAX_PREVIEW_CACHE_ENTRIES", async () => {
    const dir = await mkdtemp(join(tmpdir(), "session-browser-lru-"));
    const loader = new SessionPreviewLoader();
    const header = JSON.stringify({
      type: "session",
      version: 3,
      id: "lru",
      timestamp: "2026-12-19T10:00:00Z",
      cwd: "/home/dev/repo",
    });

    try {
      const files: SessionInfo[] = [];
      for (let i = 0; i <= MAX_PREVIEW_CACHE_ENTRIES; i++) {
        const filePath = join(dir, `s${i}.jsonl`);
        const msg = JSON.stringify({
          type: "message",
          id: `m${i}`,
          parentId: null,
          timestamp: "2026-12-19T10:00:01Z",
          message: { role: "user", content: `Session ${i}` },
        });
        await writeFile(filePath, `${header}\n${msg}\n`, "utf8");
        await utimes(filePath, 1_700_000_000, 1_700_000_000);
        files.push(makeInfo(filePath, { id: `s${i}` }));
      }

      const firstLoad = await loader.load(files[0]!);
      for (let i = 1; i <= MAX_PREVIEW_CACHE_ENTRIES; i++) {
        await loader.load(files[i]!);
      }
      // Wait: files[0] should have been evicted when files[MAX_PREVIEW_CACHE_ENTRIES] was inserted
      const reloaded = await loader.load(files[0]!);
      assert.notEqual(reloaded, firstLoad);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  it("caches by mtimeMs, reloads on update, and rejects missing files", async () => {
    const dir = await mkdtemp(join(tmpdir(), "session-browser-test-"));
    const filePath = join(dir, "session.jsonl");
    const loader = new SessionPreviewLoader();

    try {
      const header = JSON.stringify({
        type: "session",
        version: 3,
        id: "s1",
        timestamp: "2026-12-19T10:00:00Z",
        cwd: "/home/dev/repo",
      });
      const msg1 = JSON.stringify({
        type: "message",
        id: "m1",
        parentId: null,
        timestamp: "2026-12-19T10:00:01Z",
        message: { role: "user", content: "First version" },
      });
      await writeFile(filePath, `${header}\n${msg1}\n`, "utf8");
      await utimes(filePath, 1_700_000_000, 1_700_000_000);

      const info = makeInfo(filePath);
      const first = await loader.load(info);
      const second = await loader.load(info);
      assert.equal(first, second);
      assert.equal(first.turns[0]?.text, "First version");

      const msg2 = JSON.stringify({
        type: "message",
        id: "m2",
        parentId: "m1",
        timestamp: "2026-12-19T10:00:02Z",
        message: { role: "user", content: "Second version" },
      });
      await writeFile(filePath, `${header}\n${msg1}\n${msg2}\n`, "utf8");
      await utimes(filePath, 1_700_000_010, 1_700_000_010);

      const third = await loader.load(info);
      assert.notEqual(third, first);
      assert.equal(third.turns[1]?.text, "Second version");

      await assert.rejects(() => loader.load(makeInfo(join(dir, "missing.jsonl"))));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
