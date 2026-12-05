import { expect, test, type Page } from "@playwright/test";

import { expectNoSeriousA11yIssues } from "./axe";
import { fixturePath, type FixtureWorkspace } from "./fixture-paths";

// R8 (task 029) — the current-task strip + condensed activity feed (prototype
// S7b), driven against the fake backend (ADR-005). The fake streams a scripted
// `run-*` sequence on `start_run` that includes `feed` steps (mirroring the
// sidecar's event condenser) and persists each entry, so a reload re-reads them
// (the UI-layer analogue of surviving an app restart). These exercise the
// current-task strip, the task-grouped feed with expandable detail, that raw
// output/thinking never appear, persistence after the run and after reload, and
// a11y in both themes.

type FeedEntry = {
  id?: number;
  run_seq?: number;
  iteration: number;
  task: string;
  kind: string;
  text: string;
  detail: string | null;
  at?: string;
};
type RunStep =
  | { kind: "started" }
  | { kind: "iteration"; iteration: number }
  | { kind: "iteration-end"; iteration: number; signal: string; reason: string }
  | { kind: "feed"; entry: Omit<FeedEntry, "id" | "run_seq" | "at"> }
  | { kind: "wait-for-stop"; stoppedReason: string }
  | { kind: "ended"; reason: string };

type FakeControls = {
  resetFakeBackend: () => void;
  setNextFolderPick: (path: string | null) => void;
  setNextRun: (steps: RunStep[]) => void;
  seedFeed: (project: string, entries: FeedEntry[]) => void;
};

function fake(page: Page) {
  return {
    reset: () =>
      page.evaluate(() =>
        (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend.resetFakeBackend(),
      ),
    setNextFolderPick: (p: string) =>
      page.evaluate(
        (path) => (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend.setNextFolderPick(path),
        p,
      ),
    setNextRun: (steps: RunStep[]) =>
      page.evaluate(
        (s) => (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend.setNextRun(s),
        steps,
      ),
    seedFeed: (project: string, entries: FeedEntry[]) =>
      page.evaluate(
        ([proj, e]) =>
          (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend.seedFeed(
            proj as string,
            e as FeedEntry[],
          ),
        [project, entries] as [string, FeedEntry[]],
      ),
  };
}

async function waitForFakeBackend(page: Page): Promise<void> {
  await page.waitForFunction(() => Boolean((window as unknown as { __fakeBackend?: unknown }).__fakeBackend));
}

/** Open a fixture project and land on its Implementation section. */
async function openImpl(page: Page, fixture: FixtureWorkspace): Promise<void> {
  await fake(page).setNextFolderPick(fixturePath(fixture));
  await page.getByRole("button", { name: "Open project" }).first().click();
  await page.getByTestId("section-tab-impl").click();
}

/** A scripted run over task 001 that edits, tests, validates and commits (S7b). */
const RUN_001: RunStep[] = [
  { kind: "started" },
  { kind: "iteration", iteration: 1 },
  { kind: "feed", entry: { iteration: 1, task: "001", kind: "say", text: "Starting 001: storage first.", detail: "Full assistant text kept as detail." } },
  { kind: "feed", entry: { iteration: 1, task: "001", kind: "edit", text: "Edited `src/store.ts`", detail: null } },
  { kind: "feed", entry: { iteration: 1, task: "001", kind: "run", text: "Ran pnpm test: 42 passed", detail: null } },
  { kind: "feed", entry: { iteration: 1, task: "001", kind: "validator", text: "Validator: PASS", detail: "VERDICT: PASS" } },
  { kind: "feed", entry: { iteration: 1, task: "001", kind: "commit", text: "Committed [T001]", detail: null } },
  { kind: "iteration-end", iteration: 1, signal: "DONE", reason: "all tasks done" },
  { kind: "ended", reason: "all tasks done" },
];

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await waitForFakeBackend(page);
  await fake(page).reset();
});

test("[T029] current-task strip and a task-grouped feed with expandable detail", async ({ page }) => {
  await fake(page).setNextRun(RUN_001);
  await openImpl(page, "in-progress");

  await page.getByTestId("loop-resume").click();

  // The current-task strip shows the mono id and the task title (from the workspace).
  const current = page.getByTestId("current-task");
  await expect(current).toBeVisible();
  await expect(current).toContainText("001");
  await expect(current).toContainText(/Add and list todos/i);

  // The feed lists the main actions as short lines (ADR-004), grouped under 001.
  const feed = page.getByTestId("activity-feed");
  await expect(feed).toContainText("Edited");
  await expect(feed).toContainText("Ran pnpm test: 42 passed");
  await expect(feed).toContainText("Validator: PASS");
  await expect(feed).toContainText("Committed [T001]");

  // Each entry is a feed-entry; one has a detail that expands.
  const entries = page.getByTestId("feed-entry");
  await expect(entries).not.toHaveCount(0);
  const validator = entries.filter({ hasText: "Validator: PASS" });
  // Detail is hidden until expanded (details/summary).
  await expect(validator.getByText("VERDICT: PASS")).toBeHidden();
  await validator.getByText("Validator: PASS").click();
  await expect(validator.getByText("VERDICT: PASS")).toBeVisible();
});

test("[T029] raw output and thinking never appear in the feed", async ({ page }) => {
  // The condenser drops thinking and raw tool output; the fake only ever streams
  // condensed entries, so asserting the feed holds exactly the condensed lines
  // (and no file contents) guards the UI never renders anything else.
  await fake(page).setNextRun(RUN_001);
  await openImpl(page, "in-progress");
  await page.getByTestId("loop-resume").click();

  const feed = page.getByTestId("activity-feed");
  await expect(feed).toContainText("Edited `src/store.ts`");
  // No file contents or raw test output leaked into the feed.
  await expect(feed).not.toContainText("export const");
  await expect(feed).not.toContainText("thinking");
});

test("[T029] the feed is grouped by task; earlier groups collapse to a summary", async ({ page }) => {
  // Two tasks in one run: 001 (done) then 002 starts. The earlier group collapses
  // to its entry count; the current group stays open.
  await fake(page).setNextRun([
    { kind: "started" },
    { kind: "feed", entry: { iteration: 1, task: "001", kind: "edit", text: "Edited `a.ts`", detail: null } },
    { kind: "feed", entry: { iteration: 1, task: "001", kind: "commit", text: "Committed [T001]", detail: null } },
    { kind: "feed", entry: { iteration: 2, task: "002", kind: "say", text: "Starting 002: complete a todo.", detail: null } },
    { kind: "feed", entry: { iteration: 2, task: "002", kind: "edit", text: "Edited `b.ts`", detail: null } },
    { kind: "wait-for-stop", stoppedReason: "stopped" },
  ]);
  await openImpl(page, "in-progress");
  await page.getByTestId("loop-resume").click();

  const groups = page.getByTestId("feed-group");
  await expect(groups).toHaveCount(2);
  // The earlier group (001) is collapsed and shows an entry-count summary.
  const first = groups.filter({ hasText: "001" }).first();
  await expect(first).toContainText(/2 entries/);
  // The current group (002) is expanded: its entries are visible.
  await expect(page.getByTestId("activity-feed")).toContainText("Edited `b.ts`");
  // The current task strip followed the run to 002.
  await expect(page.getByTestId("current-task")).toContainText("002");
});

test("[T029] the feed persists after the run and after a reload", async ({ page }) => {
  await fake(page).setNextRun(RUN_001);
  await openImpl(page, "in-progress");
  await page.getByTestId("loop-resume").click();

  // After the run ends, the feed is still there.
  await expect(page.getByTestId("loop-stopped")).toBeVisible();
  await expect(page.getByTestId("activity-feed")).toContainText("Committed [T001]");

  // Reload: the persisted feed is re-read (restart analogue) without re-running.
  await page.reload();
  await waitForFakeBackend(page);
  await openImpl(page, "in-progress");
  await expect(page.getByTestId("activity-feed")).toContainText("Committed [T001]");
  await expect(page.getByTestId("activity-feed")).toContainText("Validator: PASS");
});

test("[T029] a11y: current task + feed have no serious issues (light and dark)", async ({ page }) => {
  // Seed a persisted feed so the strip + feed render without needing a live run.
  const project = fixturePath("in-progress");
  await fake(page).seedFeed(project, [
    { id: 1, run_seq: 1, iteration: 1, task: "001", kind: "edit", text: "Edited `src/store.ts`", detail: null, at: "2026-12-05T14:01" },
    { id: 2, run_seq: 1, iteration: 1, task: "001", kind: "validator", text: "Validator: PASS", detail: "VERDICT: PASS", at: "2026-12-05T14:02" },
  ]);
  await openImpl(page, "in-progress");
  await expect(page.getByTestId("activity-feed")).toBeVisible();

  await expectNoSeriousA11yIssues(page, "feed light");
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
  await expectNoSeriousA11yIssues(page, "feed dark");
});
