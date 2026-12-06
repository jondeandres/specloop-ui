import { describe, expect, it } from "vitest";

import { anchorFromSelection, headingFor, resolveAnchor } from "./anchor";

// A plain-text stand-in for a rendered spec: headings on their own lines (the
// `#` markers are stripped in the rendered text) followed by body lines.
const DOC = [
  "Specloop UI — Specification",
  "3. Requirements",
  "R1 — Project management",
  "The app opens on the home screen and lists every project.",
  "R3 — Plan: spec viewer with comments",
  "The user reads the spec and comments on parts of it.",
  "The user can select any text span and attach a comment to it.",
].join("\n");

describe("anchorFromSelection", () => {
  it("captures the quote, its offset and the heading it sits under", () => {
    const quote = "comments on parts of it";
    const start = DOC.indexOf(quote);
    const anchor = anchorFromSelection(DOC, start, start + quote.length);
    expect(anchor).not.toBeNull();
    expect(anchor!.quote).toBe(quote);
    expect(anchor!.offset).toBe(start);
    expect(anchor!.headingPath).toBe("R3 — Plan: spec viewer with comments");
  });

  it("normalises a reversed selection and rejects an empty one", () => {
    const quote = "home screen";
    const start = DOC.indexOf(quote);
    // end < start is normalised.
    const anchor = anchorFromSelection(DOC, start + quote.length, start);
    expect(anchor!.quote).toBe(quote);
    expect(anchorFromSelection(DOC, 5, 5)).toBeNull();
    expect(anchorFromSelection(DOC, 0, 0)).toBeNull();
  });
});

describe("resolveAnchor", () => {
  it("finds the quote's current span in an unchanged document", () => {
    const quote = "attach a comment";
    const start = DOC.indexOf(quote);
    const anchor = anchorFromSelection(DOC, start, start + quote.length)!;
    const span = resolveAnchor(DOC, anchor);
    expect(span).toEqual({ start, end: start + quote.length });
  });

  it("re-anchors a unique quote even when a change shifts every offset", () => {
    const quote = "comments on parts of it";
    const start = DOC.indexOf(quote);
    const anchor = anchorFromSelection(DOC, start, start + quote.length)!;
    // A change inserts text before the span, shifting it right.
    const changed = "PREFACE added.\n" + DOC;
    const span = resolveAnchor(changed, anchor);
    expect(span).not.toBeNull();
    expect(changed.slice(span!.start, span!.end)).toBe(quote);
    expect(span!.start).toBe(start + "PREFACE added.\n".length);
  });

  it("keeps a repeated quote on the occurrence under its stored heading", () => {
    // "comment on it" appears under two different headings.
    const doc = [
      "R1 — Project management",
      "The user can comment on it here.",
      "R3 — Plan: spec viewer with comments",
      "The user can comment on it there.",
    ].join("\n");
    const underR3 = doc.lastIndexOf("comment on it");
    const anchor = anchorFromSelection(doc, underR3, underR3 + "comment on it".length)!;
    expect(anchor.headingPath).toBe("R3 — Plan: spec viewer with comments");

    const span = resolveAnchor(doc, anchor)!;
    expect(headingFor(doc, span.start)).toBe("R3 — Plan: spec viewer with comments");
    expect(span.start).toBe(underR3);
  });

  it("returns null (detached) when the quoted text no longer exists", () => {
    const quote = "the loop runs every ten minutes";
    const anchor: ReturnType<typeof anchorFromSelection> = {
      quote,
      headingPath: "R7 — Implementation: run control",
      offset: 500,
    };
    expect(resolveAnchor(DOC, anchor!)).toBeNull();
  });
});

describe("headingFor", () => {
  it("returns the nearest heading above the offset", () => {
    const at = DOC.indexOf("The user reads the spec");
    expect(headingFor(DOC, at)).toBe("R3 — Plan: spec viewer with comments");
  });

  it("recognises a numbered section heading", () => {
    const at = DOC.indexOf("R1 — Project management");
    expect(headingFor(DOC, at)).toBe("3. Requirements");
  });

  it("returns an empty string before any heading", () => {
    expect(headingFor(DOC, 3)).toBe("");
  });
});
