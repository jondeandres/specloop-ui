import { expect, test, type Page } from "@playwright/test";

import { fixturePath, NON_WORKSPACE_PATH } from "./fixture-paths";

// R1 — the home screen / project table, driven against the fake backend
// (ADR-005). The fake backend exposes its controls on `window.__fakeBackend`;
// each test resets the in-memory registry and seeds the folder the picker
// returns. Task 013 restyled the home to a table (project-row), moved Remove
// behind the S1 confirmation dialog, and the rail's "All projects" returns home.

type FakeControls = {
  resetFakeBackend: () => void;
  setNextFolderPick: (path: string | null) => void;
};

/** Wait until the e2e bundle has installed the fake backend on `window`. */
async function waitForFakeBackend(page: Page): Promise<void> {
  await page.waitForFunction(
    () => Boolean((window as unknown as { __fakeBackend?: unknown }).__fakeBackend),
  );
}

/** Reset the fake registry and seed what the next folder dialog returns. */
async function seedPicker(page: Page, pick: string | null): Promise<void> {
  await page.evaluate((p) => {
    const f = (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend;
    f.resetFakeBackend();
    f.setNextFolderPick(p);
  }, pick);
}

/** Set the next folder pick without touching the registry. */
async function setPick(page: Page, pick: string | null): Promise<void> {
  await page.evaluate((p) => {
    (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend.setNextFolderPick(p);
  }, pick);
}

/** Open a seeded folder and return to the home screen so the table is visible. */
async function openAndReturn(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Open project" }).first().click();
  await page.getByRole("button", { name: "All projects" }).click();
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await waitForFakeBackend(page);
  // Start every test from an empty registry.
  await seedPicker(page, null);
  await page.reload();
  await waitForFakeBackend(page);
});

test("[T004] home table shows name, path and one-line status", async ({ page }) => {
  await setPick(page, fixturePath("in-progress"));
  await openAndReturn(page);

  const row = page.getByTestId("project-row");
  await expect(row).toContainText("in-progress"); // default name = basename
  await expect(row).toContainText(fixturePath("in-progress")); // folder path
  await expect(row).toContainText("1/2 done · CONTINUE"); // one-line status
});

test("[T004] opening a non-workspace folder shows an error and adds nothing", async ({ page }) => {
  await setPick(page, NON_WORKSPACE_PATH);
  await page.getByRole("button", { name: "Open project" }).first().click();

  await expect(page.getByRole("alert")).toContainText("not a Specloop workspace");
  await expect(page.getByTestId("project-row")).toHaveCount(0);
  await expect(page.getByTestId("projects-empty")).toBeVisible();
});

test("[T004] remove from list drops the entry (the workspace still reads)", async ({ page }) => {
  await setPick(page, fixturePath("done"));
  await openAndReturn(page);
  await expect(page.getByTestId("project-row")).toHaveCount(1);

  // Remove is confirmed in the S1 dialog, which makes clear no files are deleted.
  await page.getByRole("button", { name: /Remove .* from list/ }).click();
  const dialog = page.getByTestId("remove-project-dialog");
  await expect(dialog).toContainText("No files are deleted");
  await dialog.getByRole("button", { name: "Remove from list" }).click();
  await expect(page.getByTestId("project-row")).toHaveCount(0);

  // The folder itself was not touched: re-opening the same path still succeeds
  // and reads the same status, proving "remove" deleted no files.
  await setPick(page, fixturePath("done"));
  await openAndReturn(page);
  await expect(page.getByTestId("project-row")).toHaveCount(1);
  await expect(page.getByTestId("project-row")).toContainText("2/2 done · DONE");
});

test("[T004] the list reflects the persisted registry across a reload", async ({ page }) => {
  await setPick(page, fixturePath("blocked"));
  await page.getByRole("button", { name: "Open project" }).first().click();
  // Open navigates into the shell; the reload below returns to the home screen.
  await expect(page.locator("header")).toContainText("blocked");

  // Reload the app WITHOUT resetting the fake registry: the previously opened
  // project is still listed, mirroring the SQLite store surviving a restart.
  await page.reload();
  await expect(page.getByTestId("project-row")).toHaveCount(1);
  await expect(page.getByTestId("project-row")).toContainText("1/2 done · BLOCKED");
});
