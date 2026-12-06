import { expect, test, type Page } from "@playwright/test";

import { expectNoSeriousA11yIssues } from "./axe";
import { fixturePath } from "./fixture-paths";

// R3 + R12 (task 020) — the S3 send-comments tray: send all open comments, or a
// chosen subset, to the Plan chat as one message listing each quote, its section
// and the comment text. Driven against the fake backend (ADR-005): posting a turn
// persists the user message, so the Chat tab shows it as a `chat-user` bubble.

type Workspace = { spec_markdown: string | null; [k: string]: unknown };

type FakeControls = {
  resetFakeBackend: () => void;
  setNextFolderPick: (path: string | null) => void;
};

async function waitForFakeBackend(page: Page): Promise<void> {
  await page.waitForFunction(
    () => Boolean((window as unknown as { __fakeBackend?: unknown }).__fakeBackend),
  );
}

/** Add the in-progress fixture (enters its shell) and open Plan › Spec. */
async function openSpec(page: Page): Promise<void> {
  const path = fixturePath("in-progress");
  await page.evaluate((p) => {
    const f = (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend;
    f.resetFakeBackend();
    f.setNextFolderPick(p);
  }, path);
  await page.getByRole("button", { name: "Open project" }).first().click();
  await page.getByTestId("plan-tab-spec").click();
  await expect(page.getByTestId("spec-view")).toBeVisible();
}

/** Select `quote` inside the rendered spec and fire `mouseup` (as task 019 does). */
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

test("[T020] the tray counts the open comments", async ({ page }) => {
  await openSpec(page);

  // No tray until there is at least one comment.
  await expect(page.getByTestId("send-comments")).toHaveCount(0);

  await addComment(page, "appends an item to the store", "Does it dedupe?");
  const tray = page.getByTestId("send-comments");
  await expect(tray).toContainText("1 open comment");

  await addComment(page, "persists it", "Where to?");
  await expect(tray).toContainText("2 open comments");
});

test("[T020] Send all posts one chat message with every quote, section and comment", async ({
  page,
}) => {
  await openSpec(page);
  await addComment(page, "appends an item to the store", "Does it dedupe?");
  await addComment(page, "persists it", "Where to?");

  await page.getByTestId("send-all").click();

  // Switches to Chat and posts exactly one user turn carrying both comments.
  await expect(page.getByTestId("plan-chat")).toBeVisible();
  const userTurns = page.getByTestId("chat-user");
  await expect(userTurns).toHaveCount(1);
  const message = userTurns.first();
  await expect(message).toContainText("appends an item to the store");
  await expect(message).toContainText("R1 — Add and list todos");
  await expect(message).toContainText("Does it dedupe?");
  await expect(message).toContainText("persists it");
  await expect(message).toContainText("R2 — Complete a todo");
  await expect(message).toContainText("Where to?");
});

test("[T020] Choose… sends only the selected subset as one message", async ({ page }) => {
  await openSpec(page);
  await addComment(page, "appends an item to the store", "about add");
  await addComment(page, "persists it", "about done");

  // Enter Choose… mode; deselect the first comment, send the rest.
  await page.getByTestId("send-choose").click();
  const picks = page.getByTestId("comment-pick");
  await expect(picks).toHaveCount(2);
  // Cards keep stored order (add first, done second); untick the first.
  await picks.first().uncheck();
  await expect(page.getByTestId("send-comments")).toContainText("1 selected");

  await page.getByTestId("send-selected").click();

  const userTurns = page.getByTestId("chat-user");
  await expect(userTurns).toHaveCount(1);
  const message = userTurns.first();
  await expect(message).toContainText("persists it");
  await expect(message).toContainText("about done");
  // The unticked comment is not in the message.
  await expect(message).not.toContainText("appends an item to the store");
  await expect(message).not.toContainText("about add");
});

test("[T020] the send-comments tray (S3) passes the a11y check in both themes", async ({
  page,
}) => {
  await openSpec(page);
  await addComment(page, "appends an item to the store", "a note");

  await setTheme(page, "light");
  await expect.poll(() => dataTheme(page)).toBe("light");
  await expect(page.getByTestId("send-comments")).toBeVisible();
  await expectNoSeriousA11yIssues(page, "send-comments tray S3 (light)");

  await setTheme(page, "dark");
  await expect.poll(() => dataTheme(page)).toBe("dark");
  await expectNoSeriousA11yIssues(page, "send-comments tray S3 (dark)");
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
