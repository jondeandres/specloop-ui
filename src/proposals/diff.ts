// Unified line diff for the spec-proposal view (R4, prototype S4). A small
// longest-common-subsequence diff over the two files' lines, rendered as a
// unified diff: unchanged lines carry the new file's line number, deleted lines
// the old file's, added lines the new file's, and a `hunk` separates runs of
// changes. The prototype shows every line (the spec is short), so we do not
// collapse unchanged context. Pure and unit-tested; the component only renders.

/** One row of the unified diff. */
export interface DiffLine {
  /** `ctx` = unchanged, `add` = added, `del` = removed, `hunk` = a separator. */
  kind: "ctx" | "add" | "del" | "hunk";
  /** The 1-based line number to show (the old file's for `del`, else the new file's); null for a `hunk`. */
  ln: number | null;
  /** The line text (no trailing newline); the `@@` label for a `hunk`. */
  text: string;
}

/** The computed diff plus the counts shown in the header (`+N −M lines`). */
export interface Diff {
  lines: DiffLine[];
  added: number;
  removed: number;
}

/**
 * Compute the unified line diff of `before` → `after`. A trailing newline is
 * not shown as an extra empty line. Equal files yield only `ctx` rows and zero
 * counts; a `hunk` row is inserted before each run of changes that is not at the
 * very start, so the view reads as a unified diff.
 */
export function computeDiff(before: string, after: string): Diff {
  const a = splitLines(before);
  const b = splitLines(after);
  const ops = lcsDiff(a, b);

  const lines: DiffLine[] = [];
  let added = 0;
  let removed = 0;
  let oldLn = 1;
  let newLn = 1;
  let prevKind: DiffLine["kind"] | null = null;

  for (const op of ops) {
    const changing = op.kind !== "ctx";
    // Start a new hunk when a run of changes begins after some context.
    if (changing && prevKind === "ctx" && lines.length > 0) {
      lines.push({ kind: "hunk", ln: null, text: `@@ -${oldLn} +${newLn} @@` });
    }
    if (op.kind === "ctx") {
      lines.push({ kind: "ctx", ln: newLn, text: op.text });
      oldLn += 1;
      newLn += 1;
    } else if (op.kind === "del") {
      lines.push({ kind: "del", ln: oldLn, text: op.text });
      oldLn += 1;
      removed += 1;
    } else {
      lines.push({ kind: "add", ln: newLn, text: op.text });
      newLn += 1;
      added += 1;
    }
    prevKind = op.kind;
  }

  return { lines, added, removed };
}

type Op = { kind: "ctx" | "add" | "del"; text: string };

/** Split into lines, dropping a single trailing empty line from a final newline. */
function splitLines(text: string): string[] {
  if (text.length === 0) return [];
  const parts = text.split("\n");
  if (parts.length > 0 && parts[parts.length - 1] === "") parts.pop();
  return parts;
}

/**
 * Classic LCS diff: build the LCS-length table, then walk it back into a
 * sequence of context / delete / add ops in file order. Fine for a spec-sized
 * document.
 */
function lcsDiff(a: string[], b: string[]): Op[] {
  const n = a.length;
  const m = b.length;
  // lcs[i][j] = LCS length of a[i..] and b[j..].
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }

  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push({ kind: "ctx", text: a[i] });
      i += 1;
      j += 1;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      ops.push({ kind: "del", text: a[i] });
      i += 1;
    } else {
      ops.push({ kind: "add", text: b[j] });
      j += 1;
    }
  }
  while (i < n) ops.push({ kind: "del", text: a[i++] });
  while (j < m) ops.push({ kind: "add", text: b[j++] });
  return ops;
}
