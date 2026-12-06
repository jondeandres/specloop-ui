import { expect, test, type Page } from "@playwright/test";

// R? (task 011, ADR-007) — the tool settings panel. Reachable from the project
// list, it shows the resolved node/claude paths, lets the user override them,
// and shows the typed error when a tool is missing. Driven against the fake
// backend's resolver mirror (ADR-005).

type FakeShellQuery = { node?: string | null; claude?: string | null; nodeVersion?: string | null };

type FakeControls = {
  resetFakeBackend: () => void;
  setFakeShellQuery: (q: FakeShellQuery) => void;
};

async function waitForFakeBackend(page: Page): Promise<void> {
  await page.waitForFunction(
    () => Boolean((window as unknown as { __fakeBackend?: unknown }).__fakeBackend),
  );
}

/** Reset the backend and seed what the (fake) login shell reports. */
async function seedShell(page: Page, query: FakeShellQuery): Promise<void> {
  await page.evaluate((q) => {
    const f = (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend;
    f.resetFakeBackend();
    f.setFakeShellQuery(q);
  }, query);
}

async function openSettings(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Settings" }).click();
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await waitForFakeBackend(page);
});

test("[T011] the settings panel shows the resolved node and claude paths", async ({ page }) => {
  await seedShell(page, {
    node: "/home/u/.nvm/node/bin/node",
    claude: "/home/u/.nvm/node/bin/claude",
    nodeVersion: "v20.18.1",
  });

  await openSettings(page);
  await expect(page.getByTestId("resolved-node")).toHaveText("/home/u/.nvm/node/bin/node");
  await expect(page.getByTestId("resolved-claude")).toHaveText("/home/u/.nvm/node/bin/claude");

  // The rail's "All projects" returns to the home screen.
  await page.getByRole("button", { name: "All projects" }).click();
  await expect(page.getByRole("heading", { name: /^projects$/i })).toBeVisible();
});

test("[T011] a missing tool shows a typed error naming the setting", async ({ page }) => {
  // claude not on the login shell's PATH.
  await seedShell(page, {
    node: "/usr/bin/node",
    claude: null,
    nodeVersion: "v20.0.0",
  });

  await openSettings(page);
  await expect(page.getByRole("alert")).toContainText("could not find claude");
  await expect(page.getByTestId("resolved-node")).toHaveCount(0);
});

test("[T011] setting an override resolves the previously-missing tool", async ({ page }) => {
  await seedShell(page, {
    node: "/usr/bin/node",
    claude: null,
    nodeVersion: "v20.0.0",
  });

  await openSettings(page);
  await expect(page.getByRole("alert")).toContainText("could not find claude");

  // Override claude's path and save.
  await page.getByLabel("claude path override").fill("/opt/claude");
  await page.getByRole("button", { name: "Save overrides" }).click();

  // The error is gone and both resolved paths show.
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByTestId("resolved-node")).toHaveText("/usr/bin/node");
  await expect(page.getByTestId("resolved-claude")).toHaveText("/opt/claude");
});
