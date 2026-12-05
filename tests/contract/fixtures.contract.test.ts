// Rust ↔ TS contract for the e2e fake backend (ADR-005, design.md §Testing).
//
// The fake backend serves the JSON snapshots the Rust reader emits for each
// on-disk fixture (src/ipc/fixtures.ts imports them). `pnpm test:rust` regenerates
// those snapshots before this runs in `pnpm test:all`, so:
//   - the fake backend provably matches the real reader (no drift), and
//   - any reader/model/fixture change shows up as a `git diff` in the snapshots.
// On top of that this test checks each fixture's summary against hand-computed
// expectations (task 003, acceptance criterion 1).

import { expect, test, describe } from "vitest";

import { FIXTURE_WORKSPACES, fixturePath, handleCommand } from "../e2e/fake-backend";
import { FIXTURE_WORKSPACE_DATA } from "../../src/ipc/fixtures";

test("the fake backend serves exactly the reader's snapshot for each fixture", () => {
  // `read_workspace(path)` matches the real Rust command: the fake backend
  // resolves the folder path to its fixture snapshot.
  for (const name of FIXTURE_WORKSPACES) {
    const served = handleCommand("read_workspace", { path: fixturePath(name) });
    expect(served, name).toEqual(FIXTURE_WORKSPACE_DATA[name]);
  }
});

test("read_workspace throws for a path with no fixture", () => {
  expect(() => handleCommand("read_workspace", { path: "/nope" })).toThrow(
    /no workspace fixture for path/,
  );
});

// Hand-computed summary expectations, one per fixture. These are independent of
// the reader: they encode what the summary *should* be, so a wrong reader that
// still round-trips through the snapshot is caught here.
describe("summary matches hand-computed expectations", () => {
  test("empty: no tasks, no signal", () => {
    const s = FIXTURE_WORKSPACE_DATA.empty.summary;
    expect(s.done).toBe(0);
    expect(s.total).toBe(0);
    expect(s.current_task).toBeNull();
    expect(s.last_signal).toBeNull();
    expect(s.open_questions).toEqual([]);
    expect(s.unsynced_changes).toBe(0);
    expect(s.pull_requests).toEqual([]);
  });

  test("spec-only: spec present, no tasks", () => {
    const ws = FIXTURE_WORKSPACE_DATA["spec-only"];
    expect(ws.spec_markdown).toContain("Todo CLI");
    expect(ws.tasks).toHaveLength(0);
    expect(ws.summary.total).toBe(0);
    expect(ws.summary.last_signal).toBeNull();
  });

  test("in-progress: 1 done of 2, CONTINUE", () => {
    const s = FIXTURE_WORKSPACE_DATA["in-progress"].summary;
    expect(s.counts).toMatchObject({ todo: 1, done: 1 });
    expect(s.done).toBe(1);
    expect(s.total).toBe(2);
    expect(s.last_signal).toBe("CONTINUE");
    expect(s.current_task).toBeNull();
    expect(s.open_questions).toEqual([]);
  });

  test("blocked: 1 blocked, open question surfaced", () => {
    const s = FIXTURE_WORKSPACE_DATA.blocked.summary;
    expect(s.counts.blocked).toBe(1);
    expect(s.done).toBe(1);
    expect(s.total).toBe(2);
    expect(s.last_signal).toBe("BLOCKED");
    expect(s.open_questions).toHaveLength(1);
    expect(s.open_questions[0].id).toBe("Q001");
    expect(s.open_questions[0].recommendation).toBe("no-op");
  });

  test("done: all done, one PR, DONE", () => {
    const s = FIXTURE_WORKSPACE_DATA.done.summary;
    expect(s.counts.done).toBe(2);
    expect(s.done).toBe(2);
    expect(s.total).toBe(2);
    expect(s.last_signal).toBe("DONE");
    expect(s.pull_requests).toHaveLength(1);
    expect(s.pull_requests[0].url).toContain("todo-cli/pull/1");
  });
});
