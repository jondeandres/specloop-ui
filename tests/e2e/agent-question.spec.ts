import { expect, test, type Page } from "@playwright/test";

import { expectNoSeriousA11yIssues } from "./axe";
import { fixturePath, type FixtureWorkspace } from "./fixture-paths";

// R2 + R9 (task 017) — agent questions (prototype S2 question), driven against
// the fake backend (ADR-005). The fake emits a scripted `plan-chat-question`,
// pauses the turn until `answer_plan_chat`, then streams the reply — mirroring
// the sidecar holding an `AskUserQuestion` call. These exercise the card's
// rendering, single- and multi-select answers, the keyboard shortcuts, that the
// answer reaches the backend and the turn continues, that the Q&A stays in the
// transcript, and the a11y check.

type FakeQuestion = { question: string; header: string; options: { label: string; description: string }[]; multi_select: boolean };
type FakeControls = {
  resetFakeBackend: () => void;
  setNextFolderPick: (path: string | null) => void;
  setNextChatQuestion: (reply: { question: FakeQuestion[]; deltas: string[]; session_id: string }) => void;
  getLastAnswer: () => { id: string; answers: Record<string, string> } | null;
};

function fake(page: Page) {
  return {
    async reset() {
      await page.evaluate(() => (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend.resetFakeBackend());
    },
    async setNextFolderPick(path: string) {
      await page.evaluate((p) => (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend.setNextFolderPick(p), path);
    },
    async setNextChatQuestion(reply: { question: FakeQuestion[]; deltas: string[]; session_id: string }) {
      await page.evaluate((r) => (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend.setNextChatQuestion(r), reply);
    },
    getLastAnswer() {
      return page.evaluate(() => (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend.getLastAnswer());
    },
  };
}

async function waitForFakeBackend(page: Page): Promise<void> {
  await page.waitForFunction(() => Boolean((window as unknown as { __fakeBackend?: unknown }).__fakeBackend));
}

async function openPlanChat(page: Page, fixture: FixtureWorkspace): Promise<void> {
  await fake(page).setNextFolderPick(fixturePath(fixture));
  await page.getByRole("button", { name: "Open project" }).first().click();
  await expect(page.getByTestId("plan-chat")).toBeVisible();
}

const SINGLE: FakeQuestion = {
  question: "Which database should we use?",
  header: "Database",
  multi_select: false,
  options: [
    { label: "SQLite", description: "Embedded, zero-config" },
    { label: "Postgres", description: "Server, richer features" },
  ],
};

const MULTI: FakeQuestion = {
  question: "Which features do you want?",
  header: "Features",
  multi_select: true,
  options: [
    { label: "Auth", description: "Sign-in" },
    { label: "Billing", description: "Payments" },
    { label: "Search", description: "Full-text" },
  ],
};

/** Ask a scripted question in the next turn and send a message to trigger it. */
async function askQuestion(page: Page, question: FakeQuestion[], deltas = ["All set."]): Promise<void> {
  await fake(page).setNextChatQuestion({ question, deltas, session_id: "sdk-q" });
  await page.getByLabel("Message").fill("help me decide");
  await page.getByTestId("chat-send").click();
  await expect(page.getByTestId("agent-question")).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await waitForFakeBackend(page);
  await fake(page).reset();
});

test("[T017] a question renders its text, options with descriptions and an Other field", async ({ page }) => {
  await openPlanChat(page, "spec-only");
  await askQuestion(page, [SINGLE]);

  const card = page.getByTestId("agent-question");
  await expect(card).toContainText("Database");
  await expect(card).toContainText("Which database should we use?");
  await expect(card).toContainText("SQLite");
  await expect(card).toContainText("Embedded, zero-config");
  await expect(card).toContainText("Postgres");
  await expect(card).toContainText("Other");
  await expect(page.getByTestId("question-other")).toBeVisible();
  // Single-select renders radios.
  await expect(card.locator('input[type="radio"]').first()).toBeVisible();
});

test("[T017] selecting an answer sends it to the backend and the turn continues", async ({ page }) => {
  await openPlanChat(page, "spec-only");
  await askQuestion(page, [SINGLE], ["Going with Postgres."]);

  // Pick the second option and send.
  await page.getByTestId("question-option").nth(1).click();
  await page.getByTestId("question-send").click();

  // The answer reached the backend keyed by question text.
  await expect
    .poll(async () => (await fake(page).getLastAnswer())?.answers["Which database should we use?"])
    .toBe("Postgres");

  // The turn resumes: the scripted reply streams in, and the card is gone.
  await expect(page.getByTestId("chat-assistant").last()).toContainText("Going with Postgres.");
  await expect(page.getByTestId("agent-question")).toHaveCount(0);
});

test("[T017] multi-select allows several options, sent comma-joined", async ({ page }) => {
  await openPlanChat(page, "spec-only");
  await askQuestion(page, [MULTI]);

  const card = page.getByTestId("agent-question");
  // Multi-select renders checkboxes.
  await expect(card.locator('input[type="checkbox"]').first()).toBeVisible();

  // Choose Auth and Search (1st and 3rd) and send.
  await page.getByTestId("question-option").nth(0).click();
  await page.getByTestId("question-option").nth(2).click();
  await page.getByTestId("question-send").click();

  await expect
    .poll(async () => (await fake(page).getLastAnswer())?.answers["Which features do you want?"])
    .toBe("Auth, Search");
});

test("[T017] number keys select and ⌘↵ sends", async ({ page }) => {
  await openPlanChat(page, "spec-only");
  await askQuestion(page, [SINGLE], ["Done."]);

  // Press "2" to select Postgres, then ⌘↵ to send.
  await page.keyboard.press("2");
  await expect(page.getByTestId("question-option").nth(1)).toHaveClass(/border-accent/);
  await page.keyboard.press("Meta+Enter");

  await expect
    .poll(async () => (await fake(page).getLastAnswer())?.answers["Which database should we use?"])
    .toBe("Postgres");
});

test("[T017] the question and the answer stay visible in the chat after answering", async ({ page }) => {
  await openPlanChat(page, "spec-only");
  await askQuestion(page, [SINGLE], ["Noted."]);

  await page.getByTestId("question-option").nth(0).click(); // SQLite
  await page.getByTestId("question-send").click();

  // The turn finishes; the Q&A remains in the transcript.
  await expect(page.getByTestId("chat-assistant").last()).toContainText("Noted.");
  await expect(page.getByText("Which database should we use?")).toBeVisible();
  await expect(page.getByTestId("chat-user").filter({ hasText: "SQLite" })).toBeVisible();
});

test("[T017] S2 question has no serious accessibility issues in light and dark", async ({ page }) => {
  await openPlanChat(page, "spec-only");
  await askQuestion(page, [SINGLE]);

  await expectNoSeriousA11yIssues(page, "S2 question light");
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
  await expectNoSeriousA11yIssues(page, "S2 question dark");
});
