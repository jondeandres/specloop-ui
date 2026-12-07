// Pure outline model (R1, design "outline model"). The headings come from the
// rendered article (ADR-001); these functions turn them into the nested rail
// tree, pick the active entry from heading positions (ADR-002) and map it to the
// nearest entry that is visible given the collapsed set.

export type HeadingLevel = 1 | 2 | 3;

export interface Heading {
  level: HeadingLevel;
  text: string;
}

export interface OutlineEntry {
  /** `level|text|occurrence`: distinct for duplicates, stable across re-renders. */
  key: string;
  level: HeadingLevel;
  text: string;
  /** Position of the heading in document order (index into the input list). */
  index: number;
  children: OutlineEntry[];
}

/** The stable key of every heading, in document order. */
export function headingKeys(headings: Heading[]): string[] {
  const seen = new Map<string, number>();
  return headings.map((h) => {
    const base = `${h.level}|${h.text}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return `${base}|${n}`;
  });
}

/**
 * Nest headings by level: an H2 goes under the preceding H1, an H3 under the
 * preceding H2 — or the preceding H1 when no H2 came after it. Leading H2/H3
 * headings with nothing above them are top-level entries.
 */
export function buildTree(headings: Heading[]): OutlineEntry[] {
  const keys = headingKeys(headings);
  const roots: OutlineEntry[] = [];
  const stack: OutlineEntry[] = [];
  headings.forEach((h, index) => {
    const entry: OutlineEntry = { key: keys[index], level: h.level, text: h.text, index, children: [] };
    while (stack.length > 0 && stack[stack.length - 1].level >= h.level) stack.pop();
    if (stack.length === 0) roots.push(entry);
    else stack[stack.length - 1].children.push(entry);
    stack.push(entry);
  });
  return roots;
}

/**
 * The index of the last heading whose top has reached the container's top
 * (`top <= containerTop + tolerance`), or 0 when none has (document at the top).
 */
export function activeIndex(headingTops: number[], containerTop: number, tolerance = 1): number {
  let active = 0;
  for (let i = 0; i < headingTops.length; i++) {
    if (headingTops[i] <= containerTop + tolerance) active = i;
  }
  return active;
}

/**
 * The entry to highlight for `activeKey`: the key itself when it is shown, else
 * its outermost collapsed ancestor (the nearest ancestor still visible in the rail).
 */
export function visibleActive(
  tree: OutlineEntry[],
  activeKey: string | null,
  collapsed: ReadonlySet<string>,
): string | null {
  if (activeKey === null) return null;
  const path = pathTo(tree, activeKey);
  if (!path) return null;
  for (const entry of path.slice(0, -1)) {
    if (collapsed.has(entry.key)) return entry.key;
  }
  return activeKey;
}

function pathTo(entries: OutlineEntry[], key: string): OutlineEntry[] | null {
  for (const entry of entries) {
    if (entry.key === key) return [entry];
    const sub = pathTo(entry.children, key);
    if (sub) return [entry, ...sub];
  }
  return null;
}
