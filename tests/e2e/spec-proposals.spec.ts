import { expect, test, type Page } from "@playwright/test";

import { expectNoSeriousA11yIssues } from "./axe";
import { fixturePath } from "./fixture-paths";

// R4 + R12 (task 021) — the S4 spec-proposal flow: the agent proposes an edit to
// docs/spec.md, the Spec tab shows the diff (file, +/− counts, Reject/Accept,
// unified diff) until the user decides. Accept lets the edit through and offers
// Sync tasks; Reject leaves the spec unchanged and tells the agent. Driven
// against the fake backend (ADR-005): a scripted proposal pauses the turn until
// `decide_plan_proposal`, exactly as the real sidecar holds the Edit call.
//
// A Bash write to docs/spec.md being denied is a sidecar-policy guarantee
// (ADR-003), covered by sidecar/src/policy/specProposal.test.ts.

type FakeControls = {
  resetFakeBackend: () => void;
  setNextFolderPick: (path: string | null) => void;
  setNextChatProposal: (r: {
    proposal: { path: string; before: string; after: string };
    deltas: string[];
    session_id: string;
  }) => void;
  getLastDecision: () => { id: string; accept: boolean; message: string } | null;
  handleCommand: (cmd: string, args?: Record<string, unknown>) => unknown;
};

const BEFORE = "# Spec\n\nline one\nline two\nline three\n";
const AFTER = "# Spec\n\nline one\nLINE TWO (edited)\nline three\nline four (new)\n";

async function waitForFakeBackend(page: Page): Promise<void> {
  await page.waitForFunction(() => Boolean((window as unknown as { __fakeBackend?: unknown }).__fakeBackend));
}

/** Open the in-progress project, script a proposal for the next turn, and send a chat message. */
async function triggerProposal(page: Page, reset = true): Promise<void> {
  const path = fixturePath("in-progress");
  await page.evaluate(
    ({ p, before, after, reset }) => {
      const f = (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend;
      if (reset) f.resetFakeBackend();
      f.setNextFolderPick(p);
      f.setNextChatProposal({
        proposal: { path: "docs/spec.md", before, after },
        deltas: ["Done — I applied the edit."],
        session_id: "sdk-sess-p",
      });
    },
    { p: path, before: BEFORE, after: AFTER, reset },
  );
  await page.getByRole("button", { name: "Open project" }).first().click();
  // Send a message from the Chat tab; the scripted turn emits the proposal.
  await page.getByLabel("Message").fill("please add line four");
  await page.getByTestId("chat-send").click();
  // The proposal switches to the Spec tab and shows the diff.
  await expect(page.getByTestId("spec-proposal")).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await waitForFakeBackend(page);
});

test("[T021] a proposal shows the diff with file, counts, signs and no change id", async ({ page }) => {
  await triggerProposal(page);

  const panel = page.getByTestId("spec-proposal");
  await expect(panel).toContainText("docs/spec.md");
  // +2 (LINE TWO edited + line four) / −1 (line two removed).
  await expect(page.getByTestId("proposal-counts")).toContainText("+2 −1 lines");

  // Unified diff: a removed line with − and an added line with +.
  const diff = page.getByTestId("proposal-diff");
  const del = diff.locator('[data-kind="del"]');
  const add = diff.locator('[data-kind="add"]');
  await expect(del).toContainText("line two");
  await expect(del).toContainText("−");
  await expect(add.filter({ hasText: "LINE TWO (edited)" })).toBeVisible();
  await expect(add.filter({ hasText: "line four (new)" })).toBeVisible();

  // Reject and Accept are offered; no change id (C00N) before accept.
  await expect(page.getByTestId("proposal-reject")).toBeVisible();
  await expect(page.getByTestId("proposal-accept")).toBeVisible();
  await expect(panel).not.toContainText(/C0\d\d/);
});

test("[T021] Accept lets the edit through and offers Sync tasks", async ({ page }) => {
  await triggerProposal(page);

  await page.getByTestId("proposal-accept").click();

  // The agent was told to allow the edit.
  const decision = await page.evaluate(() =>
    (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend.getLastDecision(),
  );
  expect(decision?.accept).toBe(true);

  // The accepted banner appears and offers Sync tasks.
  await expect(page.getByTestId("proposal-accepted")).toBeVisible();
  await expect(page.getByTestId("proposal-accepted").getByTestId("sync-tasks")).toBeVisible();
  // The diff is gone (back to the spec view).
  await expect(page.getByTestId("spec-proposal")).toHaveCount(0);
});

test("[T021] Sync tasks posts /specloop:tasks-sync into the chat", async ({ page }) => {
  await triggerProposal(page);
  await page.getByTestId("proposal-accept").click();
  await page.getByTestId("proposal-accepted").getByTestId("sync-tasks").click();

  // Switches to Chat and posts the sync command as one user turn.
  await expect(page.getByTestId("plan-chat")).toBeVisible();
  const userTurns = page.getByTestId("chat-user");
  await expect(userTurns.filter({ hasText: "/specloop:tasks-sync" })).toHaveCount(1);
});

test("[T021] Reject denies the edit with a message and leaves the spec unchanged", async ({ page }) => {
  await triggerProposal(page);

  await page.getByTestId("proposal-reject").click();

  const decision = await page.evaluate(() =>
    (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend.getLastDecision(),
  );
  expect(decision?.accept).toBe(false);
  expect(decision?.message).toContain("rejected");

  // The diff is dismissed and the spec view returns (no accepted banner).
  await expect(page.getByTestId("spec-proposal")).toHaveCount(0);
  await expect(page.getByTestId("proposal-accepted")).toHaveCount(0);
  await expect(page.getByTestId("spec-view")).toBeVisible();
});

test("[T021] accepting with a ticked comment marks it resolved", async ({ page }) => {
  const project = fixturePath("in-progress");
  // Seed one open comment on the project before triggering the proposal.
  await page.evaluate((p) => {
    const f = (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend;
    f.resetFakeBackend();
    f.handleCommand("add_comment", {
      project: p,
      quote: "line two",
      headingPath: "Spec",
      offset: 10,
      body: "please tweak this",
    });
  }, project);
  await triggerProposal(page, false);

  // The resolve list offers the open comment, ticked by default.
  const pick = page.getByTestId("resolve-pick");
  await expect(pick).toHaveCount(1);
  await expect(pick).toBeChecked();

  await page.getByTestId("proposal-accept").click();
  await expect(page.getByTestId("proposal-accepted")).toBeVisible();

  // The ticked comment was resolved (deleted) on accept.
  const remaining = (await page.evaluate(
    (p) => (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend.handleCommand("list_comments", { project: p }),
    project,
  )) as unknown[];
  expect(remaining).toHaveLength(0);
});

test("[T021] the proposal diff (S4) passes the a11y check in both themes", async ({ page }) => {
  // Set the theme first (it is applied live at the app root, above the shell),
  // then trigger the proposal: navigating in/out of the shell would drop the
  // pending proposal, so a fresh trigger per theme keeps the diff on screen.
  await setTheme(page, "light");
  await triggerProposal(page);
  await expect.poll(() => dataTheme(page)).toBe("light");
  await expect(page.getByTestId("spec-proposal")).toBeVisible();
  await expectNoSeriousA11yIssues(page, "spec proposal S4 (light)");

  await setTheme(page, "dark");
  await triggerProposal(page);
  await expect.poll(() => dataTheme(page)).toBe("dark");
  await expect(page.getByTestId("spec-proposal")).toBeVisible();
  await expectNoSeriousA11yIssues(page, "spec proposal S4 (dark)");
});

function dataTheme(page: Page): Promise<string | null> {
  return page.evaluate(() => document.documentElement.getAttribute("data-theme"));
}

/** Set the theme via Settings, then return home (ThemeProvider keeps it applied). */
async function setTheme(page: Page, theme: "light" | "dark"): Promise<void> {
  await page.getByTestId("settings-open").click();
  await page.getByTestId(`theme-${theme}`).click();
  await page.getByRole("button", { name: "All projects" }).click();
}
