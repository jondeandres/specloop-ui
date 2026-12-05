import { expect, test } from "@playwright/test";

test("[T002] app shell renders", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: /specloop ui/i })).toBeVisible();
});
