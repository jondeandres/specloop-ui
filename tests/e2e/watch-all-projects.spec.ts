import { expect, test, type Page } from "@playwright/test";

import { fixturePath, type FixtureWorkspace } from "./fixture-paths";

// R11 / ADR-006 (task 010) — the backend watches *every* registered project, not
// just the open one, so the project list's status lines stay live while it is on
// screen. The real backend emits `workspace-changed{path}` from a per-project
// watcher; the fake backend lets a spec push a changed workspace for a path
// (`setWorkspaceOverride`) and fire that event (`emitWorkspaceChanged`) — and the
// list recomputes each entry's status from the same workspace, exactly as Rust's
// registry does. Here: list two projects, change one that is NOT open, and assert
// its status line updates without a reload.

// Minimal shapes for what the spec drives; the real types live in src/ipc/types,
// but importing them pulls in the JSON snapshots the Playwright Node loader can't.
type Summary = {
  done: number;
  total: number;
  last_signal: string | null;
  [k: string]: unknown;
};
type Workspace = { is_workspace: boolean; summary: Summary; [k: string]: unknown };

type FakeControls = {
  resetFakeBackend: () => void;
  setNextFolderPick: (path: string | null) => void;
  setWorkspaceOverride: (path: string, workspace: Workspace) => void;
  emitWorkspaceChanged: (path: string) => Promise<void>;
  getFixtureWorkspace: (path: string) => Workspace | null;
};

async function waitForFakeBackend(page: Page): Promise<void> {
  await page.waitForFunction(
    () => Boolean((window as unknown as { __fakeBackend?: unknown }).__fakeBackend),
  );
}

/** Add a fixture project (which enters its shell), then go back to the home. */
async function addProject(page: Page, name: FixtureWorkspace): Promise<string> {
  const path = fixturePath(name);
  await page.evaluate((p) => {
    (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend.setNextFolderPick(p);
  }, path);
  await page.getByRole("button", { name: "Open project" }).first().click();
  // Task 009 navigates into the shell on open; the rail's All projects returns home.
  await page.getByRole("button", { name: "All projects" }).click();
  return path;
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await waitForFakeBackend(page);
  await page.evaluate(() => {
    (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend.resetFakeBackend();
  });
  await page.reload();
  await waitForFakeBackend(page);
});

test("[T010] a change in a project that is not open updates its list status line", async ({
  page,
}) => {
  const inProgress = await addProject(page, "in-progress");
  const donePath = await addProject(page, "done");

  // Both listed with their initial status. Filter each item by its unique path.
  const items = page.getByTestId("project-row");
  await expect(items).toHaveCount(2);
  const inProgressItem = items.filter({ hasText: inProgress });
  const doneItem = items.filter({ hasText: donePath });
  await expect(inProgressItem).toContainText("1/2 done · CONTINUE");

  // Simulate the loop advancing the in-progress project on disk (no project open).
  await page.evaluate((p) => {
    const f = (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend;
    const base = f.getFixtureWorkspace(p)!;
    const changed: Workspace = {
      ...base,
      summary: { ...base.summary, done: 2, total: 2, last_signal: "DONE" },
    };
    f.setWorkspaceOverride(p, changed);
    void f.emitWorkspaceChanged(p);
  }, inProgress);

  // The list refreshes live (R11, < 2 s) — no reload.
  await expect(inProgressItem).toContainText("2/2 done · DONE");
  // The other project's line is untouched.
  await expect(doneItem).toContainText("2/2 done · DONE");
});

test("[T010] deleting a registered project's folder shows a missing status without breaking the list", async ({
  page,
}) => {
  const inProgress = await addProject(page, "in-progress");
  const donePath = await addProject(page, "done");

  const items = page.getByTestId("project-row");
  await expect(items).toHaveCount(2);

  // Simulate the in-progress project's folder disappearing: it no longer reads as
  // a workspace. The list must still render both entries.
  await page.evaluate((p) => {
    const f = (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend;
    const base = f.getFixtureWorkspace(p)!;
    const gone: Workspace = {
      ...base,
      is_workspace: false,
      summary: { ...base.summary, done: 0, total: 0, last_signal: null },
    };
    f.setWorkspaceOverride(p, gone);
    void f.emitWorkspaceChanged(p);
  }, inProgress);

  const inProgressItem = items.filter({ hasText: inProgress });
  await expect(inProgressItem).toContainText("folder is no longer a workspace");
  // The list did not break: both projects are still there, and the healthy one
  // keeps its status.
  await expect(items).toHaveCount(2);
  await expect(items.filter({ hasText: donePath })).toContainText("2/2 done · DONE");
});
