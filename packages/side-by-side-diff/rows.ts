export interface Cell {
  text: string;
  line?: number;
  kind: "context" | "removed" | "added";
  noNewline?: boolean;
}

export interface Row {
  left?: Cell;
  right?: Cell;
}

export interface Section {
  label: string;
  rows: Row[];
}

interface Edit {
  oldText: string;
  newText: string;
}

function isEdit(value: unknown): value is Edit {
  if (!value || typeof value !== "object") {
    return false;
  }
  const edit = value as Partial<Edit>;
  return typeof edit.oldText === "string" && typeof edit.newText === "string";
}

export function editsFrom(args: Record<string, unknown>): Edit[] {
  let edits = args.edits;
  if (typeof edits === "string") {
    try {
      edits = JSON.parse(edits);
    } catch {
      edits = undefined;
    }
  }
  let result: Edit[] = [];
  if (Array.isArray(edits)) {
    result = edits.filter(isEdit);
  } else if (isEdit(edits)) {
    result = [edits];
  }
  // Pi appends legacy fields even when an edits array is present.
  if (isEdit(args)) {
    result.push({ oldText: args.oldText, newText: args.newText });
  }
  return result;
}

interface HunkPosition {
  oldLine: number;
  newLine: number;
  oldRemaining: number;
  newRemaining: number;
}

function lines(text: string): string[] {
  if (!text) {
    return [];
  }
  const result = text.replace(/\r\n?/g, "\n").split("\n");
  if (result.at(-1) === "") {
    result.pop();
  }
  return result;
}

function pair(left: Cell[], right: Cell[]): Row[] {
  return Array.from({ length: Math.max(left.length, right.length) }, (_, i) => ({
    left: left[i],
    right: right[i],
  }));
}

export function replacementSections(edits: Edit[]): Section[] {
  return edits.map((edit, i) => ({
    label: `Proposed replacement ${i + 1}`,
    rows: pair(
      lines(edit.oldText).map((text) => ({ text, kind: "removed" })),
      lines(edit.newText).map((text) => ({ text, kind: "added" })),
    ),
  }));
}

function hunkPosition(header: string): HunkPosition | undefined {
  const match = header.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: .*)?$/);
  if (!match) {
    return undefined;
  }
  const position = {
    oldLine: Number(match[1]),
    newLine: Number(match[3]),
    oldRemaining: Number(match[2] ?? 1),
    newRemaining: Number(match[4] ?? 1),
  };
  if (!Object.values(position).every(Number.isSafeInteger)) {
    return undefined;
  }
  if (position.oldRemaining > 0 && position.oldLine === 0) {
    return undefined;
  }
  if (position.newRemaining > 0 && position.newLine === 0) {
    return undefined;
  }
  return position;
}

function readRow(line: string, position: HunkPosition): Row | undefined {
  const text = line.slice(1);
  switch (line[0]) {
    case " ":
      position.oldRemaining--;
      position.newRemaining--;
      return {
        left: { text, line: position.oldLine++, kind: "context" },
        right: { text, line: position.newLine++, kind: "context" },
      };
    case "-":
      position.oldRemaining--;
      return { left: { text, line: position.oldLine++, kind: "removed" } };
    case "+":
      position.newRemaining--;
      return { right: { text, line: position.newLine++, kind: "added" } };
    default:
      return undefined;
  }
}

function readHunk(
  input: string[],
  start: number,
  position: HunkPosition,
): { section: Section; next: number } | undefined {
  const rows: Row[] = [];
  let removed: Cell[] = [];
  let added: Cell[] = [];
  let last: Cell[] = [];
  let next = start + 1;
  const flush = () => {
    for (const row of pair(removed, added)) {
      rows.push(row);
    }
    removed = [];
    added = [];
  };

  while (position.oldRemaining > 0 || position.newRemaining > 0 || input[next] === "\\ No newline at end of file") {
    const line = input[next++];
    if (line === undefined) {
      return undefined;
    }
    if (line === "\\ No newline at end of file") {
      if (last.length === 0 || last.some((cell) => cell.noNewline)) {
        return undefined;
      }
      for (const cell of last) {
        cell.noNewline = true;
      }
      continue;
    }
    const row = readRow(line, position);
    if (!row || position.oldRemaining < 0 || position.newRemaining < 0) {
      return undefined;
    }
    last = [];
    if (row.left) {
      last.push(row.left);
    }
    if (row.right) {
      last.push(row.right);
    }
    if (row.left?.kind === "context") {
      flush();
      rows.push(row);
    } else {
      if (row.left) {
        removed.push(row.left);
      }
      if (row.right) {
        added.push(row.right);
      }
    }
  }
  flush();
  return { section: { label: input[start], rows }, next };
}

/** Parse one file's unified patch, rejecting incomplete or inconsistent hunks. */
export function patchSections(patch: string): Section[] | undefined {
  const input = patch.split("\n");
  const sections: Section[] = [];
  let next = 0;
  let oldEnd = 0;
  let newEnd = 0;
  if (input[next]?.startsWith("--- ")) {
    next++;
    if (!input[next]?.startsWith("+++ ")) {
      return undefined;
    }
    next++;
  }
  while (next < input.length) {
    if (next === input.length - 1 && input[next] === "") {
      break;
    }
    const position = hunkPosition(input[next]);
    if (!position) {
      return undefined;
    }
    // Empty ranges use the preceding line number, not a one-based start.
    const oldStart = position.oldRemaining ? position.oldLine - 1 : position.oldLine;
    const newStart = position.newRemaining ? position.newLine - 1 : position.newLine;
    if (oldStart < oldEnd || newStart < newEnd) {
      return undefined;
    }
    oldEnd = oldStart + position.oldRemaining;
    newEnd = newStart + position.newRemaining;
    if (!Number.isSafeInteger(oldEnd) || !Number.isSafeInteger(newEnd)) {
      return undefined;
    }
    const hunk = readHunk(input, next, position);
    if (!hunk) {
      return undefined;
    }
    sections.push(hunk.section);
    next = hunk.next;
  }
  if (sections.length === 0) {
    return undefined;
  }
  return sections;
}
