import { expect, test, type Page } from "@playwright/test";

import { expectNoSeriousA11yIssues } from "./axe";
import { fixturePath, type FixtureWorkspace } from "./fixture-paths";

// Task 037 — the Implementation screens against the prototype (S7a–S7e, S8),
// driven against the fake backend (ADR-005): the end state of a project left
// BLOCKED / DONE without a run in this session, the full-width end banner, the
// Start-unavailable banner and empty feed, failure visuals in the feed, the
// waiting strip + "Question pending" card, and the palette's selected row in dark.

type Fake = Record<string, (...args: unknown[]) => unknown>;

/** Call a `window.__fakeBackend` control by name. */
function fake(page: Page, fn: string, ...args: unknown[]) {
  return page.evaluate(
    ([name, a]) =>
      (window as unknown as { __fakeBackend: Fake }).__fakeBackend[name as string](...(a as unknown[])),
    [fn, args] as const,
  );
}

async function openImpl(page: Page, fixture: FixtureWorkspace): Promise<void> {
  await fake(page, "setNextFolderPick", fixturePath(fixture));
  await page.getByRole("button", { name: "Open project" }).first().click();
  await page.getByTestId("section-tab-impl").click();
}

function setTheme(page: Page, theme: "light" | "dark") {
  return page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
}

const PICK = {
  question: "Which claude should the resolver prefer?",
  header: "Tool path",
  options: [
    { label: "First on PATH", description: "Matches the terminal." },
    { label: "Newest", description: "Runs --version on each." },
  ],
  multi_select: false,
};

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => Boolean((window as unknown as { __fakeBackend?: unknown }).__fakeBackend));
  await fake(page, "resetFakeBackend");
});

test("[T037] a project left BLOCKED shows the stopped end state without a run", async ({ page }) => {
  await openImpl(page, "blocked");

  const banner = page.getByTestId("loop-stopped");
  await expect(banner).toContainText("Loop stopped: BLOCKED.");
  await expect(banner).toContainText("task 002 is blocked: run /specloop:unblock");
  await expect(banner).toHaveAttribute("data-status", "blocked");
  await expect(banner).toHaveClass(/bg-st-blocked-bg/);

  await expect(page.locator("header").getByText("Stopped · BLOCKED")).toBeVisible();

  const strip = page.getByTestId("current-task");
  await expect(strip).toHaveAttribute("data-status", "blocked");
  await expect(strip).toContainText("002");
  await expect(strip).toContainText("Complete a todo");
  await expect(strip).toContainText("Blocked · 3 attempts");

  // The end banner explains the stop; no extra "Start is unavailable" banner.
  await expect(page.getByTestId("start-unavailable")).toHaveCount(0);
});

test("[T037] a project left DONE shows the finished end state and DONE summary", async ({ page }) => {
  await openImpl(page, "done");

  const banner = page.getByTestId("loop-stopped");
  await expect(banner).toContainText("Loop finished: DONE.");
  await expect(banner).toContainText("all tasks done; finalized");
  await expect(banner).toHaveClass(/bg-st-done-bg/);

  await expect(page.locator("header").getByText("Stopped · DONE")).toBeVisible();

  const strip = page.getByTestId("current-task");
  await expect(strip).toHaveAttribute("data-status", "done");
  await expect(strip).toContainText("DONE");
  await expect(strip).toContainText("All 2 tasks done · pull requests opened");
});

test("[T037] the end banner spans the full Implementation width", async ({ page }) => {
  await openImpl(page, "blocked");
  const banner = await page.getByTestId("loop-stopped").boundingBox();
  const body = await page.getByTestId("impl-body").boundingBox();
  const panel = await page.getByTestId("status-panel").boundingBox();
  expect(banner && body && panel).toBeTruthy();
  expect(Math.abs(banner!.width - body!.width)).toBeLessThanOrEqual(1);
  expect(Math.abs(banner!.x - body!.x)).toBeLessThanOrEqual(1);
  // It reaches over the status panel too, not just the feed column.
  expect(banner!.x + banner!.width).toBeGreaterThanOrEqual(panel!.x + panel!.width - 1);
});

test("[T037] S7a: Start unavailable banner with the reason, and the empty feed", async ({ page }) => {
  // tasks-rich has an unsynced change: Start is unavailable, Sync tasks offered.
  await openImpl(page, "tasks-rich");
  const unavailable = page.getByTestId("start-unavailable");
  await expect(unavailable).toContainText("Start is unavailable:");
  await expect(unavailable).toContainText(/out of sync/i);

  const empty = page.getByTestId("feed-empty");
  await expect(empty).toBeVisible();
  await expect(empty.getByRole("heading", { name: "No runs yet" })).toBeVisible();
  await empty.getByTestId("sync-tasks").click();
  // Sync tasks sends /specloop:tasks-sync into the plan chat.
  await expect(page.getByTestId("section-tab-plan")).toHaveAttribute("data-state", "active");

  // spec-only (no tasks): the reason names it; no Sync tasks without unsynced changes.
  await page.getByRole("button", { name: "All projects" }).click();
  await openImpl(page, "spec-only");
  await expect(page.getByTestId("start-unavailable")).toContainText(/no tasks/i);
  await expect(page.getByTestId("feed-empty").getByTestId("sync-tasks")).toHaveCount(0);

  // in-progress can start: no banner.
  await page.getByRole("button", { name: "All projects" }).click();
  await openImpl(page, "in-progress");
  await expect(page.getByTestId("loop-resume")).toBeEnabled();
  await expect(page.getByTestId("start-unavailable")).toHaveCount(0);
});

test("[T037] S7b: failures use the error visual; the live group header is in progress", async ({ page }) => {
  await fake(page, "setNextRun", [
    { kind: "started" },
    { kind: "iteration", iteration: 1 },
    { kind: "feed", entry: { iteration: 1, task: "002", kind: "run", text: "Ran pnpm test: 3 passed, 1 failed", detail: null } },
    { kind: "feed", entry: { iteration: 1, task: "002", kind: "validator", text: "Validator: FAIL", detail: "VERDICT: FAIL" } },
    { kind: "feed", entry: { iteration: 1, task: "002", kind: "run", text: "Ran pnpm test: 4 passed", detail: null } },
    { kind: "wait-for-stop", stoppedReason: "stopped" },
  ]);
  await openImpl(page, "in-progress");
  await page.getByTestId("loop-resume").click();

  // Task 002 is "todo" in the workspace, but while the run works on it its
  // group header shows in progress.
  const group = page.getByTestId("feed-group").filter({ hasText: "002" });
  await expect(group).toHaveAttribute("data-status", "in_progress");

  const entries = page.getByTestId("feed-entry");
  await expect(entries.filter({ hasText: "1 failed" })).toHaveAttribute("data-failed", "true");
  await expect(entries.filter({ hasText: "Validator: FAIL" })).toHaveAttribute("data-failed", "true");
  await expect(entries.filter({ hasText: "4 passed" })).not.toHaveAttribute("data-failed", "true");
  // The failed entry's icon is the status map's blocked (error) icon.
  await expect(entries.filter({ hasText: "Validator: FAIL" }).locator(`svg[style*="--st-blocked"]`)).toBeVisible();

  await page.getByTestId("loop-stop").click();
});

test("[T037] S7c: a pending question turns the strip waiting and shows Question pending", async ({ page }) => {
  await fake(page, "setNextRun", [
    { kind: "started" },
    { kind: "iteration", iteration: 1 },
    { kind: "feed", entry: { iteration: 1, task: "002", kind: "say", text: "Starting 002", detail: null } },
    { kind: "run-question", id: "rq-1", questions: [PICK] },
    { kind: "wait-for-stop", stoppedReason: "stopped" },
  ]);
  await openImpl(page, "in-progress");
  await page.getByTestId("loop-resume").click();
  await expect(page.getByTestId("run-question")).toBeVisible();

  const strip = page.getByTestId("current-task");
  await expect(strip).toHaveAttribute("data-status", "waiting");
  await expect(strip).toContainText("Waiting for your answer");

  const pending = page.getByTestId("status-question-pending");
  await expect(pending).toContainText("Question pending");
  await expect(pending).toContainText("002 · Tool path");

  // Answering clears the card and the strip returns to in progress.
  await page.getByTestId("run-question").getByTestId("question-option").first().click();
  await page.getByTestId("run-question").getByTestId("question-send").click();
  await expect(page.getByTestId("status-question-pending")).toHaveCount(0);
  await expect(strip).toHaveAttribute("data-status", "in_progress");
  await page.getByTestId("loop-stop").click();
});

/** WCAG contrast ratio between two CSS colours (rgb()/rgba() strings). */
function contrast(a: string, b: string): number {
  const lum = (c: string) => {
    const [r, g, bl] = (c.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
    const lin = (v: number) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(bl);
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

test("[T037] S8 dark: the palette's selected row stands out by ≥ 3:1", async ({ page }) => {
  await fake(page, "setNextFolderPick", fixturePath("in-progress"));
  await page.getByRole("button", { name: "Open project" }).first().click();
  await setTheme(page, "dark");
  await page.keyboard.press("Meta+k");
  await expect(page.getByTestId("command-palette")).toBeVisible();

  const selected = page.locator('[data-testid="palette-item"][data-selected="true"]');
  const other = page.locator('[data-testid="palette-item"]:not([data-selected="true"])').first();
  await expect(selected).toHaveCount(1);
  const bgSel = await selected.evaluate((el) => getComputedStyle(el).backgroundColor);
  // Other rows are transparent over the palette surface: compare with that.
  const bgOther = await other.evaluate((el) => {
    const own = getComputedStyle(el).backgroundColor;
    const surface = getComputedStyle(el.closest('[data-testid="command-palette"]')!).backgroundColor;
    return own === "rgba(0, 0, 0, 0)" ? surface : own;
  });
  // The selection colour is the accent token.
  const accent = await page.evaluate(() => {
    const probe = document.createElement("i");
    probe.style.color = "var(--accent)";
    document.body.appendChild(probe);
    const c = getComputedStyle(probe).color;
    probe.remove();
    return c;
  });
  expect(bgSel).toBe(accent);
  expect(contrast(bgSel, bgOther)).toBeGreaterThanOrEqual(3);
  await expectNoSeriousA11yIssues(page, "S8 palette (dark)");
});

test("[T037] S7a–S7e have no serious a11y issues in both themes", async ({ page }) => {
  for (const theme of ["light", "dark"] as const) {
    await page.goto("/");
    await page.waitForFunction(() => Boolean((window as unknown as { __fakeBackend?: unknown }).__fakeBackend));
    await fake(page, "resetFakeBackend");

    // S7a (out of sync, empty feed).
    await openImpl(page, "tasks-rich");
    await setTheme(page, theme);
    await expect(page.getByTestId("start-unavailable")).toBeVisible();
    await expectNoSeriousA11yIssues(page, `S7a (${theme})`);

    // S7d (BLOCKED) and S7e (DONE) end states.
    for (const [fixture, label] of [["blocked", "S7d"], ["done", "S7e"]] as const) {
      await page.getByRole("button", { name: "All projects" }).click();
      await openImpl(page, fixture);
      await expect(page.getByTestId("loop-stopped")).toBeVisible();
      await expectNoSeriousA11yIssues(page, `${label} (${theme})`);
    }

    // S7b/S7c: a run with a failure in the feed, paused on a question.
    await page.getByRole("button", { name: "All projects" }).click();
    await fake(page, "setNextRun", [
      { kind: "started" },
      { kind: "iteration", iteration: 1 },
      { kind: "feed", entry: { iteration: 1, task: "002", kind: "validator", text: "Validator: FAIL", detail: null } },
      { kind: "run-question", id: "rq-1", questions: [PICK] },
      { kind: "wait-for-stop", stoppedReason: "stopped" },
    ]);
    await openImpl(page, "in-progress");
    await page.getByTestId("loop-resume").click();
    await expect(page.getByTestId("status-question-pending")).toBeVisible();
    await expectNoSeriousA11yIssues(page, `S7b/S7c (${theme})`);
  }
});
