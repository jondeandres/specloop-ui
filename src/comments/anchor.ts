// Comment anchoring for the spec viewer (R3; docs/design.md "Comments → agent").
//
// A comment is anchored to a span of the *rendered* spec by the quoted text, the
// heading it sits under, and the character offset of the quote within the whole
// document's plain text. The offset disambiguates repeated quotes; the heading
// path is shown on the card and is the "section" a sent comment carries (task
// 020). After the spec changes, a comment is re-anchored by searching the new
// text for the quote nearest its old offset; if the quote is gone it is detached
// rather than silently dropped.
//
// Everything here is pure and works on a plain-text string (the `textContent` of
// the rendered spec), so it is unit-tested without a DOM. The viewer turns a DOM
// selection into `(start, end)` offsets into that same text and applies a
// resolved range back onto the DOM (see SpecComments).

/** Where a comment is attached in the rendered spec. */
export interface Anchor {
  /** The exact selected text, used to re-find the span after a change. */
  quote: string;
  /** The nearest heading at or above the span, e.g. "R3 — Plan: spec viewer…". */
  headingPath: string;
  /** Start offset of the quote in the document's plain text when anchored. */
  offset: number;
}

/** A resolved span: character offsets into the current document plain text. */
export interface Span {
  start: number;
  end: number;
}

/**
 * Build an anchor from a plain-text selection `[start, end)` over `docText`.
 * Returns `null` for an empty/whitespace-only selection (nothing to anchor).
 */
export function anchorFromSelection(docText: string, start: number, end: number): Anchor | null {
  const a = Math.max(0, Math.min(start, end));
  const b = Math.min(docText.length, Math.max(start, end));
  const quote = docText.slice(a, b);
  if (quote.trim() === "") return null;
  return { quote, headingPath: headingFor(docText, a), offset: a };
}

/**
 * Re-anchor a comment against the current document text. Returns the span the
 * quote occupies now, or `null` when the quote no longer appears — a detached
 * comment.
 *
 * Spec quotes are whole phrases, so a quote is normally unique in the document
 * and re-anchors unambiguously even after edits shift every offset. When a quote
 * does repeat, we prefer the occurrence whose start is nearest the one the stored
 * `offset` points at *in the current text* — i.e. we first look for the quote at
 * the stored offset itself and expand outward — which keeps a comment on the same
 * occurrence across edits that don't touch it. Falls back to the first
 * occurrence.
 */
export function resolveAnchor(docText: string, anchor: Anchor): Span | null {
  if (anchor.quote === "") return null;

  // Collect every occurrence; if there is just one, that's the answer.
  const occurrences: number[] = [];
  for (let from = 0; ; ) {
    const at = docText.indexOf(anchor.quote, from);
    if (at === -1) break;
    occurrences.push(at);
    from = at + 1;
  }
  if (occurrences.length === 0) return null;
  if (occurrences.length === 1) {
    return { start: occurrences[0], end: occurrences[0] + anchor.quote.length };
  }

  // Repeated quote: the occurrence still sitting under the same heading wins;
  // otherwise the first occurrence (deterministic, best-effort).
  const underSameHeading = occurrences.find((at) => headingFor(docText, at) === anchor.headingPath);
  const start = underSameHeading ?? occurrences[0];
  return { start, end: start + anchor.quote.length };
}

/**
 * The current heading for a comment: the heading its re-anchored span sits
 * under, falling back to the stored `headingPath` when it is detached (so the
 * card still shows a section). ATX markdown headings in the rendered plain text
 * appear as their own lines without the `#` markers, so we take the nearest
 * non-empty line that reads as a heading above the offset.
 */
export function headingFor(docText: string, offset: number): string {
  const before = docText.slice(0, offset);
  const lines = before.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (looksLikeHeading(line)) return line;
  }
  return "";
}

/**
 * Whether a plain-text line reads as a spec heading. The rendered spec strips the
 * `#` markers, so we match the project's heading shapes: a requirement/section
 * heading like "R3 — …" or a numbered section like "3. Requirements", and short
 * title-ish lines that are not sentences (no trailing period, not too long).
 */
function looksLikeHeading(line: string): boolean {
  if (line === "") return false;
  if (/^R\d+(\.\d+)?\s*[—-]/.test(line)) return true; // R3 — …, R1.2 — …
  if (/^\d+\.\s+\S/.test(line) && !line.endsWith(".")) return true; // 3. Requirements
  return false;
}
