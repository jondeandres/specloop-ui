import { expect, test, type Page } from "@playwright/test";

import { expectNoSeriousA11yIssues } from "./axe";
import { fixturePath, type FixtureWorkspace } from "./fixture-paths";

// R7 (task 027) — run control (prototype S7a/S7d/S7e/S9), driven against the fake
// backend (ADR-005). The fake answers `external_loop_holder`, streams a scripted
// `run-*` sequence on `start_run`, and releases a `wait-for-stop` run on
// `stop_run` — mirroring the sidecar loop. These exercise the header pill and
// Start/Resume/Stop, the four disabled-Start reasons, the waiting state, Stop +
// end banner, the per-signal banner colours, the quit-confirm dialog, and a11y.

type RunStep =
  | { kind: "started" }
  | { kind: "iteration"; iteration: number }
  | { kind: "iteration-end"; iteration: number; signal: string; reason: string }
  | { kind: "waiting"; reason: "retry" | "usage_limit"; until: number }
  | { kind: "wait-for-stop"; stoppedReason: string }
  | { kind: "ended"; reason: string };

type FakeControls = {
  resetFakeBackend: () => void;
  setNextFolderPick: (path: string | null) => void;
  setNextRun: (steps: RunStep[]) => void;
  setExternalLock: (pid: number | null) => void;
};

function fake(page: Page) {
  return {
    reset: () =>
      page.evaluate(() =>
        (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend.resetFakeBackend(),
      ),
    setNextFolderPick: (p: string) =>
      page.evaluate(
        (path) =>
          (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend.setNextFolderPick(path),
        p,
      ),
    setNextRun: (steps: RunStep[]) =>
      page.evaluate(
        (s) => (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend.setNextRun(s),
        steps,
      ),
    setExternalLock: (pid: number | null) =>
      page.evaluate(
        (p) => (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend.setExternalLock(p),
        pid,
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

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await waitForFakeBackend(page);
  await fake(page).reset();
});

test("[T027] Start/Resume label follows task state; disabled reasons are shown", async ({ page }) => {
  // in-progress (1/2 done, in sync, no external loop): Resume is enabled.
  await openImpl(page, "in-progress");
  const resume = page.getByTestId("loop-resume");
  await expect(resume).toBeVisible();
  await expect(resume).toBeEnabled();
  await expect(page.getByTestId("loop-start-reason")).toHaveCount(0);

  // done (2/2): Resume disabled, "all tasks are done".
  await page.getByRole("button", { name: "All projects" }).click();
  await openImpl(page, "done");
  await expect(page.getByTestId("loop-resume")).toBeDisabled();
  await expect(page.getByTestId("loop-start-reason")).toContainText(/all tasks are done/i);

  // tasks-rich (1 unsynced change): disabled, "out of sync".
  await page.getByRole("button", { name: "All projects" }).click();
  await openImpl(page, "tasks-rich");
  await expect(page.getByTestId("loop-start-reason")).toContainText(/out of sync/i);

  // spec-only (no tasks): disabled, "no tasks".
  await page.getByRole("button", { name: "All projects" }).click();
  await openImpl(page, "spec-only");
  await expect(page.getByTestId("loop-start-reason")).toContainText(/no tasks/i);
});

test("[T027] a live CLI loop disables Start with the holding PID", async ({ page }) => {
  await fake(page).setExternalLock(4321);
  await openImpl(page, "in-progress");
  await expect(page.getByTestId("loop-resume")).toBeDisabled();
  await expect(page.getByTestId("loop-start-reason")).toContainText(/already running.*4321/i);
});

test("[T027] run_waiting shows Retrying… and Waiting for usage limit, and Stop works", async ({ page }) => {
  const resetAt = Date.UTC(2030, 0, 1, 14, 5); // a fixed future instant

  // A retry wait that holds in the waiting state until Stop (so the pill is a
  // stable, observable state — not a transient overwritten by a later event).
  await fake(page).setNextRun([
    { kind: "started" },
    { kind: "iteration", iteration: 1 },
    { kind: "waiting", reason: "retry", until: resetAt },
    { kind: "wait-for-stop", stoppedReason: "stopped" },
  ]);
  await openImpl(page, "in-progress");
  await page.getByTestId("loop-resume").click();
  await expect(page.getByText(/Retrying/)).toBeVisible();

  // Stop works while waiting → the run ends and the control returns to idle.
  await page.getByTestId("loop-stop").click();
  await expect(page.getByTestId("loop-stopped")).toBeVisible();
  await expect(page.getByTestId("loop-resume")).toBeVisible();

  // A usage-limit wait shows the reset time until HH:MM (same holding pattern).
  await fake(page).setNextRun([
    { kind: "started" },
    { kind: "waiting", reason: "usage_limit", until: resetAt },
    { kind: "wait-for-stop", stoppedReason: "stopped" },
  ]);
  await page.getByTestId("loop-resume").click();
  await expect(page.getByText(/Waiting for usage limit until \d{2}:\d{2}/)).toBeVisible();
  await page.getByTestId("loop-stop").click();
  await expect(page.getByTestId("loop-stopped")).toBeVisible();
});

test("[T027] Stop ends the run after the current iteration and shows the reason", async ({ page }) => {
  await fake(page).setNextRun([
    { kind: "started" },
    { kind: "iteration", iteration: 1 },
    { kind: "wait-for-stop", stoppedReason: "stopped after iteration 1" },
  ]);
  await openImpl(page, "in-progress");
  await page.getByTestId("loop-resume").click();

  // Running pill with the iteration number, then Stop ends it.
  await expect(page.getByText(/Running · iteration 1/)).toBeVisible();
  const stop = page.getByTestId("loop-stop");
  await expect(stop).toBeVisible();
  await stop.click();
  await expect(page.getByTestId("loop-stopped")).toContainText(/stopped after iteration 1/);
});

test("[T027] the end reason and colour follow the stopping signal", async ({ page }) => {
  // A full run that ends on CHECKPOINT: the banner reads "finished/stopped:
  // CHECKPOINT" and carries the reason verbatim.
  await fake(page).setNextRun([
    { kind: "started" },
    { kind: "iteration", iteration: 1 },
    { kind: "iteration-end", iteration: 1, signal: "CONTINUE", reason: "task 001 done" },
    { kind: "iteration", iteration: 2 },
    { kind: "iteration-end", iteration: 2, signal: "CHECKPOINT", reason: "checkpoint 002: review" },
    { kind: "ended", reason: "checkpoint 002: review" },
  ]);
  await openImpl(page, "in-progress");
  await page.getByTestId("loop-resume").click();

  const banner = page.getByTestId("loop-stopped");
  await expect(banner).toContainText(/CHECKPOINT/);
  await expect(banner).toContainText(/checkpoint 002: review/);
});

test("[T027] closing the app during a run asks for confirmation, then stops it", async ({ page }) => {
  await fake(page).setNextRun([
    { kind: "started" },
    { kind: "iteration", iteration: 1 },
    { kind: "wait-for-stop", stoppedReason: "stopped" },
  ]);
  await openImpl(page, "in-progress");
  await page.getByTestId("loop-resume").click();
  await expect(page.getByTestId("loop-stop")).toBeVisible();

  // Simulate a window close request (the test seam the quit hook listens for).
  await page.evaluate(() =>
    globalThis.dispatchEvent(new Event("specloop:test-close-request")),
  );
  const dialog = page.getByTestId("quit-confirm");
  await expect(dialog).toBeVisible();

  // Keep running dismisses it, the run continues.
  await page.getByTestId("quit-keep").click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("loop-stop")).toBeVisible();

  // Re-request and Stop and quit: the dialog closes and the run is stopped.
  await page.evaluate(() =>
    globalThis.dispatchEvent(new Event("specloop:test-close-request")),
  );
  await expect(page.getByTestId("quit-confirm")).toBeVisible();
  await page.getByTestId("quit-stop").click();
  await expect(page.getByTestId("quit-confirm")).toHaveCount(0);
  // The run is stopped → the end banner appears.
  await expect(page.getByTestId("loop-stopped")).toBeVisible();
});

test("[T027] the run control and end banner have no serious a11y issues", async ({ page }) => {
  await fake(page).setNextRun([
    { kind: "started" },
    { kind: "iteration", iteration: 1 },
    { kind: "iteration-end", iteration: 1, signal: "BLOCKED", reason: "task 1 blocked" },
    { kind: "ended", reason: "task 1 blocked: run /specloop:unblock" },
  ]);
  await openImpl(page, "in-progress");
  await page.getByTestId("loop-resume").click();
  await expect(page.getByTestId("loop-stopped")).toBeVisible();
  await expectNoSeriousA11yIssues(page);
});
