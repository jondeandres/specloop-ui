import { expect, test } from "@playwright/test";

test("[T002] app shell renders", async ({ page }) => {
  await page.goto("/");
  // The always-visible project rail is the app shell (task 013 restyle).
  await expect(page.getByRole("navigation", { name: /projects/i })).toBeVisible();
});
