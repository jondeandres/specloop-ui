import { describe, expect, test } from "vitest";

import { computeDiff } from "./diff";

describe("computeDiff", () => {
  test("equal files yield only context rows and zero counts", () => {
    const diff = computeDiff("a\nb\nc\n", "a\nb\nc\n");
    expect(diff.added).toBe(0);
    expect(diff.removed).toBe(0);
    expect(diff.lines.every((l) => l.kind === "ctx")).toBe(true);
    expect(diff.lines.map((l) => l.text)).toEqual(["a", "b", "c"]);
  });

  test("a changed line shows a del then an add with the right counts", () => {
    const diff = computeDiff("a\nb\nc\n", "a\nB\nc\n");
    expect(diff.added).toBe(1);
    expect(diff.removed).toBe(1);
    const kinds = diff.lines.filter((l) => l.kind !== "hunk").map((l) => l.kind);
    expect(kinds).toEqual(["ctx", "del", "add", "ctx"]);
    const del = diff.lines.find((l) => l.kind === "del")!;
    const add = diff.lines.find((l) => l.kind === "add")!;
    expect(del.text).toBe("b");
    expect(add.text).toBe("B");
  });

  test("line numbers follow the new file for context/add and the old file for del", () => {
    // Insert a line after the first: old a,c → new a,b,c.
    const diff = computeDiff("a\nc\n", "a\nb\nc\n");
    const add = diff.lines.find((l) => l.kind === "add")!;
    expect(add.ln).toBe(2);
    const lastCtx = diff.lines.filter((l) => l.kind === "ctx").pop()!;
    expect(lastCtx.text).toBe("c");
    expect(lastCtx.ln).toBe(3); // the new file's line number
  });

  test("inserts a hunk separator before a run of changes that is not at the start", () => {
    const diff = computeDiff("a\nb\nc\n", "a\nb\nC\n");
    const hunkIndex = diff.lines.findIndex((l) => l.kind === "hunk");
    expect(hunkIndex).toBeGreaterThan(0);
    // The first change is a del/add, and the hunk precedes it.
    const firstChange = diff.lines.findIndex((l) => l.kind === "del" || l.kind === "add");
    expect(hunkIndex).toBe(firstChange - 1);
  });

  test("a pure addition (empty before) is all adds, a pure deletion all dels", () => {
    const add = computeDiff("", "x\ny\n");
    expect(add.added).toBe(2);
    expect(add.removed).toBe(0);
    const del = computeDiff("x\ny\n", "");
    expect(del.added).toBe(0);
    expect(del.removed).toBe(2);
  });

  test("a trailing newline does not add a spurious empty line", () => {
    const diff = computeDiff("a\n", "a\n");
    expect(diff.lines).toHaveLength(1);
    expect(diff.lines[0].text).toBe("a");
  });
});
