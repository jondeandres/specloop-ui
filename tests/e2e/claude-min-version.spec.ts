import { expect, test, type Page } from "@playwright/test";

import { fixturePath } from "./fixture-paths";

// R4 (task 034, ADR-013 amendment / D018) — a claude older than the minimum
// version cannot honor the spec hold's `onFailure: "block"`, so the SDK would
// refuse every plan session at startup. Settings and the Plan chat instead show
// "Update Claude Code to ≥ <min>". Driven against the fake backend's mirror of
// `tools::check_claude_version`.

type FakeShellQuery = {
  node?: string | null;
  claude?: string | null;
  nodeVersion?: string | null;
  claudeVersion?: string | null;
};

type FakeControls = {
  resetFakeBackend: () => void;
  setFakeShellQuery: (q: FakeShellQuery) => void;
  setNextFolderPick: (path: string | null) => void;
};

/** Reset the backend and seed the (fake) `claude --version` output. */
async function seedClaudeVersion(page: Page, claudeVersion: string): Promise<void> {
  await page.evaluate((v) => {
    const f = (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend;
    f.resetFakeBackend();
    f.setFakeShellQuery({ claudeVersion: v });
  }, claudeVersion);
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => Boolean((window as unknown as { __fakeBackend?: unknown }).__fakeBackend));
});

test("[T034] Settings shows 'Update Claude Code' for a claude older than the minimum", async ({ page }) => {
  await seedClaudeVersion(page, "2.1.197 (Claude Code)");

  await page.getByRole("button", { name: "Settings" }).click();
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("Update Claude Code to ≥ 2.1.337");
  await expect(alert).toContainText("found 2.1.197");
  await expect(alert).toContainText("Too old");
  await expect(page.getByTestId("resolved-claude")).toHaveCount(0);
});

test("[T034] Settings shows the resolved paths for a claude at the minimum", async ({ page }) => {
  await seedClaudeVersion(page, "2.1.337 (Claude Code)");

  await page.getByRole("button", { name: "Settings" }).click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByTestId("resolved-claude")).toHaveText("/usr/local/bin/claude");
});

test("[T034] the Plan chat shows 'Update Claude Code' instead of starting a turn", async ({ page }) => {
  await seedClaudeVersion(page, "2.1.197 (Claude Code)");
  await page.evaluate((p) => {
    (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend.setNextFolderPick(p);
  }, fixturePath("spec-only"));
  await page.getByRole("button", { name: "Open project" }).first().click();
  await expect(page.getByTestId("plan-chat")).toBeVisible();

  await page.getByLabel("Message").fill("Add a requirement");
  await page.getByTestId("chat-send").click();

  const alert = page.getByTestId("plan-chat").getByRole("alert");
  await expect(alert).toContainText("Update Claude Code to ≥ 2.1.337 (found 2.1.197)");
});
