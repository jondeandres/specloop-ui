import { expect, test, type Page } from "@playwright/test";

import { fixturePath, type FixtureWorkspace } from "./fixture-paths";

// R6 — the Tasks section, driven against the fake backend (ADR-005). The
// `tasks-rich` fixture has one task per status and one unsynced spec-change, so
// it exercises the sidebar styling, the details pane and the banner; the `done`
// fixture (all changes synced) checks the banner stays hidden.

type FakeControls = {
  resetFakeBackend: () => void;
  setNextFolderPick: (path: string | null) => void;
};

async function waitForFakeBackend(page: Page): Promise<void> {
  await page.waitForFunction(
    () => Boolean((window as unknown as { __fakeBackend?: unknown }).__fakeBackend),
  );
}

/** Open a fixture workspace from the list and enter its Tasks section. */
async function openTasksSection(page: Page, fixture: FixtureWorkspace): Promise<void> {
  await page.evaluate((p) => {
    const f = (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend;
    f.resetFakeBackend();
    f.setNextFolderPick(p);
  }, fixturePath(fixture));

  await page.getByRole("button", { name: "Open project" }).click();
  await page.getByRole("button", { name: new RegExp(fixture) }).first().click();
  await page.getByRole("button", { name: "Tasks" }).click();
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await waitForFakeBackend(page);
});

test("[T006] sidebar lists every task in order with a distinct status", async ({ page }) => {
  await openTasksSection(page, "tasks-rich");

  const sidebar = page.getByRole("navigation", { name: "tasks" });
  const items = sidebar.getByRole("button");
  await expect(items).toHaveCount(6);

  // Execution order (by id) and every status present, visually distinguished.
  await expect(items.nth(0)).toContainText("001");
  await expect(items.nth(5)).toContainText("006");

  const badges = sidebar.getByTestId("task-status");
  const labels = await badges.allInnerTexts();
  expect(labels.map((l) => l.toLowerCase())).toEqual([
    "done",
    "in progress",
    "todo",
    "blocked",
    "checkpoint",
    "obsolete",
  ]);

  // Distinct styling: each badge carries its own colour (no two statuses share one).
  const colors = await badges.evaluateAll((els) =>
    els.map((el) => getComputedStyle(el).backgroundColor),
  );
  expect(new Set(colors).size).toBe(colors.length);
});

test("[T006] clicking a task shows all its fields", async ({ page }) => {
  await openTasksSection(page, "tasks-rich");

  // The blocked task (004) has description, covers, criteria, validation and notes.
  await page.getByRole("button", { name: /004.*Clear all completed/ }).click();

  const details = page.getByLabel("task details");
  await expect(details.getByRole("heading", { level: 2 })).toContainText(
    "004 — Clear all completed todos",
  );
  await expect(details).toContainText("removing every completed item"); // description
  await expect(details).toContainText("R2"); // covers
  await expect(details).toContainText("removes every done item"); // acceptance criterion
  await expect(details).toContainText("cargo test clear"); // validation
  await expect(details).toContainText("Raised an open question"); // note
  await expect(details.getByTestId("task-status")).toContainText(/blocked/i); // status
});

test("[T006] the section is read-only and says tasks change through the spec", async ({
  page,
}) => {
  await openTasksSection(page, "tasks-rich");

  await expect(page.getByText(/read-only here; they change through the spec/i)).toBeVisible();
  // No edit controls: no inputs/textareas, and a Save button is absent.
  await expect(page.locator("input, textarea")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Save/ })).toHaveCount(0);
});

test("[T006] an unsynced spec-change shows a banner, synced does not", async ({ page }) => {
  // tasks-rich has one unsynced change → banner with a (disabled) Sync action.
  await openTasksSection(page, "tasks-rich");
  const banner = page.getByRole("status");
  await expect(banner).toContainText(/not yet reflected in the tasks/i);
  await expect(banner.getByRole("button", { name: "Sync tasks" })).toBeDisabled();

  // done has every change synced → no banner. Return to the list first.
  await page.getByRole("button", { name: "← Projects" }).click();
  await openTasksSection(page, "done");
  await expect(page.getByText(/not yet reflected in the tasks/i)).toHaveCount(0);
});
