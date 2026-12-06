import { expect, test, type Page } from "@playwright/test";

import { fixturePath } from "./fixture-paths";

// R12 (task 038) — gaps found in the final criteria audit: the theme can be
// changed from the rail (not only Settings/palette), and every keyboard-focused
// control shows a visible focus ring, including the Plan chat composer.

type FakeControls = { resetFakeBackend: () => void; setNextFolderPick: (p: string | null) => void };

async function waitForFakeBackend(page: Page): Promise<void> {
  await page.waitForFunction(() => Boolean((window as unknown as { __fakeBackend?: unknown }).__fakeBackend));
}

function dataTheme(page: Page): Promise<string | null> {
  return page.evaluate(() => document.documentElement.getAttribute("data-theme"));
}

/** Tab through the page; for each focused control, report whether it (or the
 *  composer around it) draws a visible outline. Returns the controls without one. */
async function controlsWithoutFocusRing(page: Page, steps: number): Promise<string[]> {
  const missing: string[] = [];
  for (let i = 0; i < steps; i++) {
    await page.keyboard.press("Tab");
    const result = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return null;
      const visible = (node: Element) => {
        const s = getComputedStyle(node);
        return s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0;
      };
      const ok = visible(el) || (el.parentElement !== null && visible(el.parentElement));
      const name = el.getAttribute("aria-label") ?? el.textContent?.trim().slice(0, 40) ?? el.tagName;
      return { ok, name: `${el.tagName.toLowerCase()} "${name}"` };
    });
    if (result && !result.ok) missing.push(result.name);
  }
  return missing;
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/");
  await waitForFakeBackend(page);
  await page.evaluate(() => {
    (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend.resetFakeBackend();
  });
  await page.reload();
  await waitForFakeBackend(page);
});

test("[T038] the rail Theme control cycles Light → Dark → System and persists", async ({ page }) => {
  const control = page.getByRole("button", { name: /^Theme:/ });
  await expect(control).toHaveText(/System/);

  await control.click();
  await expect(control).toHaveText(/Light/);
  await expect.poll(() => dataTheme(page)).toBe("light");

  await control.click();
  await expect(control).toHaveText(/Dark/);
  await expect.poll(() => dataTheme(page)).toBe("dark");

  await page.reload();
  await waitForFakeBackend(page);
  await expect(page.getByRole("button", { name: /^Theme:/ })).toHaveText(/Dark/);
  await expect.poll(() => dataTheme(page)).toBe("dark");
});

test("[T038] every keyboard-focused control on home shows a focus ring", async ({ page }) => {
  expect(await controlsWithoutFocusRing(page, 25)).toEqual([]);
});

test("[T038] every keyboard-focused control in Plan › Chat shows a focus ring, composer included", async ({
  page,
}) => {
  await page.evaluate((p) => {
    (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend.setNextFolderPick(p);
  }, fixturePath("spec-only"));
  await page.getByRole("button", { name: "Open project" }).first().click();
  await expect(page.getByTestId("plan-chat")).toBeVisible();

  expect(await controlsWithoutFocusRing(page, 40)).toEqual([]);

  await page.getByRole("textbox", { name: "Message" }).focus();
  const composerOutline = await page
    .getByRole("textbox", { name: "Message" })
    .evaluate((el) => getComputedStyle(el.parentElement as Element).outlineStyle);
  expect(composerOutline).not.toBe("none");
});
