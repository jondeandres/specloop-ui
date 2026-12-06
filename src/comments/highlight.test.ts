import { beforeEach, describe, expect, it } from "vitest";

import { clearMarks, decorate, docText, selectionOffsets } from "./highlight";

// happy-dom provides document/Selection/Range/TreeWalker, so these DOM helpers
// are testable without a browser.

function build(html: string): HTMLElement {
  const container = document.createElement("div");
  container.innerHTML = html;
  document.body.appendChild(container);
  return container;
}

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("docText", () => {
  it("is the container's concatenated text", () => {
    const c = build("<p>Hello <strong>bold</strong> world</p><p>next</p>");
    expect(docText(c)).toBe("Hello bold worldnext");
  });
});

describe("selectionOffsets", () => {
  it("maps a selection inside one text node to plain-text offsets", () => {
    const c = build("<p>The user reads the spec.</p>");
    const textNode = c.querySelector("p")!.firstChild as Text;
    const range = document.createRange();
    const quote = "reads the spec";
    const start = textNode.textContent!.indexOf(quote);
    range.setStart(textNode, start);
    range.setEnd(textNode, start + quote.length);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);

    const off = selectionOffsets(c, sel)!;
    expect(docText(c).slice(off.start, off.end)).toBe(quote);
  });

  it("returns null for a collapsed selection", () => {
    const c = build("<p>text</p>");
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    const range = document.createRange();
    const t = c.querySelector("p")!.firstChild as Text;
    range.setStart(t, 2);
    range.setEnd(t, 2);
    sel.addRange(range);
    expect(selectionOffsets(c, sel)).toBeNull();
  });
});

describe("decorate / clearMarks", () => {
  it("wraps a span in a <mark> carrying its comment id and leaves text intact", () => {
    const c = build("<p>The user reads the spec here.</p>");
    const text = docText(c);
    const quote = "reads the spec";
    const start = text.indexOf(quote);
    decorate(c, [{ id: 7, start, end: start + quote.length }], null);

    const mark = c.querySelector("mark[data-comment-id]")!;
    expect(mark).not.toBeNull();
    expect(mark.getAttribute("data-comment-id")).toBe("7");
    expect(mark.textContent).toBe(quote);
    // The visible document text is unchanged by decorating.
    expect(docText(c)).toBe(text);
  });

  it("marks the active span with the `on` class", () => {
    const c = build("<p>alpha beta gamma</p>");
    const text = docText(c);
    decorate(
      c,
      [
        { id: 1, start: text.indexOf("alpha"), end: text.indexOf("alpha") + 5 },
        { id: 2, start: text.indexOf("gamma"), end: text.indexOf("gamma") + 5 },
      ],
      2,
    );
    expect(c.querySelector('mark[data-comment-id="1"]')!.classList.contains("on")).toBe(false);
    expect(c.querySelector('mark[data-comment-id="2"]')!.classList.contains("on")).toBe(true);
  });

  it("clearMarks restores the original text", () => {
    const c = build("<p>alpha beta gamma</p>");
    const before = docText(c);
    decorate(c, [{ id: 1, start: 0, end: 5 }], null);
    expect(c.querySelector("mark")).not.toBeNull();
    clearMarks(c);
    expect(c.querySelector("mark")).toBeNull();
    expect(docText(c)).toBe(before);
  });
});
