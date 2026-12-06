import { expect, test, type Page } from "@playwright/test";

import { expectNoSeriousA11yIssues } from "./axe";
import { fixturePath, type FixtureWorkspace } from "./fixture-paths";

// R13 (task 028) — the ⌘K command palette: opens and closes from any screen,
// fuzzy-filters with keyboard navigation, lists unavailable commands disabled
// with their reason, and runs navigation / theme / loop / sync commands. Driven
// against the fake backend (ADR-005).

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
    setNextFolderPick: (p: string | null) =>
      page.evaluate(
        (path) =>
          (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend.setNextFolderPick(path),
        p,
      ),
  };
}

async function waitForFakeBackend(page: Page): Promise<void> {
  await page.waitForFunction(() => Boolean((window as unknown as { __fakeBackend?: unknown }).__fakeBackend));
}

/** Add and open a fixture project, landing in its shell. */
async function openProject(page: Page, fixture: FixtureWorkspace): Promise<void> {
  await fake(page).setNextFolderPick(fixturePath(fixture));
  await page.getByRole("button", { name: "Open project" }).first().click();
  await expect(page.getByTestId("section-tab-plan")).toBeVisible();
}

async function openPalette(page: Page): Promise<void> {
  await page.keyboard.press("Meta+k");
  await expect(page.getByTestId("command-palette")).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await waitForFakeBackend(page);
  await fake(page).reset();
  await page.reload();
  await waitForFakeBackend(page);
});

test("[T028] ⌘K opens the palette from any screen; Esc closes it and returns focus", async ({
  page,
}) => {
  // From the home screen.
  await openPalette(page);
  await expect(page.getByPlaceholder("Type a command or search…")).toBeFocused();

  // ⌘K again toggles it closed.
  await page.keyboard.press("Meta+k");
  await expect(page.getByTestId("command-palette")).toHaveCount(0);

  // From inside a project, opening from a focused control and closing with Esc
  // returns focus to that control.
  await openProject(page, "in-progress");
  const tab = page.getByTestId("section-tab-tasks");
  await tab.focus();
  await openPalette(page);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("command-palette")).toHaveCount(0);
  await expect(tab).toBeFocused();
});

test("[T028] typing fuzzy-filters; ↑/↓ move and Enter runs the selected command", async ({
  page,
}) => {
  await openProject(page, "in-progress");
  await openPalette(page);

  // "spec" narrows to the Plan · Spec command (among any fuzzy matches).
  await page.getByPlaceholder("Type a command or search…").fill("plan spec");
  const items = page.getByTestId("palette-item");
  await expect(items.first()).toContainText("Plan · Spec");

  // Enter runs the top (selected) command → navigates to Plan › Spec.
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("command-palette")).toHaveCount(0);
  await expect(page.getByTestId("plan-tab-spec")).toHaveAttribute("aria-selected", "true");

  // Reopen, type "plan" (several enabled matches; "tasks" has only one since
  // cmdk skips disabled rows, T036) and move the selection with ↓.
  await openPalette(page);
  await page.getByPlaceholder("Type a command or search…").fill("plan");
  const results = page.getByTestId("palette-item");
  const first = await results.first().getAttribute("data-command");
  // cmdk (T036) skips disabled rows: ↓ moves to the next enabled row.
  const enabled = results.and(page.locator('[aria-disabled="false"]'));
  await expect(enabled.first()).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowDown");
  // The selection moved off the first row.
  await expect(enabled.nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(enabled.first()).toHaveAttribute("aria-selected", "false");
  expect(first).toBeTruthy();
});

test("[T028] runs a Theme command", async ({ page }) => {
  await openPalette(page);
  await page.getByPlaceholder("Type a command or search…").fill("theme dark");
  await expect(page.getByTestId("palette-item").first()).toContainText("Theme: Dark");
  await page.keyboard.press("Enter");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
});

test("[T028] navigates to a project and the Implementation section", async ({ page }) => {
  await openProject(page, "in-progress");
  await page.getByRole("button", { name: "All projects" }).click();

  await openPalette(page);
  // Open the project by name from anywhere.
  await page.getByPlaceholder("Type a command or search…").fill("open in-progress");
  await page.getByTestId("palette-item").first().click();
  await expect(page.getByTestId("section-tab-plan")).toBeVisible();

  // Jump to Implementation.
  await openPalette(page);
  await page.getByPlaceholder("Type a command or search…").fill("implementation");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("section-tab-impl")).toHaveAttribute("aria-selected", "true");
});

test("[T028] unavailable commands stay listed, disabled, with their reason", async ({ page }) => {
  // No project open: the per-project commands are disabled with a reason, but
  // still listed.
  await openPalette(page);
  const planChat = page.getByTestId("palette-item").filter({ hasText: "Plan · Chat" });
  await expect(planChat).toHaveAttribute("aria-disabled", "true");
  await expect(planChat.getByTestId("palette-reason")).toContainText(/open a project/i);
  await page.keyboard.press("Escape");

  // A done project: Start/Resume is disabled with the R7 "all tasks are done".
  await openProject(page, "done");
  await openPalette(page);
  const start = page.getByTestId("palette-item").filter({ hasText: /Start|Resume/ });
  await expect(start).toHaveAttribute("aria-disabled", "true");
  await expect(start.getByTestId("palette-reason")).toContainText(/all tasks are done/i);

  // Stop is disabled while idle.
  const stop = page.getByTestId("palette-item").filter({ hasText: "Stop" });
  await expect(stop).toHaveAttribute("aria-disabled", "true");
  await expect(stop.getByTestId("palette-reason")).toContainText(/no run/i);

  // Sync tasks: no unsynced changes here → disabled with that reason.
  const sync = page.getByTestId("palette-item").filter({ hasText: "Sync tasks" });
  await expect(sync).toHaveAttribute("aria-disabled", "true");
  await expect(sync.getByTestId("palette-reason")).toContainText(/no unsynced/i);

  // A disabled command does not run or close the palette.
  await start.click({ force: true });
  await expect(page.getByTestId("command-palette")).toBeVisible();
});

test("[T028] Sync tasks is enabled with unsynced changes and posts the sync command", async ({
  page,
}) => {
  // tasks-rich has one unsynced spec change.
  await openProject(page, "tasks-rich");
  await openPalette(page);
  await page.getByPlaceholder("Type a command or search…").fill("sync tasks");
  const sync = page.getByTestId("palette-item").first();
  await expect(sync).toContainText("Sync tasks");
  await expect(sync).toHaveAttribute("aria-disabled", "false");
  await sync.click();

  // It switches to Plan › Chat and posts /specloop:tasks-sync as a user turn.
  await expect(page.getByTestId("plan-tab-chat")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByText("/specloop:tasks-sync")).toBeVisible();
});

test("[T028] the palette has no serious accessibility issues in both themes", async ({ page }) => {
  await openProject(page, "in-progress");
  await openPalette(page);
  await expectNoSeriousA11yIssues(page, "command palette (light)", '[data-testid="command-palette"]');

  // Dark theme.
  await page.keyboard.press("Escape");
  await openPalette(page);
  await page.getByPlaceholder("Type a command or search…").fill("theme dark");
  await page.keyboard.press("Enter");
  await openPalette(page);
  await expectNoSeriousA11yIssues(page, "command palette (dark)", '[data-testid="command-palette"]');
});
