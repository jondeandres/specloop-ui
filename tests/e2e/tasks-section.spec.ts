import { expect, test, type Page } from "@playwright/test";

import { expectNoSeriousA11yIssues } from "./axe";
import { fixturePath, type FixtureWorkspace } from "./fixture-paths";

// R6 + R12 (task 014) — the Tasks section in the new design (prototype S6),
// driven against the fake backend (ADR-005). The `tasks-rich` fixture has one
// task per status (incl. a checkpoint and an obsolete task) and one unsynced
// spec-change, so it exercises the list styling, the detail pane and the banner;
// the `done` fixture (all changes synced) checks the banner stays hidden.

type FakeControls = {
  resetFakeBackend: () => void;
  setNextFolderPick: (path: string | null) => void;
};

async function waitForFakeBackend(page: Page): Promise<void> {
  await page.waitForFunction(
    () => Boolean((window as unknown as { __fakeBackend?: unknown }).__fakeBackend),
  );
}

/** Add a fixture workspace (which enters its shell) and open its Tasks section. */
async function openTasksSection(page: Page, fixture: FixtureWorkspace): Promise<void> {
  await page.evaluate((p) => {
    const f = (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend;
    f.resetFakeBackend();
    f.setNextFolderPick(p);
  }, fixturePath(fixture));

  // Open now enters the project's shell directly (task 009).
  await page.getByRole("button", { name: "Open project" }).first().click();
  await page.getByTestId("section-tab-tasks").click();
}

/** Select a task row by its (visible) id + title. */
function row(page: Page, name: RegExp) {
  return page.getByTestId("task-list").getByTestId("task-row").filter({ hasText: name });
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await waitForFakeBackend(page);
});

test("[T014] the list shows every task in order with status icon, mono id and title; obsolete struck through, checkpoint marked", async ({
  page,
}) => {
  await openTasksSection(page, "tasks-rich");

  const list = page.getByTestId("task-list");
  const rows = list.getByTestId("task-row");
  await expect(rows).toHaveCount(6);

  // Execution order (by id) and each row carries a status icon + mono id + title.
  await expect(rows.nth(0)).toContainText("001");
  await expect(rows.nth(0)).toContainText("Add and list todos");
  await expect(rows.nth(5)).toContainText("006");
  // Every row renders a status glyph (the StatusIcon svg).
  await expect(rows.nth(0).locator("svg")).toHaveCount(1);

  // The obsolete task (006) is struck through: the title wrapper carries
  // line-through (text-decoration is a non-inherited longhand, so assert it on
  // the element that sets the class, not the inner title span).
  const obsolete = rows.filter({ hasText: "Import todos from the legacy format" });
  const obsoleteTitle = obsolete.locator("span.line-through");
  await expect(obsoleteTitle).toHaveCount(1);
  await expect(obsoleteTitle).toHaveCSS("text-decoration-line", "line-through");

  // The checkpoint task (005) shows the checkpoint marker and is titled Checkpoint.
  const checkpoint = rows.filter({ hasText: "Design review" });
  await expect(checkpoint).toHaveAttribute("title", "Checkpoint");
  await expect(checkpoint.getByLabel("Checkpoint")).toBeVisible();
});

test("[T014] the detail pane shows every task field", async ({ page }) => {
  await openTasksSection(page, "tasks-rich");

  // The blocked task (004) exercises every field: meta (repo, origin, attempts),
  // covers, depends_on, description, criteria, validation (name + command), notes.
  await row(page, /004.*Clear all completed/).click();

  const detail = page.getByTestId("task-detail");
  // Status pill.
  await expect(detail.getByTestId("status-blocked")).toBeVisible();
  // Meta line: type (Build), repo, origin, attempts.
  await expect(detail).toContainText("Build");
  await expect(detail).toContainText("repo todo-cli");
  await expect(detail).toContainText("from C001");
  await expect(detail).toContainText("3 attempts");
  // Title (mono id + title).
  await expect(detail.getByRole("heading", { level: 2 })).toContainText("Clear all completed");
  await expect(detail.getByRole("heading", { level: 2 })).toContainText("004");
  // Covers + depends_on.
  await expect(detail).toContainText("Covers");
  await expect(detail).toContainText("R2");
  await expect(detail).toContainText("Depends on");
  await expect(detail).toContainText("002");
  // Description + acceptance criterion.
  await expect(detail).toContainText("removing every completed item");
  await expect(detail).toContainText("removes every done item");
  // Validation: both the name and the command.
  await expect(detail).toContainText("clear keeps open items");
  await expect(detail).toContainText("cargo test clear");
  // Note: kind, date and text.
  await expect(detail).toContainText("attempt");
  await expect(detail).toContainText("2026-01-31");
  await expect(detail).toContainText("Raised an open question");
  // The read-only note.
  await expect(detail).toContainText(/read-only/i);
  await expect(detail).toContainText(/edit it in Plan/i);
});

test("[T014] the section is read-only — no edit controls", async ({ page }) => {
  await openTasksSection(page, "tasks-rich");

  await expect(page.getByTestId("task-detail")).toContainText(/read-only/i);
  // No edit controls: no inputs/textareas, and no Save button.
  await expect(page.locator("input, textarea")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Save/ })).toHaveCount(0);
});

test("[T014] an unsynced spec-change shows the banner with id and summary; synced does not", async ({
  page,
}) => {
  // tasks-rich has one unsynced change (C002) → banner with a Sync action
  // (wired to post /specloop:tasks-sync into the Plan chat since task 021).
  await openTasksSection(page, "tasks-rich");
  const banner = page.getByTestId("unsynced-banner");
  await expect(banner).toBeVisible();
  await expect(banner).toContainText("C002");
  await expect(banner).toContainText("Add a `todo remove <index>` requirement");
  await expect(banner.getByTestId("sync-tasks")).toBeEnabled();

  // done has every change synced → no banner. Return home first.
  await page.getByRole("button", { name: "All projects" }).click();
  await openTasksSection(page, "done");
  await expect(page.getByTestId("unsynced-banner")).toHaveCount(0);
});

test("[T014] the Tasks section (S6) passes the a11y check in light and dark", async ({ page }) => {
  await openTasksSection(page, "tasks-rich");

  await setTheme(page, "tasks-rich", "light");
  await expect.poll(() => dataTheme(page)).toBe("light");
  await expectNoSeriousA11yIssues(page, "tasks S6 (light)");

  await setTheme(page, "tasks-rich", "dark");
  await expect.poll(() => dataTheme(page)).toBe("dark");
  await expectNoSeriousA11yIssues(page, "tasks S6 (dark)");
});

function dataTheme(page: Page): Promise<string | null> {
  return page.evaluate(() => document.documentElement.getAttribute("data-theme"));
}

/** Set the theme via the Settings radiogroup, then return to the Tasks section. */
async function setTheme(page: Page, fixture: FixtureWorkspace, theme: "light" | "dark"): Promise<void> {
  await page.getByTestId("settings-open").click();
  await page.getByTestId(`theme-${theme}`).click();
  await page.getByRole("button", { name: "All projects" }).click();
  await openTasksSection(page, fixture);
}
