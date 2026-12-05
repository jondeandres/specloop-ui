import { expect, test, type Page } from "@playwright/test";

import {
  EMPTY_FOLDER_PATH,
  fixturePath,
  NON_EMPTY_FOLDER_PATH,
} from "./fixture-paths";

// R1 — "New project" and the project shell navigation, driven against the fake
// backend (ADR-005). The fake backend exposes its controls on
// `window.__fakeBackend`; each test resets the registry and seeds the folder the
// picker returns.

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
  await seedPicker(page, EMPTY_FOLDER_PATH);
  await page.getByRole("button", { name: "New project" }).click();

  // New now enters the shell with the three sections directly (task 009).
  await expect(page.getByRole("heading", { name: "empty-folder" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Plan" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Tasks" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Implementation" })).toBeVisible();

  // Back to the list: the new project is listed with a fresh (0/0) status.
  await page.getByRole("button", { name: "← Projects" }).click();
  const item = page.getByRole("listitem");
  await expect(item).toContainText("empty-folder");
  await expect(item).toContainText("0/0 done");
});

test("[T005] new project refuses a non-empty folder with a message", async ({ page }) => {
  await seedPicker(page, NON_EMPTY_FOLDER_PATH);
  await page.getByRole("button", { name: "New project" }).click();

  await expect(page.getByRole("alert")).toContainText("not empty");
  await expect(page.getByRole("listitem")).toHaveCount(0);
  // Still on the project list, not in a shell.
  await expect(page.getByRole("heading", { name: "Specloop UI" })).toBeVisible();
});

test("[T005] switch Plan/Tasks/Implementation and return to the project list", async ({
  page,
}) => {
  // Adding an existing workspace enters its shell directly (task 009).
  await seedPicker(page, fixturePath("in-progress"));
  await page.getByRole("button", { name: "Open project" }).click();

  await expect(page.getByRole("heading", { name: "in-progress" })).toBeVisible();

  // Plan is the default section.
  await expect(page.getByRole("heading", { name: "Plan" })).toBeVisible();

  await page.getByRole("button", { name: "Tasks" }).click();
  await expect(page.getByRole("heading", { name: "Tasks" })).toBeVisible();

  await page.getByRole("button", { name: "Implementation" }).click();
  await expect(page.getByRole("heading", { name: "Implementation" })).toBeVisible();

  // Back to the list.
  await page.getByRole("button", { name: "← Projects" }).click();
  await expect(page.getByRole("heading", { name: "Specloop UI" })).toBeVisible();
  await expect(page.getByRole("listitem")).toContainText("in-progress");
});

test("[T005] open a listed project from the list enters its shell", async ({ page }) => {
  // Add it (which now opens the shell), then return to the list so we can test
  // that clicking a *listed* project re-enters its shell.
  await seedPicker(page, fixturePath("done"));
  await page.getByRole("button", { name: "Open project" }).click();
  await page.getByRole("button", { name: "← Projects" }).click();
  await expect(page.getByRole("listitem")).toContainText("done");

  // Click the listed project to enter its shell.
  await page.getByRole("button", { name: /done/ }).first().click();
  await expect(page.getByRole("heading", { name: "done" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Plan" })).toBeVisible();
});
