import { expect, test, type Page } from "@playwright/test";

import { expectNoSeriousA11yIssues } from "./axe";
import { fixturePath } from "./fixture-paths";

// R3 + R12 (task 019) — commenting on spans of the rendered spec (prototype S3),
// driven against the fake backend (ADR-005). The `in-progress` fixture has a
// docs/spec.md with distinct sentences under R1 and R2 to anchor comments to.
// Covers: select → Comment popover → marked span + margin card; edit; delete;
// persistence across reload; a spec change that removes a quote → detached.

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

/** Add the in-progress fixture (enters its shell) and open Plan › Spec. */
async function openSpec(page: Page): Promise<string> {
  const path = fixturePath("in-progress");
  await page.evaluate((p) => {
    const f = (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend;
    f.resetFakeBackend();
    f.setNextFolderPick(p);
  }, path);
  await page.getByRole("button", { name: "Open project" }).first().click();
  await page.getByTestId("plan-tab-spec").click();
  await expect(page.getByTestId("spec-view")).toBeVisible();
  return path;
}

/**
 * Select `quote` inside the rendered spec and fire `mouseup`, exactly as a user's
 * drag-select would — the component reads `window.getSelection()` on mouseup and
 * shows the popover. Finds the text in the article's text nodes and sets a Range.
 */
async function selectInSpec(page: Page, quote: string): Promise<void> {
  await page.evaluate((q) => {
    const article = document.querySelector('[data-testid="spec-view"]')!;
    const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
    let node: Text | null = null;
    let index = -1;
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const i = (n.textContent ?? "").indexOf(q);
      if (i !== -1) {
        node = n as Text;
        index = i;
        break;
      }
    }
    if (!node) throw new Error(`quote not found in spec: ${q}`);
    const range = document.createRange();
    range.setStart(node, index);
    range.setEnd(node, index + q.length);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);
    article.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  }, quote);
}

/** Add a comment on `quote` with `body`, leaving the new card saved. */
async function addComment(page: Page, quote: string, body: string): Promise<void> {
  await selectInSpec(page, quote);
  await page.getByTestId("add-comment").click();
  const input = page.getByTestId("comment-input");
  await expect(input).toBeVisible();
  await input.fill(body);
  await page.getByTestId("comment-save").click();
  await expect(page.getByTestId("comment-input")).toHaveCount(0);
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await waitForFakeBackend(page);
});

test("[T019] selecting text and commenting marks the span and shows the comment", async ({
  page,
}) => {
  await openSpec(page);

  // No popover and no comments to start.
  await expect(page.getByTestId("selection-popover")).toHaveCount(0);
  await expect(page.getByTestId("spec-comment")).toHaveCount(0);

  await selectInSpec(page, "appends an item to the store");
  await expect(page.getByTestId("selection-popover")).toBeVisible();

  await page.getByTestId("add-comment").click();
  const input = page.getByTestId("comment-input");
  await expect(input).toBeVisible();
  await input.fill("Does it dedupe?");
  await page.getByTestId("comment-save").click();

  // The commented span is marked in the doc and the card shows the quote + body.
  const mark = page.getByTestId("spec-mark");
  await expect(mark).toHaveText("appends an item to the store");
  const card = page.getByTestId("spec-comment");
  await expect(card).toHaveCount(1);
  await expect(card.locator("q")).toHaveText("appends an item to the store");
  await expect(card.getByTestId("comment-body")).toHaveText("Does it dedupe?");
  // It carries the section it sits under (R1).
  await expect(card.locator(".ft")).toContainText("R1");
});

test("[T019] clicking a mark highlights its card", async ({ page }) => {
  await openSpec(page);
  await addComment(page, "appends an item to the store", "about add");
  await addComment(page, "persists it", "about done");

  const cards = page.getByTestId("spec-comment");
  await expect(cards).toHaveCount(2);

  // Click the mark for the second comment's span; its card becomes active (`on`).
  await page.getByTestId("spec-mark").filter({ hasText: "persists it" }).click();
  const activeCard = cards.filter({ has: page.locator("q", { hasText: "persists it" }) });
  await expect(activeCard).toHaveClass(/\bon\b/);
});

test("[T019] a comment can be edited and deleted", async ({ page }) => {
  await openSpec(page);
  await addComment(page, "appends an item to the store", "first draft");

  const card = page.getByTestId("spec-comment");
  // Edit.
  await card.getByTestId("comment-edit").click();
  const input = page.getByTestId("comment-input");
  await input.fill("edited text");
  await page.getByTestId("comment-save").click();
  await expect(card.getByTestId("comment-body")).toHaveText("edited text");

  // Delete.
  await card.getByTestId("comment-delete").click();
  await expect(page.getByTestId("spec-comment")).toHaveCount(0);
  await expect(page.getByTestId("spec-mark")).toHaveCount(0);
});

test("[T019] comments survive a reload (persistence)", async ({ page }) => {
  await openSpec(page);
  await addComment(page, "appends an item to the store", "remember me");
  await expect(page.getByTestId("spec-comment")).toHaveCount(1);

  // Reload the app; the fake store (localStorage) stands in for SQLite surviving
  // a restart. Re-open the same project's Spec tab and the comment is still there.
  await page.reload();
  await waitForFakeBackend(page);
  await page.getByTestId("project-rail-item").first().click();
  await page.getByTestId("plan-tab-spec").click();

  const card = page.getByTestId("spec-comment");
  await expect(card).toHaveCount(1);
  await expect(card.getByTestId("comment-body")).toHaveText("remember me");
  await expect(page.getByTestId("spec-mark")).toHaveText("appends an item to the store");
});

test("[T019] a spec change that removes the quoted text detaches the comment", async ({ page }) => {
  const path = await openSpec(page);
  await addComment(page, "appends an item to the store", "still relevant?");
  await expect(page.getByTestId("spec-mark")).toHaveCount(1);
  await expect(page.getByTestId("detached-pill")).toHaveCount(0);

  // Simulate the spec changing on disk so the quoted span no longer exists.
  await page.evaluate((p) => {
    const f = (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend;
    const base = f.getFixtureWorkspace(p)!;
    const changed: Workspace = {
      ...base,
      spec_markdown: "# Todo CLI — Specification\n\n## 3. Requirements\n\n### R1 — Add and list todos\n\nThe add command was rewritten and no longer appends.\n",
    };
    f.setWorkspaceOverride(p, changed);
    void f.emitWorkspaceChanged(p);
  }, path);

  // The comment is kept but shown detached: dashed card + Detached pill, no mark.
  const card = page.getByTestId("spec-comment");
  await expect(card).toHaveCount(1);
  await expect(card).toHaveClass(/\bdet\b/);
  await expect(page.getByTestId("detached-pill")).toBeVisible();
  await expect(page.getByTestId("spec-mark")).toHaveCount(0);
});

test("[T019] the Spec viewer with comments (S3) passes the a11y check in both themes", async ({
  page,
}) => {
  await openSpec(page);
  await addComment(page, "appends an item to the store", "a note");

  await setTheme(page, "light");
  await expect.poll(() => dataTheme(page)).toBe("light");
  await expectNoSeriousA11yIssues(page, "spec comments S3 (light)");

  await setTheme(page, "dark");
  await expect.poll(() => dataTheme(page)).toBe("dark");
  await expectNoSeriousA11yIssues(page, "spec comments S3 (dark)");
});

function dataTheme(page: Page): Promise<string | null> {
  return page.evaluate(() => document.documentElement.getAttribute("data-theme"));
}

/** Set the theme via Settings, then return to the in-progress project's Spec tab. */
async function setTheme(page: Page, theme: "light" | "dark"): Promise<void> {
  await page.getByTestId("settings-open").click();
  await page.getByTestId(`theme-${theme}`).click();
  await page.getByTestId("project-rail-item").first().click();
  await page.getByTestId("plan-tab-spec").click();
  await expect(page.getByTestId("spec-view")).toBeVisible();
}
