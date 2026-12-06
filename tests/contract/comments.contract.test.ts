// Rust ↔ TS contract for the spec-comment fake backend (R3, task 019).
//
// The real `list_comments`/`add_comment`/`update_comment`/`delete_comment`
// return `Comment`/`Comment[]`/`Comment | null`/`bool` (generated from Rust).
// This checks the fake backend serves the same shapes and the same CRUD
// semantics the e2e relies on: add returns a comment with an id and the anchor
// echoed, update edits the body, delete removes and reports whether it did.

import { afterEach, expect, test } from "vitest";

import { handleCommand, resetFakeBackend } from "../e2e/fake-backend";
import type { Comment } from "../../src/ipc/types/Comment";

afterEach(() => resetFakeBackend());

function isComment(value: unknown): value is Comment {
  if (typeof value !== "object" || value === null) return false;
  const c = value as Record<string, unknown>;
  return (
    typeof c.id === "number" &&
    typeof c.quote === "string" &&
    typeof c.heading_path === "string" &&
    typeof c.offset === "number" &&
    typeof c.body === "string" &&
    typeof c.at === "string"
  );
}

function add(project: string, body: string): Comment {
  return handleCommand("add_comment", {
    project,
    quote: "a quoted span",
    headingPath: "R3 — Spec",
    offset: 42,
    body,
  }) as Comment;
}

test("list_comments is an empty array for a project with no comments", () => {
  const list = handleCommand("list_comments", { project: "/p" });
  expect(list).toEqual([]);
});

test("add_comment returns a Comment with an id and the anchor echoed", () => {
  const c = add("/p", "please clarify");
  expect(isComment(c)).toBe(true);
  expect(c.id).toBeGreaterThan(0);
  expect(c).toMatchObject({
    quote: "a quoted span",
    heading_path: "R3 — Spec",
    offset: 42,
    body: "please clarify",
  });

  const list = handleCommand("list_comments", { project: "/p" }) as Comment[];
  expect(list).toHaveLength(1);
  expect(list.every(isComment)).toBe(true);
});

test("comments are scoped per project and keep insertion order", () => {
  add("/a", "first");
  add("/a", "second");
  add("/b", "other");
  const a = handleCommand("list_comments", { project: "/a" }) as Comment[];
  expect(a.map((c) => c.body)).toEqual(["first", "second"]);
  expect((handleCommand("list_comments", { project: "/b" }) as Comment[])[0].body).toBe("other");
});

test("update_comment edits the body and leaves the anchor; unknown id is null", () => {
  const c = add("/p", "before");
  const updated = handleCommand("update_comment", { id: c.id, body: "after" }) as Comment | null;
  expect(isComment(updated)).toBe(true);
  expect(updated!.body).toBe("after");
  expect(updated!.quote).toBe(c.quote);
  expect(handleCommand("update_comment", { id: 9999, body: "x" })).toBeNull();
});

test("delete_comment removes and reports whether it did", () => {
  const c = add("/p", "doomed");
  expect(handleCommand("delete_comment", { id: c.id })).toBe(true);
  expect(handleCommand("list_comments", { project: "/p" })).toEqual([]);
  expect(handleCommand("delete_comment", { id: c.id })).toBe(false);
});
