import { expect, test, type Page } from "@playwright/test";

import { expectNoSeriousA11yIssues } from "./axe";
import { fixturePath, type FixtureWorkspace } from "./fixture-paths";

// R10 (task 031) — the Implementation project status panel (prototype S7b/S7e
// `status-panel`), driven against the fake backend (ADR-005). The panel is a
// read-only view of the Rust reader's `workspace.summary` + `spec_changes`, so
// these open each fixture workspace and assert the computed counts, progress,
// last signal + reason, "Needs you" (blocked tasks + open questions), pending
// (unsynced) spec changes and the pull requests, plus a11y in both themes.

type FakeControls = {
  resetFakeBackend: () => void;
  setNextFolderPick: (path: string | null) => void;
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
  };
}

async function waitForFakeBackend(page: Page): Promise<void> {
  await page.waitForFunction(() =>
    Boolean((window as unknown as { __fakeBackend?: unknown }).__fakeBackend),
  );
}

/** Open a fixture project and land on its Implementation section. */
async function openImpl(page: Page, fixture: FixtureWorkspace): Promise<void> {
  await fake(page).setNextFolderPick(fixturePath(fixture));
  await page.getByRole("button", { name: "Open project" }).first().click();
  await page.getByTestId("section-tab-impl").click();
}

/** The count a given status row shows in the panel. */
function count(page: Page, status: string) {
  return page.locator(`[data-testid="status-count"][data-status="${status}"]`);
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await waitForFakeBackend(page);
  await fake(page).reset();
});

test("[T031] counts and progress match each fixture workspace", async ({ page }) => {
  // in-progress: 1/2 done; counts done 1, todo 1.
  await openImpl(page, "in-progress");
  const panel = page.getByTestId("status-panel");
  await expect(panel).toBeVisible();
  await expect(panel.getByTestId("status-progress")).toContainText("1 / 2 done · obsolete excluded");
  await expect(count(page, "done")).toContainText("1");
  await expect(count(page, "todo")).toContainText("1");
  await expect(count(page, "in_progress")).toContainText("0");
  // The bar is filled to 50% (done / total).
  await expect(page.getByTestId("status-progress-bar")).toHaveAttribute("style", /width:\s*50%/);

  // done: 2/2 done.
  await fake(page).reset();
  await openImpl(page, "done");
  await expect(page.getByTestId("status-progress")).toContainText("2 / 2 done");
  await expect(count(page, "done")).toContainText("2");
  await expect(page.getByTestId("status-progress-bar")).toHaveAttribute("style", /width:\s*100%/);

  // tasks-rich: 1/5 (one of each status, obsolete excluded from the total).
  await fake(page).reset();
  await openImpl(page, "tasks-rich");
  await expect(page.getByTestId("status-progress")).toContainText("1 / 5 done");
  await expect(count(page, "blocked")).toContainText("1");
  await expect(count(page, "obsolete")).toContainText("1");
  await expect(count(page, "checkpoint")).toContainText("1");
});

test("[T031] signal, blockers, open questions and pending changes show when present", async ({ page }) => {
  // The blocked fixture: BLOCKED signal + reason, a blocked task and Q001.
  await openImpl(page, "blocked");
  const signal = page.getByTestId("status-signal");
  await expect(signal).toContainText("BLOCKED");
  await expect(signal).toContainText("task 002 is blocked: run /specloop:unblock");

  const needs = page.getByTestId("status-needs-you");
  await expect(needs).toContainText("1 blocked task");
  await expect(needs).toContainText("1 open question");
  await expect(needs).toContainText("Q001");

  // No pending spec changes in this fixture.
  await expect(page.getByTestId("status-pending-change")).toHaveCount(0);

  // The tasks-rich fixture has an unsynced change C002 (id + summary).
  await fake(page).reset();
  await openImpl(page, "tasks-rich");
  const pending = page.getByTestId("status-pending-change");
  await expect(pending).toHaveCount(1);
  await expect(pending).toHaveAttribute("data-id", "C002");
  await expect(pending).toContainText("C002");
  await expect(pending).toContainText("todo remove");
});

test("[T031] the done fixture lists its pull requests", async ({ page }) => {
  await openImpl(page, "done");
  // DONE signal + reason.
  await expect(page.getByTestId("status-signal")).toContainText("DONE");
  await expect(page.getByTestId("status-signal")).toContainText("all tasks done; finalized");

  const pr = page.getByTestId("status-pr");
  await expect(pr).toHaveCount(1);
  await expect(pr).toContainText("todo-cli");
  await expect(pr).toContainText("https://example.com/todo-cli/pull/1");

  // Nothing needed from the user; the empty "Needs you" state is shown.
  await expect(page.getByTestId("status-needs-you")).toHaveCount(0);
  await expect(page.getByTestId("status-panel")).toContainText(
    "Nothing: no blocked tasks or open questions.",
  );
});

test("[T031] the idle in-progress fixture hides empty-state sections", async ({ page }) => {
  await openImpl(page, "in-progress");
  const panel = page.getByTestId("status-panel");
  // CONTINUE signal with its reason.
  await expect(page.getByTestId("status-signal")).toContainText("CONTINUE");
  await expect(page.getByTestId("status-signal")).toContainText("task 001 done; next is 002");
  // No blockers, no pending changes, no PRs yet.
  await expect(page.getByTestId("status-needs-you")).toHaveCount(0);
  await expect(page.getByTestId("status-pending-change")).toHaveCount(0);
  await expect(page.getByTestId("status-pr")).toHaveCount(0);
  await expect(panel).toContainText("Opened at the end of the run.");
});

test("[T031] a11y: the status panel has no serious issues (light and dark)", async ({ page }) => {
  await openImpl(page, "blocked");
  await expect(page.getByTestId("status-panel")).toBeVisible();

  await expectNoSeriousA11yIssues(page, "status panel light");
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
  await expectNoSeriousA11yIssues(page, "status panel dark");
});
