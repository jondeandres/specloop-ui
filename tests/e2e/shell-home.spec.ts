import { expect, test, type Page } from "@playwright/test";

import { expectNoSeriousA11yIssues } from "./axe";
import { fixturePath, NON_WORKSPACE_PATH } from "./fixture-paths";

// R1 + R12 (task 013) — the app shell in the new design: the project rail, the
// home screen table and S1 dialogs, the project header tabs, and the shell's
// accessibility and minimum-size behaviour. Driven against the fake backend
// (ADR-005).

type FakeControls = {
  resetFakeBackend: () => void;
  setNextFolderPick: (path: string | null) => void;
};

async function waitForFakeBackend(page: Page): Promise<void> {
  await page.waitForFunction(
    () => Boolean((window as unknown as { __fakeBackend?: unknown }).__fakeBackend),
  );
}

async function reset(page: Page): Promise<void> {
  await page.evaluate(() => {
    (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend.resetFakeBackend();
  });
}

async function setPick(page: Page, pick: string | null): Promise<void> {
  await page.evaluate((p) => {
    (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend.setNextFolderPick(p);
  }, pick);
}

/** Open a seeded folder and return to the home screen. */
async function addAndReturn(page: Page, path: string): Promise<void> {
  await setPick(page, path);
  await page.getByRole("button", { name: "Open project" }).first().click();
  await page.getByRole("button", { name: "All projects" }).click();
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await waitForFakeBackend(page);
  await reset(page);
  await page.reload();
  await waitForFakeBackend(page);
});

test("[T013] the rail and home show every project with a status dot and done/total", async ({
  page,
}) => {
  await addAndReturn(page, fixturePath("in-progress"));
  await addAndReturn(page, fixturePath("done"));

  // The rail is always present with its entry points.
  const rail = page.getByTestId("project-rail");
  await expect(rail).toBeVisible();
  await expect(rail.getByRole("button", { name: "All projects" })).toBeVisible();
  await expect(rail.getByRole("button", { name: "New project" })).toBeVisible();
  await expect(rail.getByRole("button", { name: "Open project…" })).toBeVisible();
  await expect(page.getByTestId("settings-open")).toBeVisible();

  // One rail item per project, each with a status dot and its done/total.
  const railItems = page.getByTestId("project-rail-item");
  await expect(railItems).toHaveCount(2);
  const inProgress = railItems.filter({ hasText: "in-progress" });
  await expect(inProgress.getByTestId("status-dot")).toBeVisible();
  await expect(inProgress).toContainText("1/2");

  // The home table shows path, a status pill, the one-line status and done/total.
  await expect(page.getByTestId("project-list")).toBeVisible();
  const rows = page.getByTestId("project-row");
  await expect(rows).toHaveCount(2);
  const inProgressRow = rows.filter({ hasText: "in-progress" });
  await expect(inProgressRow).toContainText(fixturePath("in-progress"));
  await expect(inProgressRow).toContainText("1/2 done · CONTINUE");
  await expect(inProgressRow).toContainText("1 / 2");
});

test("[T013] with no projects the home shows the empty state", async ({ page }) => {
  await expect(page.getByTestId("projects-empty")).toBeVisible();
  await expect(page.getByTestId("project-list")).toHaveCount(0);
  await expect(page.getByTestId("project-rail-item")).toHaveCount(0);
});

test("[T013] the New project dialog, open error and remove confirmation show (S1)", async ({
  page,
}) => {
  // New project dialog.
  await page.getByRole("button", { name: "New project" }).first().click();
  const newDialog = page.getByTestId("new-project-dialog");
  await expect(newDialog).toBeVisible();
  await expect(newDialog).toContainText("empty folder");
  await newDialog.getByRole("button", { name: "Cancel" }).click();
  await expect(newDialog).toHaveCount(0);

  // Open a non-workspace folder → inline error naming the missing folders.
  await setPick(page, NON_WORKSPACE_PATH);
  await page.getByRole("button", { name: "Open project" }).first().click();
  const error = page.getByTestId("open-project-error");
  await expect(error).toBeVisible();
  await expect(error).toContainText(/docs\/|tasks\//);
  await expect(page.getByTestId("project-row")).toHaveCount(0);

  // Add a project, then the remove confirmation says no files are deleted.
  await addAndReturn(page, fixturePath("done"));
  await page.getByRole("button", { name: /Remove .* from list/ }).click();
  const removeDialog = page.getByTestId("remove-project-dialog");
  await expect(removeDialog).toBeVisible();
  await expect(removeDialog).toContainText("No files are deleted");
});

test("[T013] inside a project the header shows name, path and the three tabs; All projects returns home", async ({
  page,
}) => {
  await setPick(page, fixturePath("in-progress"));
  await page.getByRole("button", { name: "Open project" }).first().click();

  const header = page.locator("header");
  await expect(header).toContainText("in-progress");
  await expect(header).toContainText(fixturePath("in-progress"));
  await expect(page.getByTestId("section-tab-plan")).toBeVisible();
  await expect(page.getByTestId("section-tab-tasks")).toBeVisible();
  await expect(page.getByTestId("section-tab-impl")).toBeVisible();

  // All projects (in the rail) returns to the home screen.
  await page.getByRole("button", { name: "All projects" }).click();
  await expect(page.getByRole("heading", { name: /^projects$/i })).toBeVisible();
});

test("[T013] the home screen (S0) passes the a11y check in light and dark", async ({ page }) => {
  await addAndReturn(page, fixturePath("in-progress"));

  // Set each theme via the Settings radiogroup, then return to the home screen
  // (S0) and run axe there.
  await setTheme(page, "light");
  await expect.poll(() => dataTheme(page)).toBe("light");
  await expectNoSeriousA11yIssues(page, "home S0 (light)");

  await setTheme(page, "dark");
  await expect.poll(() => dataTheme(page)).toBe("dark");
  await expectNoSeriousA11yIssues(page, "home S0 (dark)");
});

test("[T013] at 980×640 the rail and content do not overlap", async ({ page }) => {
  await page.setViewportSize({ width: 980, height: 640 });
  await addAndReturn(page, fixturePath("in-progress"));

  const rail = page.getByTestId("project-rail");
  const list = page.getByTestId("project-list");
  const railBox = await rail.boundingBox();
  const listBox = await list.boundingBox();
  expect(railBox).not.toBeNull();
  expect(listBox).not.toBeNull();
  // The content starts at or after the rail's right edge — no overlap.
  expect(listBox!.x).toBeGreaterThanOrEqual(railBox!.x + railBox!.width - 1);
});

function dataTheme(page: Page): Promise<string | null> {
  return page.evaluate(() => document.documentElement.getAttribute("data-theme"));
}

/** Set the theme via the Settings radiogroup, then return to the home screen. */
async function setTheme(page: Page, theme: "light" | "dark"): Promise<void> {
  await page.getByTestId("settings-open").click();
  await page.getByTestId(`theme-${theme}`).click();
  await page.getByRole("button", { name: "All projects" }).click();
}
