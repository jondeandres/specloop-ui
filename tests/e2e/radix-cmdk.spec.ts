import { expect, test, type Locator, type Page } from "@playwright/test";

import { expectNoSeriousA11yIssues } from "./axe";
import { fixturePath, type FixtureWorkspace } from "./fixture-paths";

// R1 + R12 + R13 (task 036, ADR-009/ADR-015) — the dialogs, header/Plan tabs and
// the command palette run on Radix and cmdk: dialogs open/close with the
// keyboard, trap focus and return it; tabs move with the arrow keys; and S0, S1,
// S2 and S8 have no serious a11y issues in both themes. Driven against the fake
// backend (ADR-005).

type RunStep =
  | { kind: "started" }
  | { kind: "iteration"; iteration: number }
  | { kind: "wait-for-stop"; stoppedReason: string };

type FakeControls = {
  resetFakeBackend: () => void;
  setNextFolderPick: (path: string | null) => void;
  setNextRun: (steps: RunStep[]) => void;
};

function fake(page: Page) {
  return {
    reset: () =>
      page.evaluate(() =>
        (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend.resetFakeBackend(),
      ),
    setNextFolderPick: (p: string) =>
      page.evaluate(
        (path) =>
          (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend.setNextFolderPick(path),
        p,
      ),
    setNextRun: (steps: RunStep[]) =>
      page.evaluate(
        (s) => (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend.setNextRun(s),
        steps,
      ),
  };
}

async function waitForFakeBackend(page: Page): Promise<void> {
  await page.waitForFunction(() => Boolean((window as unknown as { __fakeBackend?: unknown }).__fakeBackend));
}

async function openProject(page: Page, fixture: FixtureWorkspace): Promise<void> {
  await fake(page).setNextFolderPick(fixturePath(fixture));
  await page.getByRole("button", { name: "Open project" }).first().click();
  await expect(page.getByTestId("section-tab-plan")).toBeVisible();
}

/** Press Tab `times` times and assert focus never leaves `container`. */
async function expectFocusTrapped(page: Page, container: Locator, times = 8): Promise<void> {
  for (let i = 0; i < times; i++) {
    await page.keyboard.press("Tab");
    const inside = await container.evaluate((el) => el.contains(document.activeElement));
    expect(inside, `focus left the dialog after ${i + 1} Tab(s)`).toBe(true);
  }
  for (let i = 0; i < times; i++) {
    await page.keyboard.press("Shift+Tab");
    const inside = await container.evaluate((el) => el.contains(document.activeElement));
    expect(inside, `focus left the dialog after ${i + 1} Shift+Tab(s)`).toBe(true);
  }
}

function setTheme(page: Page, theme: "light" | "dark") {
  return page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await waitForFakeBackend(page);
  await fake(page).reset();
  await page.reload();
  await waitForFakeBackend(page);
});

test("[T036] the New project dialog opens from the keyboard, traps focus, Esc closes it and returns focus", async ({
  page,
}) => {
  const newButton = page.getByRole("button", { name: "New project" }).first();
  await newButton.focus();
  await page.keyboard.press("Enter");

  const dialog = page.getByTestId("new-project-dialog");
  await expect(dialog).toBeVisible();
  await expect(page.getByRole("dialog", { name: "New project" })).toBeVisible();
  // Focus moved into the dialog and stays there.
  await expect.poll(() => dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  await expectFocusTrapped(page, dialog);

  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(newButton).toBeFocused();
});

test("[T036] the Remove confirmation is an alert dialog that traps focus; Esc cancels and returns focus", async ({
  page,
}) => {
  await openProject(page, "done");
  await page.getByRole("button", { name: "All projects" }).click();
  const remove = page.getByRole("button", { name: /Remove .* from list/ });
  await remove.focus();
  await page.keyboard.press("Enter");

  const dialog = page.getByTestId("remove-project-dialog");
  await expect(dialog).toBeVisible();
  await expect(page.getByRole("alertdialog", { name: /Remove .* from the list\?/ })).toBeVisible();
  await expectFocusTrapped(page, dialog);

  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(remove).toBeFocused();
  // Cancelled: the project is still listed.
  await expect(page.getByTestId("project-row")).toHaveCount(1);
});

test("[T036] the quit confirmation traps focus and Esc keeps the run going", async ({ page }) => {
  await fake(page).setNextRun([
    { kind: "started" },
    { kind: "iteration", iteration: 1 },
    { kind: "wait-for-stop", stoppedReason: "stopped" },
  ]);
  await openProject(page, "in-progress");
  await page.getByTestId("section-tab-impl").click();
  await page.getByTestId("loop-resume").click();
  await expect(page.getByTestId("loop-stop")).toBeVisible();

  await page.evaluate(() => globalThis.dispatchEvent(new Event("specloop:test-close-request")));
  const dialog = page.getByTestId("quit-confirm");
  await expect(dialog).toBeVisible();
  await expect(page.getByRole("alertdialog", { name: "Stop the run and quit?" })).toBeVisible();
  await expectFocusTrapped(page, dialog);

  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("loop-stop")).toBeVisible();
});

test("[T036] the palette is a cmdk combobox in a modal dialog that traps focus", async ({ page }) => {
  await openProject(page, "in-progress");
  await page.keyboard.press("Meta+k");
  const palette = page.getByTestId("command-palette");
  await expect(palette).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Command palette" })).toBeVisible();
  const input = page.getByRole("combobox");
  await expect(input).toBeFocused();
  await expect(palette.locator("[cmdk-root]")).toHaveCount(1);

  await expectFocusTrapped(page, palette, 4);

  // A click on the backdrop closes it.
  await page.mouse.click(5, 5);
  await expect(palette).toHaveCount(0);
});

test("[T036] header and Plan tabs are Radix tabs: arrow keys move and select", async ({ page }) => {
  await openProject(page, "in-progress");

  const plan = page.getByTestId("section-tab-plan");
  const tasks = page.getByTestId("section-tab-tasks");
  const impl = page.getByTestId("section-tab-impl");
  await expect(page.getByRole("tablist", { name: "Sections" })).toBeVisible();
  await expect(plan).toHaveAttribute("aria-selected", "true");

  await plan.focus();
  await page.keyboard.press("ArrowRight");
  await expect(tasks).toBeFocused();
  await expect(tasks).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("tabpanel", { name: /Tasks/ })).toBeVisible();

  await page.keyboard.press("ArrowRight");
  await expect(impl).toHaveAttribute("aria-selected", "true");
  // Wraps around.
  await page.keyboard.press("ArrowRight");
  await expect(plan).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowLeft");
  await expect(impl).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Home");
  await expect(plan).toHaveAttribute("aria-selected", "true");

  // Plan sub-tabs.
  const chat = page.getByTestId("plan-tab-chat");
  const spec = page.getByTestId("plan-tab-spec");
  const arch = page.getByTestId("plan-tab-arch");
  await chat.focus();
  await page.keyboard.press("ArrowRight");
  await expect(spec).toBeFocused();
  await expect(spec).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("plan-chat")).toHaveCount(0);
  await page.keyboard.press("ArrowRight");
  await expect(arch).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("End");
  await page.keyboard.press("Home");
  await expect(chat).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("plan-chat")).toBeVisible();
});

test("[T036] S0, S1, S2 and S8 have no serious accessibility issues in both themes", async ({
  page,
}) => {
  for (const theme of ["light", "dark"] as const) {
    await page.goto("/");
    await waitForFakeBackend(page);
    await fake(page).reset();
    await page.reload();
    await waitForFakeBackend(page);
    await setTheme(page, theme);

    // S1 — New project dialog (on the empty home).
    await page.getByRole("button", { name: "New project" }).first().click();
    await expect(page.getByTestId("new-project-dialog")).toBeVisible();
    await expectNoSeriousA11yIssues(page, `S1 new project (${theme})`);
    await page.keyboard.press("Escape");

    // S2 — Plan chat of an opened project.
    await openProject(page, "in-progress");
    await expect(page.getByTestId("plan-chat")).toBeVisible();
    await expectNoSeriousA11yIssues(page, `S2 plan (${theme})`);

    // S8 — the palette.
    await page.keyboard.press("Meta+k");
    await expect(page.getByTestId("command-palette")).toBeVisible();
    await expectNoSeriousA11yIssues(page, `S8 palette (${theme})`);
    await page.keyboard.press("Escape");

    // S0 — home with a project; S1 — the remove confirmation.
    await page.getByRole("button", { name: "All projects" }).click();
    await expect(page.getByTestId("project-row")).toHaveCount(1);
    await expectNoSeriousA11yIssues(page, `S0 home (${theme})`);
    await page.getByRole("button", { name: /Remove .* from list/ }).click();
    await expect(page.getByTestId("remove-project-dialog")).toBeVisible();
    await expectNoSeriousA11yIssues(page, `S1 remove (${theme})`);
    await page.keyboard.press("Escape");
  }
});
