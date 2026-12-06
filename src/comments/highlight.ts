// Mapping between a rendered-spec DOM and the plain-text offsets the anchoring
// works in (R3). The anchor module (`anchor.ts`) reasons about the document's
// plain text; these helpers bridge that to the DOM react-markdown produces:
//
//   - `textOffsets` reads the document text and a selection's offsets into it,
//   - `decorate` wraps resolved spans in `<mark data-comment-id>` elements and
//     `clearMarks` removes them (so the next render re-decorates cleanly).
//
// The document text used everywhere is the container's `textContent`, so the
// offsets the viewer stores line up with what `anchor.ts` re-anchors against.

const MARK_ATTR = "data-comment-id";

/** The container's plain text — the string anchoring offsets index into. */
export function docText(container: HTMLElement): string {
  return container.textContent ?? "";
}

/**
 * The plain-text offsets of the current selection within `container`, or `null`
 * when there is no (collapsed/outside) selection. Offsets index into
 * `docText(container)`.
 */
export function selectionOffsets(
  container: HTMLElement,
  selection: Selection | null,
): { start: number; end: number } | null {
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  if (!container.contains(range.startContainer) || !container.contains(range.endContainer)) {
    return null;
  }
  const start = offsetOf(container, range.startContainer, range.startOffset);
  const end = offsetOf(container, range.endContainer, range.endOffset);
  if (start === null || end === null) return null;
  return { start: Math.min(start, end), end: Math.max(start, end) };
}

/** Walk text nodes in order, summing lengths until `node`, then add `nodeOffset`. */
function offsetOf(container: HTMLElement, node: Node, nodeOffset: number): number | null {
  // A selection endpoint on an element node means "before its nodeOffset-th
  // child"; sum the text of the children before it.
  if (node.nodeType === Node.ELEMENT_NODE) {
    let total = textBefore(container, node);
    for (let i = 0; i < nodeOffset && i < node.childNodes.length; i++) {
      total += (node.childNodes[i].textContent ?? "").length;
    }
    return total;
  }
  if (node.nodeType === Node.TEXT_NODE) {
    return textBefore(container, node) + nodeOffset;
  }
  return null;
}

/** The length of all text that precedes `node` in document order within `container`. */
function textBefore(container: HTMLElement, node: Node): number {
  const walker = container.ownerDocument.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let total = 0;
  let current = walker.nextNode();
  while (current) {
    if (current === node) return total;
    // A text node nested inside `node` also counts as "before the endpoint".
    if (node.contains(current)) return total;
    total += (current.textContent ?? "").length;
    current = walker.nextNode();
  }
  return total;
}

/** Remove every `<mark>` this module added, merging their text back in place. */
export function clearMarks(container: HTMLElement): void {
  const marks = Array.from(container.querySelectorAll(`mark[${MARK_ATTR}]`));
  for (const mark of marks) {
    const parent = mark.parentNode;
    if (!parent) continue;
    while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
    parent.removeChild(mark);
    parent.normalize();
  }
}

/**
 * Wrap each span in a `<mark data-comment-id="id">`, marking the `activeId` one
 * with the `on` class (prototype S3). Spans are applied back-to-front so earlier
 * offsets stay valid as the DOM is split. A span that cannot be mapped to text
 * nodes (e.g. it crosses no text) is skipped; it will read as detached upstream.
 */
export function decorate(
  container: HTMLElement,
  spans: Array<{ id: number; start: number; end: number }>,
  activeId: number | null,
): void {
  clearMarks(container);
  // Apply from the end so wrapping one span does not shift the others' offsets.
  const ordered = [...spans].sort((a, b) => b.start - a.start);
  for (const span of ordered) {
    wrapRange(container, span.start, span.end, span.id, span.id === activeId);
  }
}

/** Wrap the `[start, end)` plain-text range in a single `<mark>`. */
function wrapRange(
  container: HTMLElement,
  start: number,
  end: number,
  id: number,
  active: boolean,
): void {
  const startPos = locate(container, start);
  const endPos = locate(container, end);
  if (!startPos || !endPos) return;

  const range = container.ownerDocument.createRange();
  range.setStart(startPos.node, startPos.offset);
  range.setEnd(endPos.node, endPos.offset);

  const mark = container.ownerDocument.createElement("mark");
  mark.setAttribute(MARK_ATTR, String(id));
  mark.setAttribute("data-testid", "spec-mark");
  mark.setAttribute("role", "button");
  mark.setAttribute("tabindex", "0");
  if (active) mark.classList.add("on");
  try {
    // surroundContents throws if the range splits a non-text boundary; for a
    // span inside one text run (the common case for a user text selection) it
    // succeeds. extractContents + insert handles ranges spanning nodes.
    range.surroundContents(mark);
  } catch {
    const contents = range.extractContents();
    mark.appendChild(contents);
    range.insertNode(mark);
  }
}

/** Find the text node + in-node offset for a plain-text `offset` in `container`. */
function locate(container: HTMLElement, offset: number): { node: Text; offset: number } | null {
  const walker = container.ownerDocument.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let total = 0;
  let current = walker.nextNode() as Text | null;
  let last: Text | null = null;
  while (current) {
    const len = current.textContent?.length ?? 0;
    if (offset <= total + len) {
      return { node: current, offset: offset - total };
    }
    total += len;
    last = current;
    current = walker.nextNode() as Text | null;
  }
  // An offset at the very end lands at the end of the last text node.
  if (last && offset === total) return { node: last, offset: last.textContent?.length ?? 0 };
  return null;
}
