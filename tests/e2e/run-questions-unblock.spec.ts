import { expect, test, type Page } from "@playwright/test";

import { expectNoSeriousA11yIssues } from "./axe";
import { fixturePath, type FixtureWorkspace } from "./fixture-paths";

// R9 (task 030) — questions during runs, the waiting indicator, and unblock
// (prototype S7c/S7d), driven against the fake backend (ADR-005). The fake
// streams a scripted `run-*` sequence on `start_run` / `start_unblock`; a
// `run-question` step emits a `run-question` event and pauses the run until
// `answer_run` arrives (mirroring the sidecar holding the `AskUserQuestion`
// tool call). These cover: a mid-run question pinned at the feed bottom with
// Q/A landing in the feed; the project flagged waiting on the rail with a
// question-count badge; the header "Waiting for you" pill; the open-questions
// cards from progress.yaml after BLOCKED and the Resolve → unblock session;
// Resume becoming available once the questions are gone; and a11y.

type FeedEntry = {
  id?: number;
  run_seq?: number;
  iteration: number;
  task: string;
  kind: string;
  text: string;
  detail: string | null;
  at?: string;
};
type FakeQuestion = {
  question: string;
  header: string;
  options: { label: string; description: string }[];
  multi_select: boolean;
};
type RunStep =
  | { kind: "started" }
  | { kind: "iteration"; iteration: number }
  | { kind: "iteration-end"; iteration: number; signal: string; reason: string }
  | { kind: "feed"; entry: Omit<FeedEntry, "id" | "run_seq" | "at"> }
  | { kind: "run-question"; id: string; questions: FakeQuestion[] }
  | { kind: "waiting"; reason: "retry" | "usage_limit"; until: number }
  | { kind: "wait-for-stop"; stoppedReason: string }
  | { kind: "ended"; reason: string };

type FakeControls = {
  resetFakeBackend: () => void;
  setNextFolderPick: (path: string | null) => void;
  setNextRun: (steps: RunStep[]) => void;
  setNextUnblock: (steps: RunStep[]) => void;
  getLastRunAnswer: () => { id: string; answers: Record<string, string> } | null;
  setWorkspaceOverride: (path: string, ws: unknown) => void;
  getFixtureWorkspace: (path: string) => unknown;
  emitWorkspaceChanged: (path: string) => Promise<void>;
  emitSidecarCrash: (project: string, reason: string) => Promise<void>;
};

function fake(page: Page) {
  type W = { __fakeBackend: FakeControls };
  return {
    reset: () => page.evaluate(() => (window as unknown as W).__fakeBackend.resetFakeBackend()),
    setNextFolderPick: (p: string) =>
      page.evaluate((path) => (window as unknown as W).__fakeBackend.setNextFolderPick(path), p),
    setNextRun: (steps: RunStep[]) =>
      page.evaluate((s) => (window as unknown as W).__fakeBackend.setNextRun(s), steps),
    setNextUnblock: (steps: RunStep[]) =>
      page.evaluate((s) => (window as unknown as W).__fakeBackend.setNextUnblock(s), steps),
    getLastRunAnswer: () =>
      page.evaluate(() => (window as unknown as W).__fakeBackend.getLastRunAnswer()),
    getFixtureWorkspace: (p: string) =>
      page.evaluate((path) => (window as unknown as W).__fakeBackend.getFixtureWorkspace(path), p),
    setWorkspaceOverride: (p: string, ws: unknown) =>
      page.evaluate(
        ([path, w]) => (window as unknown as W).__fakeBackend.setWorkspaceOverride(path as string, w),
        [p, ws] as [string, unknown],
      ),
    emitWorkspaceChanged: (p: string) =>
      page.evaluate((path) => (window as unknown as W).__fakeBackend.emitWorkspaceChanged(path), p),
    emitSidecarCrash: (project: string, reason: string) =>
      page.evaluate(
        ([p, r]) => (window as unknown as W).__fakeBackend.emitSidecarCrash(p, r),
        [project, reason] as [string, string],
      ),
  };
}

async function waitForFakeBackend(page: Page): Promise<void> {
  await page.waitForFunction(() => Boolean((window as unknown as { __fakeBackend?: unknown }).__fakeBackend));
}

/** Open a fixture project and land on its Implementation section. */
async function openImpl(page: Page, fixture: FixtureWorkspace): Promise<void> {
  await fake(page).setNextFolderPick(fixturePath(fixture));
  await page.getByRole("button", { name: "Open project" }).first().click();
  await page.getByTestId("section-tab-impl").click();
}

/** A single-select question the run (or unblock session) asks. */
const PICK: FakeQuestion = {
  question: "Should `done` on an already-done item be an error or a no-op?",
  header: "Resolve Q001",
  options: [
    { label: "error", description: "Reject the second done." },
    { label: "no-op", description: "Silently succeed." },
  ],
  multi_select: false,
};

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await waitForFakeBackend(page);
  await fake(page).reset();
});

test("[T030] a mid-run question appears at the feed bottom; answering continues; Q & A stay in the feed", async ({
  page,
}) => {
  // A run that does a bit of work, asks a question (pausing), and once answered
  // records the Q/A as feed entries and continues to a feed line, then ends.
  await fake(page).setNextRun([
    { kind: "started" },
    { kind: "iteration", iteration: 1 },
    { kind: "feed", entry: { iteration: 1, task: "002", kind: "say", text: "Working on task 002" } },
    { kind: "feed", entry: { iteration: 1, task: "002", kind: "question", text: "Asked: Resolve Q001", detail: "Resolve Q001\nShould done be an error or a no-op?" } },
    { kind: "run-question", id: "rq-1", questions: [PICK] },
    { kind: "feed", entry: { iteration: 1, task: "002", kind: "answer", text: "Answered: no-op", detail: null } },
    { kind: "feed", entry: { iteration: 1, task: "002", kind: "commit", text: "Committed [T002]", detail: null } },
    { kind: "ended", reason: "done" },
  ]);

  await openImpl(page, "in-progress");
  await page.getByTestId("loop-resume").click();

  // The question card is pinned at the bottom of the feed column (S7c).
  const card = page.getByTestId("run-question");
  await expect(card).toBeVisible();
  await expect(card.getByTestId("agent-question")).toContainText("Resolve Q001");
  // The feed already shows the asked question (the condenser emitted it).
  await expect(page.getByTestId("feed-entry").filter({ hasText: "Asked: Resolve Q001" })).toBeVisible();

  // Answer "no-op": the card clears, the run continues, and the answer is sent.
  await card.getByTestId("question-option").filter({ hasText: "no-op" }).click();
  await card.getByTestId("question-send").click();
  await expect(card).toHaveCount(0);

  // The chosen answer reached the backend keyed by the run question's id.
  await expect
    .poll(() => fake(page).getLastRunAnswer())
    .toMatchObject({ id: "rq-1", answers: { [PICK.question]: "no-op" } });

  // Both the asked question and the answer stay in the feed after the run ends.
  await expect(page.getByTestId("feed-entry").filter({ hasText: "Asked: Resolve Q001" })).toBeVisible();
  await expect(page.getByTestId("feed-entry").filter({ hasText: "Answered: no-op" })).toBeVisible();
  await expect(page.getByTestId("loop-stopped")).toBeVisible();
});

test("[T030] a pending question flags the project on the rail and home list (S7c)", async ({ page }) => {
  await fake(page).setNextRun([
    { kind: "started" },
    { kind: "iteration", iteration: 1 },
    { kind: "run-question", id: "rq-1", questions: [PICK] },
    { kind: "wait-for-stop", stoppedReason: "stopped" },
  ]);
  await openImpl(page, "in-progress");
  await page.getByTestId("loop-resume").click();

  // The header pill reads "Waiting for you" while a question is pending.
  await expect(page.getByText("Waiting for you").first()).toBeVisible();

  // The rail item for this project shows the waiting state with a count badge.
  const rail = page.getByTestId("project-rail-item").filter({ hasText: "in-progress" });
  await expect(rail).toHaveAttribute("data-waiting", "true");
  await expect(rail.getByTestId("rail-question-badge")).toHaveText("1");

  // The home list flags it too (criterion 2: "the project list").
  await page.getByRole("button", { name: "All projects" }).click();
  const row = page.getByTestId("project-row").filter({ hasText: "in-progress" });
  await expect(row).toHaveAttribute("data-waiting", "true");
  await expect(row).toContainText(/1 question waiting/i);
});

test("[T030] open questions from progress.yaml render as cards with the recommendation marked (S7d)", async ({
  page,
}) => {
  // The `blocked` fixture is BLOCKED with one open question (Q001, kind spec,
  // task 002, options error/no-op, recommendation no-op).
  await openImpl(page, "blocked");

  const panel = page.getByTestId("open-questions");
  await expect(panel).toBeVisible();
  const oq = page.getByTestId("open-question");
  await expect(oq).toHaveCount(1);
  await expect(oq).toContainText("Q001");
  await expect(oq).toContainText(/spec/);
  await expect(oq).toContainText(/task 002/);
  await expect(oq).toContainText(/error or a no-op/i);
  await expect(oq).toContainText(/do not cover it/i); // the context

  // Both options render; the recommendation ("no-op") is plainly marked.
  const options = oq.getByTestId("open-question-option");
  await expect(options).toHaveCount(2);
  await expect(options.filter({ hasText: "no-op" })).toHaveAttribute("data-recommended", "true");
  await expect(options.filter({ hasText: "no-op" })).toContainText(/recommended/i);
  await expect(options.filter({ hasText: /^error/ })).not.toHaveAttribute("data-recommended", "true");
});

test("[T030] Resolve runs an unblock session answered in the same area; Resume then becomes available", async ({
  page,
}) => {
  // The unblock session asks the same open question in the shared bottom area;
  // answering it records the decision. When it ends (and the open question is
  // gone from the refetched workspace) Resume is enabled.
  await fake(page).setNextUnblock([
    { kind: "started" },
    { kind: "feed", entry: { iteration: 1, task: "002", kind: "say", text: "Resolving open questions" } },
    { kind: "run-question", id: "ub-1", questions: [PICK] },
    { kind: "feed", entry: { iteration: 1, task: "002", kind: "answer", text: "Answered: no-op", detail: null } },
    { kind: "ended", reason: "unblock session finished" },
  ]);
  await openImpl(page, "blocked");

  // While blocked with an open question, Resume is disabled with the reason.
  await expect(page.getByTestId("loop-resume")).toBeDisabled();
  await expect(page.getByTestId("loop-start-reason")).toContainText(/resolve the 1 open question/i);

  // Resolve starts the unblock session; its question uses the same bottom area.
  await page.getByTestId("resolve-start").click();
  const card = page.getByTestId("run-question");
  await expect(card).toBeVisible();
  await card.getByTestId("question-option").filter({ hasText: "no-op" }).click();
  await card.getByTestId("question-send").click();
  await expect
    .poll(() => fake(page).getLastRunAnswer())
    .toMatchObject({ id: "ub-1" });

  // The unblock session ends. Now simulate the decision being written to
  // progress.yaml: the watched workspace no longer has the open question and
  // its last signal is CONTINUE — exactly what the FS watcher would re-read.
  await expect(page.getByTestId("loop-stopped")).toBeVisible();
  const base = (await fake(page).getFixtureWorkspace(fixturePath("blocked"))) as {
    summary: Record<string, unknown>;
  };
  const resolved = {
    ...base,
    summary: { ...base.summary, open_questions: [], last_signal: "CONTINUE" },
  };
  await fake(page).setWorkspaceOverride(fixturePath("blocked"), resolved);
  await fake(page).emitWorkspaceChanged(fixturePath("blocked"));

  // The open-questions panel is gone and Resume is now available (criterion 4).
  await expect(page.getByTestId("open-questions")).toHaveCount(0);
  const resume = page.getByTestId("loop-resume");
  await expect(resume).toBeVisible();
  await expect(resume).toBeEnabled();
});

test("[T030] the question card and open-questions panel have no serious a11y issues", async ({ page }) => {
  // Open-questions panel (S7d), both themes.
  await openImpl(page, "blocked");
  await expect(page.getByTestId("open-questions")).toBeVisible();
  await expectNoSeriousA11yIssues(page);

  // A live question card pinned at the feed bottom (S7c).
  await page.getByRole("button", { name: "All projects" }).click();
  await fake(page).setNextRun([
    { kind: "started" },
    { kind: "run-question", id: "rq-1", questions: [PICK] },
    { kind: "wait-for-stop", stoppedReason: "stopped" },
  ]);
  await openImpl(page, "in-progress");
  await page.getByTestId("loop-resume").click();
  await expect(page.getByTestId("run-question")).toBeVisible();
  await expectNoSeriousA11yIssues(page);
});

test("[T035] a sidecar crash mid-run ends the run with an error, clears the question, and re-enables Resume", async ({
  page,
}) => {
  // A run pauses on a question; the sidecar then dies under it (ADR-014).
  await fake(page).setNextRun([
    { kind: "started" },
    { kind: "iteration", iteration: 1 },
    { kind: "run-question", id: "rq-1", questions: [PICK] },
  ]);
  await openImpl(page, "in-progress");
  await page.getByTestId("loop-resume").click();
  await expect(page.getByTestId("run-question")).toBeVisible();
  const rail = page.getByTestId("project-rail-item").filter({ hasText: "in-progress" });
  await expect(rail).toHaveAttribute("data-waiting", "true");

  const reason = "Agent process crashed — see files/logs/20261206-101000-iter1.jsonl";
  await fake(page).emitSidecarCrash(fixturePath("in-progress"), reason);

  // Error banner naming the iteration log; the question and waiting flag are gone.
  const banner = page.getByTestId("loop-stopped");
  await expect(banner).toContainText("Loop error.");
  await expect(banner).toContainText(reason);
  await expect(page.getByRole("alert")).toContainText(reason);
  await expect(page.getByTestId("run-question")).toHaveCount(0);
  await expect(rail).not.toHaveAttribute("data-waiting", "true");

  // Not resumed automatically: Resume is offered and enabled.
  await expect(page.getByTestId("loop-resume")).toBeEnabled();
  await expect(page.getByText(/Running · iteration/)).toHaveCount(0);
});
