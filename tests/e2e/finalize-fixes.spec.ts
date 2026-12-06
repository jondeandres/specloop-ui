import { expect, test, type Page } from "@playwright/test";

import { fixturePath, type FixtureWorkspace } from "./fixture-paths";

// R5 + R12 (task 039) — fixes from the failed project validation (Q002):
// - an invalid Mermaid block must not leave Mermaid's "Syntax error" element in
//   <body> (it made the whole document scroll and persisted after navigating);
// - at the minimum window size 980×640 no screen (S0–S10 states reachable with
//   the fake backend) overflows the document or clips its main region.

type FakeControls = {
  resetFakeBackend: () => void;
  setNextFolderPick: (path: string | null) => void;
  setNextChatProposal: (r: {
    proposal: { path: string; before: string; after: string };
    deltas: string[];
    session_id: string;
  }) => void;
};

async function waitForFakeBackend(page: Page): Promise<void> {
  await page.waitForFunction(() => Boolean((window as unknown as { __fakeBackend?: unknown }).__fakeBackend));
}

async function reset(page: Page): Promise<void> {
  await page.evaluate(() => {
    (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend.resetFakeBackend();
  });
}

async function openProject(page: Page, fixture: FixtureWorkspace): Promise<void> {
  await page.evaluate((p) => {
    (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend.setNextFolderPick(p);
  }, fixturePath(fixture));
  await page.getByRole("button", { name: "Open project" }).first().click();
  await expect(page.getByTestId("section-tab-plan")).toBeVisible();
}

/** Document-level overflow and clipped main regions on the current screen. */
async function layoutProblems(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const problems: string[] = [];
    const se = document.scrollingElement ?? document.documentElement;
    const { innerWidth: w, innerHeight: h } = window;
    if (se.scrollHeight > h) problems.push(`document scrollHeight ${se.scrollHeight} > ${h}`);
    if (se.scrollWidth > w) problems.push(`document scrollWidth ${se.scrollWidth} > ${w}`);
    const regions = document.querySelectorAll("[data-testid=project-rail], [data-testid=app-main], [role=dialog], [role=alertdialog]");
    if (regions.length === 0) problems.push("no main region");
    regions.forEach((el) => {
      const b = el.getBoundingClientRect();
      const name = (el as HTMLElement).dataset.testid ?? el.tagName.toLowerCase();
      if (b.width <= 0 || b.height <= 0) problems.push(`${name} has no size`);
      if (b.left < -1 || b.top < -1 || b.right > w + 1 || b.bottom > h + 1) {
        problems.push(`${name} clipped: ${Math.round(b.left)},${Math.round(b.top)}–${Math.round(b.right)},${Math.round(b.bottom)}`);
      }
    });
    return problems;
  });
}

function mermaidLeftovers(page: Page): Promise<number> {
  // Mermaid's temporary nodes are direct children of <body> (div#d<id>, iframe#i<id>,
  // or the error svg itself); the app renders only inside #root.
  return page.evaluate(
    () =>
      Array.from(document.body.children).filter(
        (el) => el.id !== "root" && (/^[di]?mmd-/.test(el.id) || el.querySelector("[aria-roledescription=error]")),
      ).length,
  );
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await waitForFakeBackend(page);
  await reset(page);
  await page.reload();
  await waitForFakeBackend(page);
});

for (const size of [
  { width: 1200, height: 800 },
  { width: 980, height: 640 },
]) {
  test(`[T039] an invalid Mermaid block leaves nothing in <body> and no scroll (${size.width}×${size.height})`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    await openProject(page, "in-progress");
    await page.getByTestId("plan-tab-arch").click();

    await expect(page.getByTestId("mermaid-error")).toBeVisible();
    await expect(page.getByTestId("mermaid-diagram").locator("svg").first()).toBeVisible();
    expect(await mermaidLeftovers(page)).toBe(0);
    expect(await layoutProblems(page)).toEqual([]);

    // Navigating away keeps the document clean too.
    await page.getByTestId("section-tab-tasks").click();
    expect(await mermaidLeftovers(page)).toBe(0);
    expect(await layoutProblems(page)).toEqual([]);
  });
}

test("[T039] every screen fits 980×640 without document overflow or a clipped main region", async ({ page }) => {
  await page.setViewportSize({ width: 980, height: 640 });
  const failures: Record<string, string[]> = {};
  const check = async (screen: string) => {
    // Let async renders (mermaid, lists) settle before measuring.
    await page.waitForTimeout(250);
    const p = await layoutProblems(page);
    if (p.length) failures[screen] = p;
  };

  // S0 empty, S1 new.
  await check("S0 empty");
  await page.getByRole("button", { name: "New project" }).first().click();
  await expect(page.getByTestId("new-project-dialog")).toBeVisible();
  await check("S1 new");
  await page.getByTestId("new-project-dialog").getByRole("button", { name: "Cancel" }).click();

  // S2/S3 empty states (empty fixture), then a full project.
  await openProject(page, "empty");
  await check("S2 empty");
  await page.getByTestId("plan-tab-spec").click();
  await check("S3 empty");
  await page.getByTestId("plan-tab-arch").click();
  await check("S5 empty");

  await openProject(page, "in-progress");
  await check("S2 chat");
  await page.getByTestId("plan-tab-spec").click();
  await check("S3 spec");
  await page.getByTestId("plan-tab-arch").click();
  await check("S5 architecture");
  await page.getByTestId("section-tab-tasks").click();
  await check("S6 tasks");
  await page.getByTestId("section-tab-impl").click();
  await check("S7 implementation");

  await openProject(page, "blocked");
  await page.getByTestId("section-tab-impl").click();
  await check("S7d blocked");
  await openProject(page, "done");
  await page.getByTestId("section-tab-impl").click();
  await check("S8 done");
  await openProject(page, "tasks-rich");
  await page.getByTestId("section-tab-tasks").click();
  await check("S6 tasks-rich");

  // S0 with projects, S1 remove.
  await page.getByRole("button", { name: "All projects" }).click();
  await expect(page.getByTestId("project-row").first()).toBeVisible();
  await check("S0 projects");
  await page.getByRole("button", { name: /Remove .* from list/ }).first().click();
  await expect(page.getByTestId("remove-project-dialog")).toBeVisible();
  await check("S1 remove");
  await page.keyboard.press("Escape");

  // S9 command palette, S10 settings.
  await page.keyboard.press("Meta+k");
  await expect(page.getByTestId("command-palette")).toBeVisible();
  await check("S9 palette");
  await page.keyboard.press("Escape");
  await page.getByTestId("settings-open").click();
  await expect(page.getByTestId("settings")).toBeVisible();
  await check("S10 settings");

  // S4 spec proposal.
  await page.evaluate((p) => {
    const f = (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend;
    f.setNextChatProposal({
      proposal: { path: "docs/spec.md", before: "# Spec\n\na\n", after: "# Spec\n\nb\n" },
      deltas: ["Done."],
      session_id: "sdk-sess-t039",
    });
  }, null);
  await openProject(page, "in-progress");
  await page.getByTestId("plan-tab-chat").click();
  await page.getByLabel("Message").fill("edit the spec");
  await page.getByTestId("chat-send").click();
  await expect(page.getByTestId("spec-proposal")).toBeVisible();
  await check("S4 proposal");

  expect(failures).toEqual({});
});
