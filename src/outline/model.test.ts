import { describe, expect, it } from "vitest";

import { activeIndex, buildTree, headingKeys, visibleActive, type Heading, type OutlineEntry } from "./model";

const h = (level: 1 | 2 | 3, text: string): Heading => ({ level, text });

/** A compact `text(children)` rendering of a tree for readable assertions. */
function shape(entries: OutlineEntry[]): string {
  return entries
    .map((e) => (e.children.length ? `${e.text}(${shape(e.children)})` : e.text))
    .join(",");
}

describe("buildTree", () => {
  it("nests H2 under the preceding H1 and H3 under the preceding H2", () => {
    const tree = buildTree([h(1, "A"), h(2, "B"), h(3, "C"), h(2, "D"), h(1, "E"), h(2, "F")]);
    expect(shape(tree)).toBe("A(B(C),D),E(F)");
  });

  it("puts an H3 with no H2 above it under the preceding H1", () => {
    expect(shape(buildTree([h(1, "A"), h(3, "B"), h(2, "C")]))).toBe("A(B,C)");
  });

  it("does not attach an H3 to an H2 that belongs to an earlier H1", () => {
    expect(shape(buildTree([h(1, "A"), h(2, "B"), h(1, "C"), h(3, "D")]))).toBe("A(B),C(D)");
  });

  it("keeps leading H2/H3 headings with nothing above them at the top level", () => {
    expect(shape(buildTree([h(3, "x"), h(2, "y"), h(3, "z"), h(1, "A")]))).toBe("x,y(z),A");
  });

  it("keeps the document order index and level on each entry", () => {
    const [a] = buildTree([h(1, "A"), h(2, "B")]);
    expect(a).toMatchObject({ level: 1, index: 0 });
    expect(a.children[0]).toMatchObject({ level: 2, index: 1, text: "B" });
  });

  it("returns an empty tree for no headings", () => {
    expect(buildTree([])).toEqual([]);
  });
});

describe("headingKeys", () => {
  it("gives duplicate headings distinct, occurrence-numbered keys", () => {
    expect(headingKeys([h(2, "Notes"), h(3, "Notes"), h(2, "Notes"), h(2, "Other")])).toEqual([
      "2|Notes|0",
      "3|Notes|0",
      "2|Notes|1",
      "2|Other|0",
    ]);
  });

  it("buildTree uses the same keys, so duplicates are separate entries", () => {
    const tree = buildTree([h(1, "A"), h(2, "Notes"), h(1, "B"), h(2, "Notes")]);
    expect(tree[0].children[0].key).toBe("2|Notes|0");
    expect(tree[1].children[0].key).toBe("2|Notes|1");
  });
});

describe("activeIndex", () => {
  it("is 0 when no heading has reached the top (document at the top)", () => {
    expect(activeIndex([124, 400, 900], 100)).toBe(0);
  });

  it("is the last heading whose top is at or above the container top", () => {
    expect(activeIndex([-300, -20, 100, 400], 100)).toBe(2);
    expect(activeIndex([-300, -20, 140, 400], 100)).toBe(1);
  });

  it("tolerates a 1px rounding difference at the top edge", () => {
    expect(activeIndex([0, 101, 300], 100)).toBe(1);
    expect(activeIndex([0, 101.5, 300], 100)).toBe(0);
  });

  it("is the last heading when every heading has passed", () => {
    expect(activeIndex([-50, -40, -30], 0)).toBe(2);
  });

  it("is 0 for no headings", () => {
    expect(activeIndex([], 0)).toBe(0);
  });
});

describe("visibleActive", () => {
  const tree = buildTree([h(1, "A"), h(2, "B"), h(3, "C"), h(2, "D")]);
  const [A] = tree;
  const [B, D] = A.children;
  const [C] = B.children;

  it("is the active key when nothing above it is collapsed", () => {
    expect(visibleActive(tree, C.key, new Set())).toBe(C.key);
    expect(visibleActive(tree, C.key, new Set([D.key, C.key]))).toBe(C.key);
  });

  it("is the nearest visible ancestor when the active entry is hidden", () => {
    expect(visibleActive(tree, C.key, new Set([B.key]))).toBe(B.key);
    // A collapsed outer ancestor hides the inner one too.
    expect(visibleActive(tree, C.key, new Set([A.key, B.key]))).toBe(A.key);
  });

  it("is null for no active key or an unknown key", () => {
    expect(visibleActive(tree, null, new Set())).toBeNull();
    expect(visibleActive(tree, "9|nope|0", new Set())).toBeNull();
  });
});
