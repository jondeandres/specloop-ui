import { describe, expect, it } from "vitest";

import { fuzzyMatch } from "./fuzzy";

describe("fuzzyMatch (R13)", () => {
  it("matches a case-insensitive subsequence", () => {
    expect(fuzzyMatch("dark", "Theme: Dark")).toBe(true);
    expect(fuzzyMatch("tsk", "Tasks")).toBe(true);
    expect(fuzzyMatch("ps", "Plan · Spec")).toBe(true);
  });

  it("does not match when characters are out of order or missing", () => {
    expect(fuzzyMatch("krad", "Theme: Dark")).toBe(false);
    expect(fuzzyMatch("xyz", "Tasks")).toBe(false);
  });

  it("an empty query matches anything", () => {
    expect(fuzzyMatch("", "anything")).toBe(true);
  });
});
