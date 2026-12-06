// Fixture workspace payloads served by the e2e fake backend (ADR-005).
//
// These are the real Rust reader's output for each on-disk fixture, exported as
// JSON snapshots by the `export_fixture_snapshots` cargo test (it runs as part of
// `pnpm test:rust`, so `pnpm test:all` always regenerates them first). Importing
// the snapshots here means the fake backend serves exactly what the real reader
// produces: it cannot drift. If the Rust model or a fixture changes, the snapshot
// changes, and `git diff tests/fixtures/snapshots` flags it — the same staleness
// signal as the generated types. The contract test (tests/contract) asserts the
// fake backend returns these and that each summary matches hand-computed values.

import type { Workspace } from "./types/Workspace";
import type { FixtureWorkspace } from "../../tests/e2e/fake-backend";

import empty from "../../tests/fixtures/snapshots/empty.json";
import specOnly from "../../tests/fixtures/snapshots/spec-only.json";
import inProgress from "../../tests/fixtures/snapshots/in-progress.json";
import blocked from "../../tests/fixtures/snapshots/blocked.json";
import done from "../../tests/fixtures/snapshots/done.json";
import tasksRich from "../../tests/fixtures/snapshots/tasks-rich.json";

// JSON imports widen string-literal enum fields (status, last_signal) to
// `string`, so the snapshots are asserted as `Workspace` at this single boundary.
// The real value-level guard is the contract test's deep-equal of the fake
// backend's response against these snapshots (tests/contract).
export const FIXTURE_WORKSPACE_DATA: Record<FixtureWorkspace, Workspace> = {
  empty: empty as Workspace,
  "spec-only": specOnly as Workspace,
  "in-progress": inProgress as Workspace,
  blocked: blocked as Workspace,
  done: done as Workspace,
  "tasks-rich": tasksRich as Workspace,
};
