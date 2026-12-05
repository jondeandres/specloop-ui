// The command palette's fuzzy matcher (R13), ported from the prototype's `fz`:
// a query matches a string when its characters appear in order (a subsequence),
// case-insensitively. Kept pure so it is unit-tested directly and the palette
// just filters with it.

/** True when every character of `query` appears in order within `text`. */
export function fuzzyMatch(query: string, text: string): boolean {
  const q = query.toLowerCase();
  const s = text.toLowerCase();
  let i = 0;
  for (const ch of s) {
    if (ch === q[i]) i++;
  }
  return i === q.length;
}
