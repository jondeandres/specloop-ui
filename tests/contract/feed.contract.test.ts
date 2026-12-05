// Rust ↔ TS contract for the activity-feed fake backend (R8, task 029).
//
// The real `list_feed` returns `FeedEntry[]` (generated from Rust). This checks
// the fake backend serves the same shape and that an empty feed is an empty
// array — the UI reads it on open and expects a list even before any run.

import { afterEach, expect, test } from "vitest";

import { handleCommand, resetFakeBackend, seedFeed } from "../e2e/fake-backend";
import type { FeedEntry } from "../../src/ipc/types/FeedEntry";

afterEach(() => resetFakeBackend());

function isFeedEntry(value: unknown): value is FeedEntry {
  if (typeof value !== "object" || value === null) return false;
  const e = value as Record<string, unknown>;
  return (
    typeof e.id === "number" &&
    typeof e.run_seq === "number" &&
    typeof e.iteration === "number" &&
    typeof e.task === "string" &&
    typeof e.kind === "string" &&
    typeof e.text === "string" &&
    (e.detail === null || typeof e.detail === "string") &&
    typeof e.at === "string"
  );
}

test("list_feed returns an empty array for a project with no feed", () => {
  const feed = handleCommand("list_feed", { project: "/ws/none" });
  expect(Array.isArray(feed)).toBe(true);
  expect(feed).toHaveLength(0);
});

test("list_feed returns the stored FeedEntry rows (shape + persistence)", () => {
  const project = "/ws/feed";
  seedFeed(project, [
    { id: 1, run_seq: 1, iteration: 1, task: "010", kind: "edit", text: "Edited `a.rs`", detail: null, at: "2026-12-05T14:01" },
    { id: 2, run_seq: 1, iteration: 1, task: "010", kind: "validator", text: "Validator: PASS", detail: "VERDICT: PASS", at: "2026-12-05T14:02" },
  ]);

  const feed = handleCommand("list_feed", { project }) as unknown[];
  expect(feed.length).toBe(2);
  expect(feed.every(isFeedEntry)).toBe(true);
  const entries = feed as FeedEntry[];
  expect(entries[0].task).toBe("010");
  expect(entries.find((e) => e.kind === "validator")?.detail).toBe("VERDICT: PASS");
});
