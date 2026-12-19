import assert from "node:assert/strict";
import test from "node:test";
import { editsFrom, patchSections, replacementSections } from "./rows.ts";

test("preview arguments accept arrays, single edits, JSON and legacy fields", () => {
  const edit = { oldText: "old", newText: "new" };
  assert.deepEqual(editsFrom({ edits: [edit] }), [edit]);
  assert.deepEqual(editsFrom({ edits: edit }), [edit]);
  assert.deepEqual(editsFrom({ edits: JSON.stringify([edit]) }), [edit]);
  assert.deepEqual(editsFrom({ edits: JSON.stringify(edit) }), [edit]);
  assert.deepEqual(editsFrom(edit), [edit]);
  assert.deepEqual(editsFrom({ edits: [null, 5, {}, edit] }), [edit]);
  assert.deepEqual(editsFrom({ edits: "invalid JSON" }), []);
});

test("preview arguments append legacy replacements without mutating the input", () => {
  const first = { oldText: "one", newText: "two" };
  const legacy = { oldText: "three", newText: "four" };
  const edits = [first];
  assert.deepEqual(editsFrom({ edits, ...legacy }), [first, legacy]);
  assert.deepEqual(edits, [first]);
  assert.deepEqual(editsFrom({ edits: [], ...legacy }), [legacy]);
  assert.deepEqual(editsFrom({ edits: "invalid JSON", ...legacy }), [legacy]);
});

test("replacement previews pair lines without claiming file line numbers", () => {
  const [section] = replacementSections([{ oldText: "one\r\ntwo\r\n", newText: "three\n" }]);
  assert.equal(section.label, "Proposed replacement 1");
  assert.deepEqual(section.rows, [
    { left: { text: "one", kind: "removed" }, right: { text: "three", kind: "added" } },
    { left: { text: "two", kind: "removed" }, right: undefined },
  ]);
});

test("replacement previews preserve blank lines, insertion and deletion", () => {
  const sections = replacementSections([
    { oldText: "", newText: "\n" },
    { oldText: "a\n\n", newText: "" },
  ]);
  assert.equal(sections.length, 2);
  assert.equal(sections[0].rows[0].right?.text, "");
  assert.equal(sections[0].rows[0].left, undefined);
  assert.equal(sections[1].rows.length, 2);
  assert.equal(sections[1].rows[1].left?.text, "");
});

test("patches pair unequal replacements and maintain both line numbers", () => {
  const sections = patchSections("--- a.ts\n+++ a.ts\n@@ -10,4 +10,3 @@\n context\n-old\n-extra\n+new\n tail\n");
  assert.ok(sections);
  assert.deepEqual(sections[0].rows, [
    {
      left: { text: "context", line: 10, kind: "context" },
      right: { text: "context", line: 10, kind: "context" },
    },
    {
      left: { text: "old", line: 11, kind: "removed" },
      right: { text: "new", line: 11, kind: "added" },
    },
    { left: { text: "extra", line: 12, kind: "removed" }, right: undefined },
    {
      left: { text: "tail", line: 13, kind: "context" },
      right: { text: "tail", line: 12, kind: "context" },
    },
  ]);
});

test("patches accept omitted counts and multiple hunks", () => {
  const sections = patchSections("@@ -1 +1 @@\n-a\n+b\n@@ -20 +22 @@ function name\n-c\n+d\n");
  assert.equal(sections?.length, 2);
  assert.equal(sections?.[1].rows[0].left?.line, 20);
  assert.equal(sections?.[1].rows[0].right?.line, 22);
});

test("patches support pure insertion and deletion at file boundaries", () => {
  const inserted = patchSections("@@ -0,0 +1,2 @@\n+one\n+two\n");
  assert.equal(inserted?.[0].rows.length, 2);
  assert.equal(inserted?.[0].rows[0].left, undefined);
  assert.equal(inserted?.[0].rows[1].right?.line, 2);
  const deleted = patchSections("@@ -1,2 +0,0 @@\n-one\n-two\n");
  assert.equal(deleted?.[0].rows.length, 2);
  assert.equal(deleted?.[0].rows[1].right, undefined);
});

test("patches retain missing-final-newline markers on the correct side", () => {
  const sections = patchSections(
    "@@ -1 +1 @@\n-old\n\\ No newline at end of file\n+new\n\\ No newline at end of file\n",
  );
  assert.equal(sections?.[0].rows[0].left?.noNewline, true);
  assert.equal(sections?.[0].rows[0].right?.noNewline, true);
  const context = patchSections("@@ -1 +1 @@\n unchanged\n\\ No newline at end of file\n");
  assert.equal(context?.[0].rows[0].left?.noNewline, true);
  assert.equal(context?.[0].rows[0].right?.noNewline, true);
});

test("patches preserve blank lines, diff-prefix characters, tabs and Unicode", () => {
  const sections = patchSections("@@ -1,3 +1,3 @@\n \n---literal\n+++literal\n \t你好👩‍💻é\n");
  assert.equal(sections?.[0].rows[0].left?.text, "");
  assert.equal(sections?.[0].rows[1].left?.text, "--literal");
  assert.equal(sections?.[0].rows[1].right?.text, "++literal");
  assert.equal(sections?.[0].rows[2].right?.text, "\t你好👩‍💻é");
});

test("patches keep separate change blocks separated by context", () => {
  const sections = patchSections("@@ -1,3 +1,3 @@\n-a\n+b\n middle\n-c\n+d\n");
  assert.equal(sections?.[0].rows.length, 3);
  assert.equal(sections?.[0].rows[1].left?.kind, "context");
  assert.equal(sections?.[0].rows[2].left?.text, "c");
});

test("adjacent hunks account for zero-length insertion and deletion ranges", () => {
  const insertion = patchSections("@@ -0,0 +1 @@\n+first\n@@ -1 +2 @@\n-old\n+new\n");
  assert.equal(insertion?.length, 2);
  const deletion = patchSections("@@ -1 +0,0 @@\n-first\n@@ -2 +1 @@\n-old\n+new\n");
  assert.equal(deletion?.length, 2);
});

test("overlapping and backwards hunks request fallback", () => {
  for (const patch of [
    "@@ -1 +1 @@\n-a\n+b\n@@ -1 +1 @@\n-c\n+d\n",
    "@@ -10 +10 @@\n-a\n+b\n@@ -2 +2 @@\n-c\n+d\n",
    "@@ -1 +1 @@\n-a\n+b\n@@ -2 +1 @@\n-c\n+d\n",
  ]) {
    assert.equal(patchSections(patch), undefined, patch);
  }
});

test("invalid and truncated patches request fallback rather than inventing rows", () => {
  for (const patch of [
    "",
    "not a patch",
    "--- file\n",
    "@@ -1 +1 @@\n-old\n",
    "@@ -1 +1 @@\n+new\n",
    "@@ -0 +1 @@\n-a\n+b\n",
    "@@ -1 +1 @@\n-old\n+new\n+extra\n",
    "@@ -1 +1 @@\n?unknown\n",
    "@@ -1 +1 @@\n\\ No newline at end of file\n",
    "@@ -999999999999999999999 +1 @@\n-a\n+b\n",
    "@@ -1 +1 @@\n-a\n+b\n--- second\n+++ second\n",
  ]) {
    assert.equal(patchSections(patch), undefined, patch);
  }
});
