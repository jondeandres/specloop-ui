import { expect, test, type Page } from "@playwright/test";

import {
  EMPTY_FOLDER_PATH,
  fixturePath,
  NON_EMPTY_FOLDER_PATH,
  NON_WORKSPACE_PATH,
} from "./fixture-paths";

// R1 (task 009) — adding a project opens it. After "New project" scaffolds a
// folder, and after "Open project" adds a valid workspace, the app navigates
// straight into that project's shell. Rejected folders keep the user on the
// home screen with the error. Driven against the fake backend (ADR-005).
// Task 013 restyled the shell: New goes through the S1 dialog (Choose… +
// Create), the home is a table (project-row), and the rail's "All projects"
// returns home.

type FakeControls = {
  resetFakeBackend: () => void;
  setNextFolderPick: (path: string | null) => void;
};

async function waitForFakeBackend(page: Page): Promise<void> {
  await page.waitForFunction(
    () => Boolean((window as unknown as { __fakeBackend?: unknown }).__fakeBackend),
  );
}

async function seedPicker(page: Page, pick: string | null): Promise<void> {
  await page.evaluate((p) => {
    const f = (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend;
    f.resetFakeBackend();
    f.setNextFolderPick(p);
  }, pick);
}

async function setPick(page: Page, pick: string | null): Promise<void> {
  await page.evaluate((p) => {
    (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend.setNextFolderPick(p);
  }, pick);
}

/** The home heading, used to assert "we are back on the home screen". */
function homeHeading(page: Page) {
  return page.getByRole("heading", { name: /^projects$/i });
}

/** Drive the S1 New project dialog: Choose… (the picker is seeded) then Create. */
async function createViaDialog(page: Page): Promise<void> {
  await page.getByRole("button", { name: "New project" }).first().click();
  const dialog = page.getByTestId("new-project-dialog");
  await dialog.getByRole("button", { name: "Choose…" }).click();
  await dialog.getByRole("button", { name: "Create project" }).click();
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await waitForFakeBackend(page);
  await seedPicker(page, null);
  await page.reload();
  await waitForFakeBackend(page);
});

test("[T009] New project opens the new project's shell", async ({ page }) => {
  await setPick(page, EMPTY_FOLDER_PATH);
  await createViaDialog(page);

  // Straight into the shell for the new project — the home heading is gone and
  // the section tabs are shown.
  await expect(page.getByTestId("section-tab-plan")).toBeVisible();
  await expect(homeHeading(page)).toHaveCount(0);
  await expect(page.locator("header")).toContainText("empty-folder");

  // Back to the home screen shows the project in the table.
  await page.getByRole("button", { name: "All projects" }).click();
  await expect(homeHeading(page)).toBeVisible();
  await expect(page.getByTestId("project-row")).toContainText("empty-folder");
});

test("[T009] Open project opens the added workspace's shell", async ({ page }) => {
  await setPick(page, fixturePath("in-progress"));
  await page.getByRole("button", { name: "Open project" }).first().click();

  await expect(page.getByTestId("section-tab-plan")).toBeVisible();
  await expect(homeHeading(page)).toHaveCount(0);
  await expect(page.locator("header")).toContainText("in-progress");

  await page.getByRole("button", { name: "All projects" }).click();
  await expect(homeHeading(page)).toBeVisible();
  await expect(page.getByTestId("project-row")).toContainText("in-progress");
});

test("[T009] a non-workspace folder keeps the user on the home screen with an error", async ({
  page,
}) => {
  await setPick(page, NON_WORKSPACE_PATH);
  await page.getByRole("button", { name: "Open project" }).first().click();

  await expect(page.getByRole("alert")).toContainText("not a Specloop workspace");
  await expect(homeHeading(page)).toBeVisible();
  await expect(page.getByTestId("project-row")).toHaveCount(0);
});

test("[T009] New project on a non-empty folder keeps the user on the home screen with an error", async ({
  page,
}) => {
  await setPick(page, NON_EMPTY_FOLDER_PATH);
  await createViaDialog(page);

  await expect(page.getByRole("alert")).toContainText("not empty");
  await expect(homeHeading(page)).toBeVisible();
  await expect(page.getByTestId("project-row")).toHaveCount(0);
});
