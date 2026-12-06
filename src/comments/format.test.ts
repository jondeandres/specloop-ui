import { describe, expect, it } from "vitest";

import type { Comment } from "../ipc/types/Comment";
import { formatCommentsMessage } from "./format";

function comment(over: Partial<Comment>): Comment {
  return { id: 1, quote: "q", heading_path: "R1", offset: 0, body: "b", at: "t", ...over };
}

describe("formatCommentsMessage", () => {
  it("includes each comment's quote, section and text", () => {
    const msg = formatCommentsMessage([
      comment({ id: 1, quote: "appends an item", heading_path: "R1 — Add", body: "Does it dedupe?" }),
      comment({ id: 2, quote: "persists it", heading_path: "R2 — Done", body: "Where to?" }),
    ]);

    expect(msg).toContain('Quote: "appends an item"');
    expect(msg).toContain("Section: R1 — Add");
    expect(msg).toContain("Comment: Does it dedupe?");
    expect(msg).toContain('Quote: "persists it"');
    expect(msg).toContain("Section: R2 — Done");
    expect(msg).toContain("Comment: Where to?");
    // One message (a single string), the comments numbered within it.
    expect(msg).toMatch(/^1\./m);
    expect(msg).toMatch(/^2\./m);
    expect(msg).toContain("2 comments");
  });

  it("uses singular wording for one comment", () => {
    const msg = formatCommentsMessage([comment({ quote: "x", body: "note" })]);
    expect(msg).toContain("a comment on the spec");
    expect(msg).not.toContain("comments on the spec");
  });

  it("falls back to 'spec' when a comment has no heading", () => {
    const msg = formatCommentsMessage([comment({ heading_path: "", quote: "x", body: "note" })]);
    expect(msg).toContain("Section: spec");
  });

  it("marks an empty comment body rather than sending a blank line", () => {
    const msg = formatCommentsMessage([comment({ body: "   ", quote: "x", heading_path: "R1" })]);
    expect(msg).toContain("Comment: (no comment text)");
  });
});
