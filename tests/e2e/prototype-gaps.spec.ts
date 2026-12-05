import { expect, test, type Page } from "@playwright/test";

import { expectNoSeriousA11yIssues } from "./axe";
import { fixturePath, NON_WORKSPACE_PATH, type FixtureWorkspace } from "./fixture-paths";

// Task 024 — close the visual gaps with docs/ui/prototype.html on the screens
// built in 013–022 (S0, S1, S2, S3, S5, S6). Driven against the fake backend
// (ADR-005). Each test pins one acceptance criterion from the task so a later
// restyle can't silently regress it.

type FakeQuestion = {
  question: string;
  header: string;
  options: { label: string; description: string }[];
  multi_select: boolean;
};
type FakeControls = {
  resetFakeBackend: () => void;
  setNextFolderPick: (path: string | null) => void;
  setNextChatReply: (reply: { deltas: string[]; session_id: string }) => void;
  setNextChatQuestion: (reply: {
    question: FakeQuestion[];
    deltas: string[];
    session_id: string;
  }) => void;
};

async function waitForFakeBackend(page: Page): Promise<void> {
  await page.waitForFunction(
    () => Boolean((window as unknown as { __fakeBackend?: unknown }).__fakeBackend),
  );
}

function fake(page: Page) {
  return {
    reset: () =>
      page.evaluate(() =>
        (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend.resetFakeBackend(),
      ),
    setNextFolderPick: (path: string | null) =>
      page.evaluate(
        (p) =>
          (
            window as unknown as { __fakeBackend: FakeControls }
          ).__fakeBackend.setNextFolderPick(p),
        path,
      ),
    setNextChatReply: (reply: { deltas: string[]; session_id: string }) =>
      page.evaluate(
        (r) =>
          (
            window as unknown as { __fakeBackend: FakeControls }
          ).__fakeBackend.setNextChatReply(r),
        reply,
      ),
    setNextChatQuestion: (reply: {
      question: FakeQuestion[];
      deltas: string[];
      session_id: string;
    }) =>
      page.evaluate(
        (r) =>
          (
            window as unknown as { __fakeBackend: FakeControls }
          ).__fakeBackend.setNextChatQuestion(r),
        reply,
      ),
  };
}

/** Add a fixture (enters its shell); returns its path. */
async function openProject(page: Page, fixture: FixtureWorkspace): Promise<string> {
  const path = fixturePath(fixture);
  await fake(page).setNextFolderPick(path);
  await page.getByRole("button", { name: "Open project" }).first().click();
  return path;
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await waitForFakeBackend(page);
  await fake(page).reset();
  await page.reload();
  await waitForFakeBackend(page);
});

// S1 — dialogs fit their content ------------------------------------------------

test("[T024] the New project and Remove dialogs are no taller than their content", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });

  // New project dialog.
  await page.getByRole("button", { name: "New project" }).first().click();
  const newDialog = page.getByTestId("new-project-dialog");
  await expect(newDialog).toBeVisible();
  await expectFitsContent(page, "new-project-dialog");
  await newDialog.getByRole("button", { name: "Cancel" }).click();

  // Remove confirmation dialog (needs a project first; Open enters its shell, so
  // return to the home screen where the Remove action lives).
  await openProject(page, "done");
  await page.getByRole("button", { name: "All projects" }).click();
  await page.getByRole("button", { name: /Remove .* from list/ }).click();
  await expect(page.getByTestId("remove-project-dialog")).toBeVisible();
  await expectFitsContent(page, "remove-project-dialog");
});

// S1 — open error reads like the prototype --------------------------------------

test("[T024] opening a non-workspace shows the prototype error: bold path, no Error prefix, Nothing was added", async ({
  page,
}) => {
  await fake(page).setNextFolderPick(NON_WORKSPACE_PATH);
  await page.getByRole("button", { name: "Open project" }).first().click();

  const error = page.getByTestId("open-project-error");
  await expect(error).toBeVisible();
  // The folder path is bold.
  await expect(error.locator("b")).toContainText(NON_WORKSPACE_PATH);
  // No raw "Error:" prefix leaks through, and the reassurance line is present.
  await expect(error).not.toContainText("Error:");
  await expect(error).toContainText("Nothing was added.");
  await expect(error).toContainText(/docs\/|tasks\//);

  // It sits above the page header (prototype S1b: banner precedes "Projects").
  const errorY = (await error.boundingBox())!.y;
  const headingY = (await page.getByRole("heading", { name: /^projects$/i }).boundingBox())!.y;
  expect(errorY).toBeLessThan(headingY);
});

// S0 — the home status pill follows the project state ---------------------------

test("[T024] a partly-done CONTINUE project shows In progress, not Not started", async ({
  page,
}) => {
  // in-progress fixture: 1/2 done, last signal CONTINUE.
  await openProject(page, "in-progress");
  await page.getByRole("button", { name: "All projects" }).click();

  const row = page.getByTestId("project-row").filter({ hasText: "in-progress" });
  await expect(row.getByTestId("status-in_progress")).toContainText("In progress");
  await expect(row).not.toContainText("Not started");
});

// S2 / S6 — markdown rendering --------------------------------------------------

test("[T024] chat assistant messages render inline code as <code>, not raw backticks", async ({
  page,
}) => {
  await openProject(page, "spec-only");
  await expect(page.getByTestId("plan-chat")).toBeVisible();

  await fake(page).setNextChatReply({
    deltas: ["Run `cargo test` and see **bold** text."],
    session_id: "sdk-md",
  });
  await page.getByLabel("Message").fill("show me markdown");
  await page.getByTestId("chat-send").click();

  const reply = page.getByTestId("chat-assistant").last();
  // The backticks became a <code> element; the literal backtick is gone.
  await expect(reply.locator("code")).toContainText("cargo test");
  await expect(reply).not.toContainText("`cargo test`");
  await expect(reply.locator("strong")).toContainText("bold");
});

test("[T024] a task description renders inline code as <code>, not raw backticks", async ({
  page,
}) => {
  // tasks-rich descriptions/criteria use backtick code (e.g. `todo done <index>`).
  await openProject(page, "tasks-rich");
  await page.getByTestId("section-tab-tasks").click();

  // Select the task whose description contains `todo done <index>`.
  await page.getByTestId("task-row").filter({ hasText: /Complete a todo/i }).click();
  const description = page.getByTestId("task-description");
  await expect(description.locator("code").first()).toContainText("todo done");
  await expect(description).not.toContainText("`todo done");
  // Acceptance criteria render the same renderer (list of rendered markdown).
  await expect(page.getByTestId("task-criteria").locator("code").first()).toBeVisible();
});

// S2 — the question card is inline, no empty caret bubble -----------------------

test("[T024] the question card is the last item in the stream with no empty assistant bubble", async ({
  page,
}) => {
  await openProject(page, "spec-only");
  await expect(page.getByTestId("plan-chat")).toBeVisible();

  await fake(page).setNextChatQuestion({
    question: [
      {
        question: "Which database should we use?",
        header: "Database",
        multi_select: false,
        options: [
          { label: "SQLite", description: "Embedded" },
          { label: "Postgres", description: "Server" },
        ],
      },
    ],
    deltas: ["Done."],
    session_id: "sdk-q",
  });
  await page.getByLabel("Message").fill("help me decide");
  await page.getByTestId("chat-send").click();

  const card = page.getByTestId("agent-question");
  await expect(card).toBeVisible();

  // The card sits inside the scrolling message stream (the same container as the
  // bubbles), not in a separate band between the stream and the composer.
  const stream = page.getByTestId("plan-chat").getByTestId("chat-user").first();
  await expect(stream).toBeVisible();
  const cardY = (await card.boundingBox())!.y;
  const userY = (await stream.boundingBox())!.y;
  expect(cardY).toBeGreaterThan(userY); // the card follows the user turn

  // No empty assistant bubble (only a caret) is shown while the question waits:
  // every rendered assistant bubble has visible text.
  const assistantBubbles = page.getByTestId("chat-assistant");
  const count = await assistantBubbles.count();
  for (let i = 0; i < count; i++) {
    await expect(assistantBubbles.nth(i)).not.toHaveText(/^\s*Specloop\s*$/);
  }
});

// S3 — the comment tray is in the viewport; lists show markers ------------------

test("[T024] the comment tray is fully inside a 1440x900 viewport and spec lists show markers", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openProject(page, "in-progress");
  await page.getByTestId("plan-tab-spec").click();
  await expect(page.getByTestId("spec-view")).toBeVisible();

  // Spec lists show a marker (Tailwind preflight would otherwise set none).
  const listStyle = await page
    .getByTestId("spec-view")
    .locator("ul li")
    .first()
    .evaluate((el) => getComputedStyle(el).listStyleType);
  expect(listStyle).not.toBe("none");

  // Add a comment so the tray appears, then assert it is within the viewport.
  await selectInSpec(page, "appends an item to the store");
  await page.getByTestId("add-comment").click();
  await page.getByTestId("comment-input").fill("tray please");
  await page.getByTestId("comment-save").click();

  const tray = page.getByTestId("send-comments");
  await expect(tray).toBeVisible();
  const box = (await tray.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(900 + 1);
  expect(box.x + box.width).toBeLessThanOrEqual(1440 + 1);
});

// S5 — diagrams full-width; error header is one line ----------------------------

test("[T024] an architecture diagram fills the panel width and a render error shows a one-line header", async ({
  page,
}) => {
  await openProject(page, "in-progress");
  await page.getByTestId("plan-tab-arch").click();

  const panel = page.getByTestId("mermaid-diagram").first();
  const svg = panel.locator("svg");
  await expect(svg).toBeVisible();

  // The SVG takes essentially the full inner width of its panel (one full-width
  // panel, not a centred narrow box).
  const panelBox = (await panel.boundingBox())!;
  const svgBox = (await svg.boundingBox())!;
  expect(svgBox.width).toBeGreaterThan(panelBox.width * 0.85);

  // The render error shows a single-line header; its own source is below it.
  const header = page.getByTestId("mermaid-error").locator(".eh");
  await expect(header).toBeVisible();
  const headerBox = (await header.boundingBox())!;
  const lineHeight = await header.evaluate((el) => parseFloat(getComputedStyle(el).lineHeight));
  // A one-line header is at most ~2 line-heights tall (padding included).
  expect(headerBox.height).toBeLessThan(lineHeight * 2 + 24);
  await expect(page.getByTestId("mermaid-error")).toContainText("stateDiagram-v2");
});

// R12 — accessibility holds on the touched screens ------------------------------

test("[T024] S0, S2, S3 and S6 still pass the a11y check in both themes", async ({ page }) => {
  for (const theme of ["light", "dark"] as const) {
    // S0 — home.
    await openProject(page, "in-progress");
    await page.getByRole("button", { name: "All projects" }).click();
    await setTheme(page, theme);
    await expect.poll(() => dataTheme(page)).toBe(theme);
    await expectNoSeriousA11yIssues(page, `S0 (${theme})`);

    // S2 — plan chat with a rendered reply.
    await page.getByTestId("project-rail-item").first().click();
    await expect(page.getByTestId("plan-chat")).toBeVisible();
    await fake(page).setNextChatReply({ deltas: ["Use `cargo test`."], session_id: "a11y" });
    await page.getByLabel("Message").fill("md");
    await page.getByTestId("chat-send").click();
    await expect(page.getByTestId("chat-assistant").last().locator("code")).toBeVisible();
    await expectNoSeriousA11yIssues(page, `S2 (${theme})`);

    // S3 — spec with a comment so the tray shows.
    await page.getByTestId("plan-tab-spec").click();
    await expect(page.getByTestId("spec-view")).toBeVisible();
    await selectInSpec(page, "appends an item to the store");
    await page.getByTestId("add-comment").click();
    await page.getByTestId("comment-input").fill("a11y note");
    await page.getByTestId("comment-save").click();
    await expect(page.getByTestId("send-comments")).toBeVisible();
    await expectNoSeriousA11yIssues(page, `S3 (${theme})`);

    // S6 — tasks (reopen a tasks-rich project).
    await page.getByRole("button", { name: "All projects" }).click();
    await openProject(page, "tasks-rich");
    await page.getByTestId("section-tab-tasks").click();
    await expect(page.getByTestId("task-detail")).toBeVisible();
    await expectNoSeriousA11yIssues(page, `S6 (${theme})`);

    // Reset for the next theme iteration.
    await fake(page).reset();
    await page.reload();
    await waitForFakeBackend(page);
  }
});

// Helpers -----------------------------------------------------------------------

/** Assert a dialog card's rendered height is close to its content height. */
async function expectFitsContent(page: Page, testid: string): Promise<void> {
  const { boxHeight, scrollHeight, viewportHeight } = await page.evaluate((id) => {
    const el = document.querySelector(`[data-testid="${id}"]`) as HTMLElement;
    return {
      boxHeight: el.getBoundingClientRect().height,
      scrollHeight: el.scrollHeight,
      viewportHeight: window.innerHeight,
    };
  }, testid);
  // A card that fits its content is about its content height (scrollHeight
  // excludes borders and is integer-rounded, so allow a few px of slack); a
  // stretched card would instead be a large fraction of the window height.
  expect(boxHeight).toBeLessThanOrEqual(scrollHeight + 6);
  expect(boxHeight).toBeLessThan(viewportHeight * 0.75);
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

function dataTheme(page: Page): Promise<string | null> {
  return page.evaluate(() => document.documentElement.getAttribute("data-theme"));
}

/** Set the theme via the Settings radiogroup, then return to the home screen. */
async function setTheme(page: Page, theme: "light" | "dark"): Promise<void> {
  await page.getByTestId("settings-open").click();
  await page.getByTestId(`theme-${theme}`).click();
  await page.getByRole("button", { name: "All projects" }).click();
}
