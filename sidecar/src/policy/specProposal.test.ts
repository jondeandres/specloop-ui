import { describe, expect, test } from "vitest";

import { bashWritesSpec, computeAfter, targetsSpec } from "./specProposal.js";

describe("targetsSpec", () => {
  test("matches the workspace-relative and an absolute spec path", () => {
    expect(targetsSpec({ file_path: "docs/spec.md" })).toBe(true);
    expect(targetsSpec({ file_path: "/home/u/ws/docs/spec.md" })).toBe(true);
  });
  test("does not match other files or a missing path", () => {
    expect(targetsSpec({ file_path: "docs/design.md" })).toBe(false);
    expect(targetsSpec({ file_path: "docs/spec.md.bak" })).toBe(false);
    expect(targetsSpec({})).toBe(false);
  });
});

describe("bashWritesSpec", () => {
  test("detects redirections and in-place editors", () => {
    expect(bashWritesSpec({ command: "echo x >> docs/spec.md" })).toBe(true);
    expect(bashWritesSpec({ command: "cat tmp > docs/spec.md" })).toBe(true);
    expect(bashWritesSpec({ command: "echo x | tee docs/spec.md" })).toBe(true);
    expect(bashWritesSpec({ command: "perl -i -pe 's/a/b/' docs/spec.md" })).toBe(true);
  });
  test("leaves read-only spec commands alone and ignores other files", () => {
    expect(bashWritesSpec({ command: "grep foo docs/spec.md" })).toBe(false);
    expect(bashWritesSpec({ command: "echo x > docs/design.md" })).toBe(false);
  });
});

describe("computeAfter", () => {
  test("Edit replaces the first occurrence by default", () => {
    expect(computeAfter("Edit", "a a a", { old_string: "a", new_string: "b" })).toBe("b a a");
  });
  test("Edit with replace_all replaces every occurrence", () => {
    expect(computeAfter("Edit", "a a a", { old_string: "a", new_string: "b", replace_all: true })).toBe("b b b");
  });
  test("Edit with a missing old_string leaves the file unchanged", () => {
    expect(computeAfter("Edit", "abc", { old_string: "zzz", new_string: "b" })).toBe("abc");
  });
  test("Write returns the new content", () => {
    expect(computeAfter("Write", "old", { content: "new" })).toBe("new");
  });
  test("MultiEdit applies each edit in order, chaining the result", () => {
    const edits = [
      { old_string: "one", new_string: "1" },
      { old_string: "two", new_string: "2" },
    ];
    expect(computeAfter("MultiEdit", "one two three", { edits })).toBe("1 2 three");
  });
  test("MultiEdit with no edits leaves the file unchanged", () => {
    expect(computeAfter("MultiEdit", "unchanged", {})).toBe("unchanged");
  });
});
