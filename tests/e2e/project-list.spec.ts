import { expect, test, type Page } from "@playwright/test";

import { fixturePath, NON_WORKSPACE_PATH } from "./fixture-paths";

// R1 — the project list screen, driven against the fake backend (ADR-005). The
// fake backend exposes its controls on `window.__fakeBackend`; each test resets
// the in-memory registry and seeds the folder the picker returns.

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

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await waitForFakeBackend(page);
  // Start every test from an empty registry.
  await seedPicker(page, null);
  await page.reload();
  await waitForFakeBackend(page);
});

test("[T004] project list shows name, path and one-line status", async ({ page }) => {
  await seedPicker(page, fixturePath("in-progress"));
  await page.getByRole("button", { name: "Open project" }).click();

  // Open now navigates into the project's shell (task 009); go back to see the list.
  await page.getByRole("button", { name: "← Projects" }).click();

  const item = page.getByRole("listitem");
  await expect(item).toContainText("in-progress"); // default name = basename
  await expect(item).toContainText(fixturePath("in-progress")); // folder path
  await expect(item).toContainText("1/2 done · CONTINUE"); // one-line status
});

test("[T004] opening a non-workspace folder shows an error and adds nothing", async ({ page }) => {
  await seedPicker(page, NON_WORKSPACE_PATH);
  await page.getByRole("button", { name: "Open project" }).click();

  await expect(page.getByRole("alert")).toContainText("not a Specloop workspace");
  await expect(page.getByRole("listitem")).toHaveCount(0);
  await expect(page.getByText(/No projects yet/)).toBeVisible();
});

test("[T004] remove from list drops the entry (the workspace still reads)", async ({ page }) => {
  await seedPicker(page, fixturePath("done"));
  await page.getByRole("button", { name: "Open project" }).click();
  // Open navigates into the shell (task 009); go back to the list to remove.
  await page.getByRole("button", { name: "← Projects" }).click();
  await expect(page.getByRole("listitem")).toHaveCount(1);

  await page.getByRole("button", { name: "Remove from list" }).click();
  await expect(page.getByRole("listitem")).toHaveCount(0);

  // The folder itself was not touched: re-opening the same path still succeeds
  // and reads the same status, proving "remove" deleted no files.
  await setPick(page, fixturePath("done"));
  await page.getByRole("button", { name: "Open project" }).click();
  await page.getByRole("button", { name: "← Projects" }).click();
  await expect(page.getByRole("listitem")).toHaveCount(1);
  await expect(page.getByRole("listitem")).toContainText("2/2 done · DONE");
});

test("[T004] the list reflects the persisted registry across a reload", async ({ page }) => {
  await seedPicker(page, fixturePath("blocked"));
  await page.getByRole("button", { name: "Open project" }).click();
  // Open navigates into the shell (task 009); the reload below returns to the list.
  await expect(page.getByRole("heading", { name: "blocked" })).toBeVisible();

  // Reload the app WITHOUT resetting the fake registry: the previously opened
  // project is still listed, mirroring the SQLite store surviving a restart.
  await page.reload();
  await expect(page.getByRole("listitem")).toHaveCount(1);
  await expect(page.getByRole("listitem")).toContainText("1/2 done · BLOCKED");
});
