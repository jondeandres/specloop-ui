import { expect, test, type Page } from "@playwright/test";

import { expectNoSeriousA11yIssues } from "./axe";
import { fixturePath, type FixtureWorkspace } from "./fixture-paths";

// R3 + R12 (task 018) — the Spec viewer in the Plan section (prototype S3),
// driven against the fake backend (ADR-005). The `in-progress` fixture has a rich
// docs/spec.md (headings, a GFM table, lists, code) so it exercises the rendered
// markdown and the S3 layout; the `empty` fixture has no docs/spec.md so it shows
// the S3 empty state. Comments (R3's second half) arrive in task 019, so this
// only covers rendering, the empty state, the live re-render and the layout.

type Workspace = { spec_markdown: string | null; [k: string]: unknown };

type FakeControls = {
  resetFakeBackend: () => void;
  setNextFolderPick: (path: string | null) => void;
  setWorkspaceOverride: (path: string, workspace: Workspace) => void;
  emitWorkspaceChanged: (path: string) => Promise<void>;
  getFixtureWorkspace: (path: string) => Workspace | null;
};

async function waitForFakeBackend(page: Page): Promise<void> {
  await page.waitForFunction(
    () => Boolean((window as unknown as { __fakeBackend?: unknown }).__fakeBackend),
  );
}

/** Add a fixture workspace (which enters its shell) and open its Plan › Spec tab. */
async function openSpec(page: Page, fixture: FixtureWorkspace): Promise<string> {
  const path = fixturePath(fixture);
  await page.evaluate((p) => {
    const f = (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend;
    f.resetFakeBackend();
    f.setNextFolderPick(p);
  }, path);

  // Open enters the project's shell directly (task 009); Plan is the default section.
  await page.getByRole("button", { name: "Open project" }).first().click();
  await page.getByTestId("plan-tab-spec").click();
  return path;
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await waitForFakeBackend(page);
});

test("[T018] the spec renders as markdown with headings, a table and lists", async ({ page }) => {
  await openSpec(page, "in-progress");

  const view = page.getByTestId("spec-view");
  await expect(view).toBeVisible();

  // Headings from the fixture spec.
  await expect(view.getByRole("heading", { level: 1 })).toContainText("Todo CLI");
  await expect(view.getByRole("heading", { name: "Requirements" })).toBeVisible();
  await expect(view.getByRole("heading", { name: /R1 — Add and list todos/ })).toBeVisible();

  // The GFM Repositories table renders as a real table with its header cells.
  const table = view.getByRole("table");
  await expect(table).toBeVisible();
  await expect(table.getByRole("columnheader", { name: "name" })).toBeVisible();
  await expect(table.getByRole("columnheader", { name: "base branch" })).toBeVisible();
  await expect(table.getByRole("cell", { name: "todo-cli", exact: true })).toBeVisible();

  // Lists render as list items.
  await expect(view.getByRole("listitem").filter({ hasText: /todo add/ })).toBeVisible();

  // No comment UI yet (task 019) — but the 300px margin is part of the S3 layout.
  await expect(page.getByTestId("comment-margin")).toBeVisible();
});

test("[T018] a workspace with no spec.md shows the S3 empty state linking to the chat", async ({
  page,
}) => {
  await openSpec(page, "empty");

  const empty = page.getByTestId("spec-empty");
  await expect(empty).toBeVisible();
  await expect(empty).toContainText("docs/spec.md");
  await expect(page.getByTestId("spec-view")).toHaveCount(0);

  // The empty state invites the user to the chat: clicking it switches to the
  // Chat sub-tab (which, for a project with no conversation, is S2 empty).
  await empty.getByRole("button", { name: /chat/i }).click();
  await expect(page.getByTestId("plan-tab-chat")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("plan-chat")).toBeVisible();
});

test("[T018] an external spec change re-renders the view without a reload", async ({ page }) => {
  const path = await openSpec(page, "in-progress");

  await expect(page.getByTestId("spec-view").getByRole("heading", { level: 1 })).toContainText(
    "Todo CLI",
  );

  // Simulate docs/spec.md changing on disk: push a new spec_markdown, then fire
  // the watcher event. The shell refetches the workspace and the view re-renders.
  await page.evaluate((p) => {
    const f = (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend;
    const base = f.getFixtureWorkspace(p)!;
    const changed: Workspace = {
      ...base,
      spec_markdown: "# Rewritten Spec\n\n## New Section\n\nFresh content from the loop.",
    };
    f.setWorkspaceOverride(p, changed);
    void f.emitWorkspaceChanged(p);
  }, path);

  const view = page.getByTestId("spec-view");
  await expect(view.getByRole("heading", { level: 1 })).toContainText("Rewritten Spec");
  await expect(view).toContainText("Fresh content from the loop.");
});

test("[T018] a spec that is deleted falls back to the empty state", async ({ page }) => {
  const path = await openSpec(page, "in-progress");
  await expect(page.getByTestId("spec-view")).toBeVisible();

  await page.evaluate((p) => {
    const f = (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend;
    const base = f.getFixtureWorkspace(p)!;
    f.setWorkspaceOverride(p, { ...base, spec_markdown: null });
    void f.emitWorkspaceChanged(p);
  }, path);

  await expect(page.getByTestId("spec-empty")).toBeVisible();
  await expect(page.getByTestId("spec-view")).toHaveCount(0);
});

test("[T018] the Spec viewer (S3) passes the a11y check in light and dark", async ({ page }) => {
  await openSpec(page, "in-progress");

  await setTheme(page, "in-progress", "light");
  await expect.poll(() => dataTheme(page)).toBe("light");
  await expectNoSeriousA11yIssues(page, "spec S3 (light)");

  await setTheme(page, "in-progress", "dark");
  await expect.poll(() => dataTheme(page)).toBe("dark");
  await expectNoSeriousA11yIssues(page, "spec S3 (dark)");
});

function dataTheme(page: Page): Promise<string | null> {
  return page.evaluate(() => document.documentElement.getAttribute("data-theme"));
}

/** Set the theme via the Settings radiogroup, then return to the Spec tab. */
async function setTheme(page: Page, fixture: FixtureWorkspace, theme: "light" | "dark"): Promise<void> {
  await page.getByTestId("settings-open").click();
  await page.getByTestId(`theme-${theme}`).click();
  await page.getByRole("button", { name: "All projects" }).click();
  await openSpec(page, fixture);
}
