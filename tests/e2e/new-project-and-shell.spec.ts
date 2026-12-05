import { expect, test, type Page } from "@playwright/test";

import {
  EMPTY_FOLDER_PATH,
  fixturePath,
  NON_EMPTY_FOLDER_PATH,
} from "./fixture-paths";

// R1 — "New project" and the project shell navigation, driven against the fake
// backend (ADR-005). Task 013 restyled this: New goes through the S1 dialog
// (Choose… + Create), the shell header carries the Plan/Tasks/Implementation
// tabs, and the rail's "All projects" returns home.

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

function homeHeading(page: Page) {
  return page.getByRole("heading", { name: /^projects$/i });
}

/** Drive the S1 New project dialog: Choose… (picker seeded) then Create. */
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

test("[T005] new project in an empty folder scaffolds a workspace and lists it", async ({
  page,
}) => {
  await setPick(page, EMPTY_FOLDER_PATH);
  await createViaDialog(page);

  // New enters the shell with the three section tabs directly (task 009).
  await expect(page.locator("header")).toContainText("empty-folder");
  await expect(page.getByTestId("section-tab-plan")).toBeVisible();
  await expect(page.getByTestId("section-tab-tasks")).toBeVisible();
  await expect(page.getByTestId("section-tab-impl")).toBeVisible();

  // Back to the home screen: the new project is listed with a fresh (0/0) status.
  await page.getByRole("button", { name: "All projects" }).click();
  const row = page.getByTestId("project-row");
  await expect(row).toContainText("empty-folder");
  await expect(row).toContainText("0/0 done");
});

test("[T005] new project refuses a non-empty folder with a message", async ({ page }) => {
  await setPick(page, NON_EMPTY_FOLDER_PATH);
  await createViaDialog(page);

  await expect(page.getByRole("alert")).toContainText("not empty");
  await expect(page.getByTestId("project-row")).toHaveCount(0);
  // Still on the home screen, not in a shell.
  await expect(homeHeading(page)).toBeVisible();
});

test("[T005] switch Plan/Tasks/Implementation and return to the home screen", async ({
  page,
}) => {
  // Adding an existing workspace enters its shell directly (task 009).
  await setPick(page, fixturePath("in-progress"));
  await page.getByRole("button", { name: "Open project" }).first().click();

  await expect(page.locator("header")).toContainText("in-progress");

  // Plan is the default section (its tab is selected).
  await expect(page.getByTestId("section-tab-plan")).toHaveAttribute("aria-selected", "true");

  await page.getByTestId("section-tab-tasks").click();
  await expect(page.getByTestId("section-tab-tasks")).toHaveAttribute("aria-selected", "true");

  await page.getByTestId("section-tab-impl").click();
  await expect(page.getByTestId("section-tab-impl")).toHaveAttribute("aria-selected", "true");

  // Back to the home screen.
  await page.getByRole("button", { name: "All projects" }).click();
  await expect(homeHeading(page)).toBeVisible();
  await expect(page.getByTestId("project-row")).toContainText("in-progress");
});

test("[T005] open a listed project from the home table enters its shell", async ({ page }) => {
  // Add it (which now opens the shell), then return to the home screen so we can
  // test that clicking a *listed* project re-enters its shell.
  await setPick(page, fixturePath("done"));
  await page.getByRole("button", { name: "Open project" }).first().click();
  await page.getByRole("button", { name: "All projects" }).click();
  await expect(page.getByTestId("project-row")).toContainText("done");

  // Click the listed project (its row button) to enter its shell.
  await page.getByTestId("project-row").getByRole("button", { name: /done/ }).first().click();
  await expect(page.locator("header")).toContainText("done");
  await expect(page.getByTestId("section-tab-plan")).toBeVisible();
});
