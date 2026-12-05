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
// list with the error. Driven against the fake backend (ADR-005).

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

test("[T009] New project opens the new project's shell", async ({ page }) => {
  await seedPicker(page, EMPTY_FOLDER_PATH);
  await page.getByRole("button", { name: "New project" }).click();

  // Straight into the shell for the new project — not left on the list.
  await expect(page.getByRole("heading", { name: "empty-folder" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Plan" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Specloop UI" })).toHaveCount(0);

  // Back to the list shows the project there.
  await page.getByRole("button", { name: "← Projects" }).click();
  await expect(page.getByRole("heading", { name: "Specloop UI" })).toBeVisible();
  await expect(page.getByRole("listitem")).toContainText("empty-folder");
});

test("[T009] Open project opens the added workspace's shell", async ({ page }) => {
  await seedPicker(page, fixturePath("in-progress"));
  await page.getByRole("button", { name: "Open project" }).click();

  // Straight into the shell for the opened project.
  await expect(page.getByRole("heading", { name: "in-progress" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Plan" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Specloop UI" })).toHaveCount(0);

  // Back to the list shows the project there.
  await page.getByRole("button", { name: "← Projects" }).click();
  await expect(page.getByRole("heading", { name: "Specloop UI" })).toBeVisible();
  await expect(page.getByRole("listitem")).toContainText("in-progress");
});

test("[T009] a non-workspace folder keeps the user on the list with an error", async ({
  page,
}) => {
  await seedPicker(page, NON_WORKSPACE_PATH);
  await page.getByRole("button", { name: "Open project" }).click();

  await expect(page.getByRole("alert")).toContainText("not a Specloop workspace");
  await expect(page.getByRole("heading", { name: "Specloop UI" })).toBeVisible();
  await expect(page.getByRole("listitem")).toHaveCount(0);
});

test("[T009] New project on a non-empty folder keeps the user on the list with an error", async ({
  page,
}) => {
  await seedPicker(page, NON_EMPTY_FOLDER_PATH);
  await page.getByRole("button", { name: "New project" }).click();

  await expect(page.getByRole("alert")).toContainText("not empty");
  await expect(page.getByRole("heading", { name: "Specloop UI" })).toBeVisible();
  await expect(page.getByRole("listitem")).toHaveCount(0);
});
