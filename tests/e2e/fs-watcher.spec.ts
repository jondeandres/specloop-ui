import { expect, test, type Page } from "@playwright/test";

import { fixturePath } from "./fixture-paths";

// R11 — the app stays in sync with the filesystem. The real backend watches the
// workspace and emits `workspace-changed`; the fake backend lets a spec push a
// changed workspace and fire that event (fake-backend `setWorkspaceOverride` /
// `emitWorkspaceChanged`, with `getFixtureWorkspace` to read the base data). Here:
// open the Tasks section, change the workspace "on disk", fire the event, and
// assert the sidebar updates without a reload.

// Minimal shape for what the spec drives; the real types live in src/ipc/types,
// but importing them pulls in the JSON snapshots the Playwright Node loader can't.
type Task = { id: string; title: string; [k: string]: unknown };
type Workspace = { tasks: Task[]; [k: string]: unknown };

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

/** Open the tasks-rich fixture from the list and enter its Tasks section. */
async function openTasksRich(page: Page): Promise<string> {
  const path = fixturePath("tasks-rich");
  await page.evaluate((p) => {
    const f = (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend;
    f.resetFakeBackend();
    f.setNextFolderPick(p);
  }, path);

  await page.getByRole("button", { name: "Open project" }).click();
  await page.getByRole("button", { name: /tasks-rich/ }).first().click();
  await page.getByRole("button", { name: "Tasks" }).click();
  return path;
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await waitForFakeBackend(page);
});

test("[T007] a workspace-changed event refreshes the Tasks sidebar without reload", async ({
  page,
}) => {
  const path = await openTasksRich(page);

  const sidebar = page.getByRole("navigation", { name: "tasks" });
  await expect(sidebar.getByRole("button")).toHaveCount(6);

  // Simulate the files changing on disk: a new task appears and the loop writes a
  // new title for the first one. Push the override, then fire the watcher event.
  await page.evaluate((p) => {
    const f = (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend;
    const base = f.getFixtureWorkspace(p)!;
    const changed: Workspace = {
      ...base,
      tasks: [
        { ...base.tasks[0], title: "Renamed by the loop" },
        ...base.tasks.slice(1),
        { ...base.tasks[0], id: "007", title: "A brand new task" },
      ],
    };
    f.setWorkspaceOverride(p, changed);
    void f.emitWorkspaceChanged(p);
  }, path);

  // No reload: the sidebar grows to 7 and shows the new content.
  await expect(sidebar.getByRole("button")).toHaveCount(7);
  await expect(sidebar).toContainText("Renamed by the loop");
  await expect(sidebar).toContainText("A brand new task");
});

test("[T007] a change event for another workspace is ignored", async ({ page }) => {
  const path = await openTasksRich(page);

  const sidebar = page.getByRole("navigation", { name: "tasks" });
  await expect(sidebar.getByRole("button")).toHaveCount(6);

  // Push an override for the OPEN workspace but fire the event for a DIFFERENT
  // path: the listener filters by path, so the sidebar must not refetch.
  await page.evaluate((p) => {
    const f = (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend;
    const base = f.getFixtureWorkspace(p)!;
    const changed: Workspace = {
      ...base,
      tasks: [...base.tasks, { ...base.tasks[0], id: "007", title: "Should not appear" }],
    };
    f.setWorkspaceOverride(p, changed);
    void f.emitWorkspaceChanged("/some/other/workspace");
  }, path);

  // Give any stray refetch a chance, then assert nothing changed.
  await page.waitForTimeout(300);
  await expect(sidebar.getByRole("button")).toHaveCount(6);
  await expect(sidebar).not.toContainText("Should not appear");
});
