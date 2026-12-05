import { expect, test, type Page } from "@playwright/test";

import { expectNoSeriousA11yIssues } from "./axe";

// R12 (task 012, ADR-009) — themes and bundled fonts. Driven against the fake
// backend, which persists the theme choice in localStorage (the UI-layer analogue
// of the real SQLite settings surviving a restart).

type FakeControls = { resetFakeBackend: () => void };

async function waitForFakeBackend(page: Page): Promise<void> {
  await page.waitForFunction(
    () => Boolean((window as unknown as { __fakeBackend?: unknown }).__fakeBackend),
  );
}

async function resetBackend(page: Page): Promise<void> {
  await page.evaluate(() => {
    (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend.resetFakeBackend();
  });
}

async function openSettings(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Settings" }).click();
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
}

function dataTheme(page: Page): Promise<string | null> {
  return page.evaluate(() => document.documentElement.getAttribute("data-theme"));
}

test.beforeEach(async ({ page }) => {
  // Start from a known OS appearance; individual tests emulate as needed.
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/");
  await waitForFakeBackend(page);
  await resetBackend(page);
  // The reset is applied on the next load so the app reads a clean default.
  await page.reload();
  await waitForFakeBackend(page);
});

test("[T012] choosing Light or Dark sets data-theme on <html>", async ({ page }) => {
  await openSettings(page);

  await page.getByTestId("theme-dark").click();
  await expect.poll(() => dataTheme(page)).toBe("dark");
  await expect(page.getByTestId("theme-dark")).toHaveAttribute("aria-checked", "true");

  await page.getByTestId("theme-light").click();
  await expect.poll(() => dataTheme(page)).toBe("light");
  await expect(page.getByTestId("theme-light")).toHaveAttribute("aria-checked", "true");
});

test("[T012] System follows a live OS colour-scheme change", async ({ page }) => {
  await openSettings(page);
  await page.getByTestId("theme-system").click();

  // OS light → resolved light.
  await page.emulateMedia({ colorScheme: "light" });
  await expect.poll(() => dataTheme(page)).toBe("light");

  // OS flips to dark while the app runs → resolved dark, no reload.
  await page.emulateMedia({ colorScheme: "dark" });
  await expect.poll(() => dataTheme(page)).toBe("dark");

  // And back.
  await page.emulateMedia({ colorScheme: "light" });
  await expect.poll(() => dataTheme(page)).toBe("light");
});

test("[T012] the theme choice survives a restart", async ({ page }) => {
  await openSettings(page);
  await page.getByTestId("theme-dark").click();
  await expect.poll(() => dataTheme(page)).toBe("dark");

  // A reload stands in for an app restart (the fake backend persists the choice).
  await page.reload();
  await waitForFakeBackend(page);
  await expect.poll(() => dataTheme(page)).toBe("dark");

  await openSettings(page);
  await expect(page.getByTestId("theme-dark")).toHaveAttribute("aria-checked", "true");
});

test("[T012] fonts load with network blocked and the body font is Inter", async ({ page, context }) => {
  // Block every external request: bundled fonts must still apply (R12).
  await context.route(/^https?:\/\//, (route) => {
    const url = route.request().url();
    if (url.startsWith("http://localhost")) return route.continue();
    return route.abort();
  });

  await page.reload();
  await waitForFakeBackend(page);

  const bodyFont = await page.evaluate(() => getComputedStyle(document.body).fontFamily);
  expect(bodyFont).toContain("Inter");
});

test("[T012] the Appearance controls pass the a11y check in light and dark", async ({ page }) => {
  // Exercises the shared axe helper (used by later tasks on whole screens) and
  // verifies the new theme radiogroup — including the selected state's contrast —
  // in both themes.
  await openSettings(page);
  const appearance = '[aria-label="Appearance"]';

  await page.getByTestId("theme-light").click();
  await expect.poll(() => dataTheme(page)).toBe("light");
  await expectNoSeriousA11yIssues(page, "appearance (light)", appearance);

  await page.getByTestId("theme-dark").click();
  await expect.poll(() => dataTheme(page)).toBe("dark");
  await expectNoSeriousA11yIssues(page, "appearance (dark)", appearance);
});
