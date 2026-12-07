import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { expect, test, type Locator, type Page } from "@playwright/test";

import { expectNoSeriousA11yIssues } from "./axe";
import { fixturePath } from "./fixture-paths";

// R1 + R2 (task 001) — the document outline rail in the Spec view, driven against
// the fake backend (ADR-005). The `in-progress` workspace is served with the
// outline fixture spec (tests/fixtures/outline/spec.md) as its docs/spec.md: it
// has nested and duplicate headings, markup in a heading, an H4, `#` lines inside
// fenced code and mermaid blocks, and enough content to scroll.

type Workspace = { spec_markdown?: string | null; design_markdown?: string | null; [k: string]: unknown };

type FakeControls = {
  resetFakeBackend: () => void;
  setNextFolderPick: (path: string | null) => void;
  setWorkspaceOverride: (path: string, workspace: Workspace) => void;
  emitWorkspaceChanged: (path: string) => Promise<void>;
  getFixtureWorkspace: (path: string) => Workspace | null;
};

const OUTLINE_SPEC = readFileSync(resolve("tests/fixtures/outline/spec.md"), "utf8");
const PATH = fixturePath("in-progress");

const ENTRIES = [
  ["Outline Fixture Spec", "1"],
  ["Overview", "2"],
  ["Background with markup and code", "3"],
  ["Requirements", "2"],
  ["R1 — First requirement", "3"],
  ["Notes", "3"],
  ["R2 — Second requirement", "3"],
  ["Notes", "3"],
  ["Validation", "2"],
  ["Appendix", "1"],
  ["Glossary", "2"],
];

async function waitForFakeBackend(page: Page): Promise<void> {
  await page.waitForFunction(
    () => Boolean((window as unknown as { __fakeBackend?: unknown }).__fakeBackend),
  );
}

/** Serve `markdown` as the in-progress workspace's spec, open it and go to Plan › Spec. */
async function openSpec(page: Page, markdown: string | null = OUTLINE_SPEC): Promise<void> {
  await page.evaluate(
    ([p, md]) => {
      const f = (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend;
      f.resetFakeBackend();
      f.setWorkspaceOverride(p!, { ...f.getFixtureWorkspace(p!)!, spec_markdown: md });
      f.setNextFolderPick(p!);
    },
    [PATH, markdown] as const,
  );
  await page.getByRole("button", { name: "Open project" }).first().click();
  await page.getByTestId("plan-tab-spec").click();
}

/** Push a new spec_markdown and fire `workspace-changed`, as an external edit would. */
async function changeSpecOnDisk(page: Page, markdown: string): Promise<void> {
  await page.evaluate(
    ([p, md]) => {
      const f = (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend;
      f.setWorkspaceOverride(p, { ...f.getFixtureWorkspace(p)!, spec_markdown: md });
      void f.emitWorkspaceChanged(p);
    },
    [PATH, markdown] as const,
  );
}

const outline = (page: Page) => page.getByRole("navigation", { name: "Outline" });
const entries = (page: Page) => outline(page).getByTestId("outline-entry");
const doc = (page: Page) => page.getByTestId("spec-view");

/** The nth (0-based) outline entry with exactly `text`. */
function entry(page: Page, text: string, nth = 0): Locator {
  return entries(page).filter({ hasText: new RegExp(`^${reEscape(text)}$`) }).nth(nth);
}

/** The nth document heading (h1–h3) with exactly `text`. */
function heading(page: Page, text: string, nth = 0): Locator {
  return doc(page).locator("h1, h2, h3").filter({ hasText: new RegExp(`^${reEscape(text)}$`) }).nth(nth);
}

function reEscape(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Heading top minus the scroll container's top, in px (0 = at the top edge). */
async function offsetFromTop(page: Page, h: Locator): Promise<number> {
  const [hb, db] = await Promise.all([h.boundingBox(), doc(page).boundingBox()]);
  return hb!.y - db!.y;
}

async function scrollDocTo(page: Page, top: number): Promise<void> {
  await doc(page).evaluate((el, t) => el.scrollTo({ top: t }), top);
}

/** Scroll so the given heading's top sits `delta` px below (positive) or above the top edge. */
async function scrollHeadingTo(page: Page, h: Locator, delta: number): Promise<void> {
  const off = await offsetFromTop(page, h);
  const top = await doc(page).evaluate((el) => el.scrollTop);
  await scrollDocTo(page, top + off - delta);
}

async function currentEntries(page: Page): Promise<string[]> {
  return outline(page)
    .locator('[data-testid="outline-entry"][aria-current]')
    .allTextContents();
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await waitForFakeBackend(page);
});

test("[T001] the outline lists H1–H3 in order, nested by level, left of the doc", async ({ page }) => {
  await openSpec(page);
  await expect(doc(page)).toBeVisible();

  const nav = outline(page);
  await expect(nav).toBeVisible();
  await expect(entries(page)).toHaveText(ENTRIES.map(([t]) => t));
  await expect(nav.getByTestId("outline-item")).toHaveCount(ENTRIES.length);
  const levels = await nav
    .getByTestId("outline-item")
    .evaluateAll((lis) => lis.map((li) => li.getAttribute("data-level")));
  expect(levels).toEqual(ENTRIES.map(([, l]) => l));

  // No H4, no `#` lines from code or mermaid blocks, no markdown markup.
  await expect(nav).not.toContainText("Deep H4 heading");
  await expect(nav).not.toContainText("not a heading");
  await expect(nav).not.toContainText("mermaid line");
  await expect(nav).not.toContainText("**");
  await expect(nav).not.toContainText("`");

  // Nesting: R1 is inside Requirements, which is inside the H1.
  const requirements = nav
    .locator('li[data-level="2"]')
    .filter({ has: page.getByRole("button", { name: "Requirements", exact: true }) });
  await expect(requirements.getByTestId("outline-entry")).toHaveText([
    "Requirements",
    "R1 — First requirement",
    "Notes",
    "R2 — Second requirement",
    "Notes",
  ]);
  // Indentation increases per level.
  const x = async (t: string) => (await entry(page, t).boundingBox())!.x;
  expect(await x("Overview")).toBeGreaterThan(await x("Outline Fixture Spec"));
  expect(await x("Background with markup and code")).toBeGreaterThan(await x("Overview"));

  // Layout: rail | doc | comment margin.
  const [rail, article, margin] = await Promise.all([
    nav.boundingBox(),
    doc(page).boundingBox(),
    page.getByTestId("comment-margin").boundingBox(),
  ]);
  expect(rail!.x + rail!.width).toBeLessThanOrEqual(article!.x + 1);
  expect(article!.x + article!.width).toBeLessThanOrEqual(margin!.x + 1);
});

test("[T001] clicking an entry puts its heading at the top; the rail stays put", async ({ page }) => {
  await openSpec(page);
  const railBefore = await outline(page).boundingBox();

  await entry(page, "R2 — Second requirement").click();
  await expect.poll(() => offsetFromTop(page, heading(page, "R2 — Second requirement"))).toBeCloseTo(0, 0);
  expect(await doc(page).evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await expect.poll(() => currentEntries(page)).toEqual(["R2 — Second requirement"]);

  // The rail did not move while the document scrolled, and is still visible.
  expect(await outline(page).boundingBox()).toEqual(railBefore);
  await expect(entry(page, "Outline Fixture Spec")).toBeInViewport();
});

test("[T001] duplicate headings are separate entries that each navigate to their own heading", async ({
  page,
}) => {
  await openSpec(page);
  await expect(entry(page, "Notes", 0)).toBeVisible();
  await expect(entry(page, "Notes", 1)).toBeVisible();

  await entry(page, "Notes", 1).click();
  await expect.poll(() => offsetFromTop(page, heading(page, "Notes", 1))).toBeCloseTo(0, 0);
  await expect(doc(page).getByText("The second notes section.")).toBeInViewport();
  await expect(entry(page, "Notes", 1)).toHaveAttribute("aria-current", "location");
  await expect(entry(page, "Notes", 0)).not.toHaveAttribute("aria-current", /.*/);

  await entry(page, "Notes", 0).click();
  await expect.poll(() => offsetFromTop(page, heading(page, "Notes", 0))).toBeCloseTo(0, 0);
  await expect(entry(page, "Notes", 0)).toHaveAttribute("aria-current", "location");
  await expect(entry(page, "Notes", 1)).not.toHaveAttribute("aria-current", /.*/);
});

test("[T001] exactly one entry is active and it follows scrolling", async ({ page }) => {
  await openSpec(page);

  // At the very top: the first entry.
  await expect.poll(() => currentEntries(page)).toEqual(["Outline Fixture Spec"]);

  // Overview's top just past the top edge → Overview.
  await scrollHeadingTo(page, heading(page, "Overview"), -5);
  await expect.poll(() => currentEntries(page)).toEqual(["Overview"]);

  // Validation still 20px below the top → the heading before it (second Notes).
  await scrollHeadingTo(page, heading(page, "Validation"), 20);
  await expect.poll(() => currentEntries(page)).toEqual(["Notes"]);
  await expect(entry(page, "Notes", 1)).toHaveAttribute("aria-current", "location");

  // Exactly at the top edge → Validation.
  await scrollHeadingTo(page, heading(page, "Validation"), 0);
  await expect.poll(() => currentEntries(page)).toEqual(["Validation"]);

  // Back to the top → the first entry again.
  await scrollDocTo(page, 0);
  await expect.poll(() => currentEntries(page)).toEqual(["Outline Fixture Spec"]);
});

test("[T001] toggles collapse/expand descendants; a hidden active entry highlights its ancestor", async ({
  page,
}) => {
  await openSpec(page);
  const toggles = outline(page).getByTestId("outline-toggle");
  // Toggles only on entries with children: the H1s, Overview and Requirements.
  await expect(toggles).toHaveCount(4);
  for (const t of await toggles.all()) await expect(t).toHaveAttribute("aria-expanded", "true");

  const reqToggle = outline(page).getByRole("button", { name: "Sub-sections of Requirements" });
  await reqToggle.click();
  await expect(reqToggle).toHaveAttribute("aria-expanded", "false");
  await expect(entry(page, "R1 — First requirement")).toHaveCount(0);
  await expect(entries(page).filter({ hasText: /^Notes$/ })).toHaveCount(0);
  // The document is unchanged.
  await expect(heading(page, "R1 — First requirement")).toHaveCount(1);
  await expect(heading(page, "Notes", 1)).toHaveCount(1);

  // R1 active but hidden → Requirements is highlighted.
  await scrollHeadingTo(page, heading(page, "R1 — First requirement"), 0);
  await expect.poll(() => currentEntries(page)).toEqual(["Requirements"]);

  // Collapsing the H1 hides Requirements too → the H1 is highlighted.
  const topToggle = outline(page).getByRole("button", { name: "Sub-sections of Outline Fixture Spec" });
  await topToggle.click();
  await expect(entry(page, "Requirements")).toHaveCount(0);
  await expect.poll(() => currentEntries(page)).toEqual(["Outline Fixture Spec"]);

  // Expanding both restores the entries and the real active one.
  await topToggle.click();
  await reqToggle.click();
  await expect(entries(page)).toHaveCount(ENTRIES.length);
  await expect.poll(() => currentEntries(page)).toEqual(["R1 — First requirement"]);
});

test("[T001] an external spec edit updates the outline and keeps unchanged entries' collapse state", async ({
  page,
}) => {
  await openSpec(page);
  await outline(page).getByRole("button", { name: "Sub-sections of Requirements" }).click();
  await outline(page).getByRole("button", { name: "Sub-sections of Overview" }).click();

  // Overview's heading text changes (new key); Requirements is unchanged; a new
  // section is added.
  const changed = OUTLINE_SPEC.replace("## Overview", "## Summary").replace(
    "## Validation",
    "## Added Section\n\nNew text.\n\n## Validation",
  );
  await changeSpecOnDisk(page, changed);

  await expect(entry(page, "Added Section")).toBeVisible();
  await expect(entry(page, "Summary")).toBeVisible();
  await expect(entry(page, "Overview")).toHaveCount(0);
  // Requirements kept its collapsed state; the renamed entry starts expanded.
  await expect(
    outline(page).getByRole("button", { name: "Sub-sections of Requirements" }),
  ).toHaveAttribute("aria-expanded", "false");
  await expect(entry(page, "R1 — First requirement")).toHaveCount(0);
  await expect(
    outline(page).getByRole("button", { name: "Sub-sections of Summary" }),
  ).toHaveAttribute("aria-expanded", "true");
  await expect(entry(page, "Background with markup and code")).toBeVisible();
});

test("[T001] entries and toggles work with Tab + Enter/Space", async ({ page }) => {
  await openSpec(page);

  const firstToggle = outline(page).getByRole("button", { name: "Sub-sections of Outline Fixture Spec" });
  await firstToggle.focus();
  await page.keyboard.press("Tab");
  await expect(entry(page, "Outline Fixture Spec")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(outline(page).getByRole("button", { name: "Sub-sections of Overview" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(entry(page, "Overview")).toBeFocused();

  // Enter on an entry scrolls to it.
  await page.keyboard.press("Enter");
  await expect.poll(() => offsetFromTop(page, heading(page, "Overview"))).toBeCloseTo(0, 0);
  await expect(entry(page, "Overview")).toHaveAttribute("aria-current", "location");

  // Space on a toggle collapses, Enter expands.
  const reqToggle = outline(page).getByRole("button", { name: "Sub-sections of Requirements" });
  await reqToggle.focus();
  await page.keyboard.press("Space");
  await expect(reqToggle).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("Enter");
  await expect(reqToggle).toHaveAttribute("aria-expanded", "true");

  // Space on an entry scrolls too.
  await entry(page, "Glossary").focus();
  await page.keyboard.press("Space");
  await expect.poll(() => doc(page).evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await expect.poll(() => offsetFromTop(page, heading(page, "Glossary"))).toBeLessThan(5);
});

test("[T001] no headings → no rail; missing spec → empty state without rail", async ({ page }) => {
  await openSpec(page, "Just a paragraph.\n\n#### Only an H4\n\n```\n# code\n```\n");
  await expect(doc(page)).toContainText("Just a paragraph.");
  await expect(outline(page)).toHaveCount(0);
  await expect(page.locator(".spec")).not.toHaveClass(/has-outline/);
  // The doc then starts at the left edge of the view as before.
  const [spec, article] = await Promise.all([
    page.locator(".spec").boundingBox(),
    doc(page).boundingBox(),
  ]);
  expect(Math.abs(article!.x - spec!.x)).toBeLessThan(1);

  await page.getByRole("button", { name: "All projects" }).click();
  await openSpec(page, null);
  await expect(page.getByTestId("spec-empty")).toBeVisible();
  await expect(page.getByTestId("spec-empty")).toContainText("No spec yet");
  await expect(outline(page)).toHaveCount(0);
});

test("[T001] the Spec view with the outline passes axe in light and dark", async ({ page }) => {
  for (const theme of ["light", "dark"] as const) {
    await page.getByTestId("settings-open").click();
    await page.getByTestId(`theme-${theme}`).click();
    await page.getByRole("button", { name: "All projects" }).click();
    await openSpec(page);
    await expect(outline(page)).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.getAttribute("data-theme")))
      .toBe(theme);
    // Exercise the active + collapsed states too.
    await entry(page, "Validation").click();
    await outline(page).getByRole("button", { name: "Sub-sections of Requirements" }).click();
    await expectNoSeriousA11yIssues(page, `spec with outline (${theme})`);
  }
});

// --- Comments with the rail present (R2) ---------------------------------------

/** Select from (`startText` in `startSel`) to (`endText` in the article), then mouseup on the article. */
async function select(
  page: Page,
  start: { selector: string; text: string; offset?: number },
  endText: string,
): Promise<void> {
  await page.evaluate(
    ({ start, endText }) => {
      const find = (root: Element, q: string) => {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const i = (n.textContent ?? "").indexOf(q);
          if (i !== -1) return { node: n, index: i };
        }
        throw new Error(`text not found: ${q}`);
      };
      const article = document.querySelector('[data-testid="spec-view"]')!;
      const s = find(document.querySelector(start.selector)!, start.text);
      const e = find(article, endText);
      const range = document.createRange();
      range.setStart(s.node, s.index + (start.offset ?? 0));
      range.setEnd(e.node, e.index + endText.length);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
      article.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    },
    { start, endText },
  );
}

test("[T001] comments work with the rail present and never quote outline text", async ({ page }) => {
  await openSpec(page);
  await expect(outline(page)).toBeVisible();

  // A selection that starts in the outline offers no comment.
  await select(page, { selector: '[aria-label="Outline"]', text: "Overview" }, "The outline anchor");
  await expect(page.getByTestId("selection-popover")).toHaveCount(0);

  // A selection inside the article works as before; the popover sits over the doc.
  const quote = "outline anchor sentence";
  await select(page, { selector: '[data-testid="spec-view"]', text: quote }, quote);
  const pop = page.getByTestId("selection-popover");
  await expect(pop).toBeVisible();
  const [popBox, railBox] = await Promise.all([pop.boundingBox(), outline(page).boundingBox()]);
  expect(popBox!.x).toBeGreaterThanOrEqual(railBox!.x + railBox!.width);

  await page.getByTestId("add-comment").click();
  await page.getByTestId("comment-input").fill("First body");
  await page.getByTestId("comment-save").click();

  const card = page.getByTestId("spec-comment");
  await expect(card).toHaveCount(1);
  await expect(card.locator("q")).toHaveText(quote);
  await expect(page.getByTestId("spec-mark")).toHaveText(quote);

  // Edit.
  await card.getByTestId("comment-edit").click();
  await page.getByTestId("comment-input").fill("Edited body");
  await page.getByTestId("comment-save").click();
  await expect(card.getByTestId("comment-body")).toHaveText("Edited body");

  // A second comment under a duplicate heading, then delete it.
  await select(page, { selector: '[data-testid="spec-view"]', text: "The second notes section." }, "The second notes section.");
  await page.getByTestId("add-comment").click();
  await page.getByTestId("comment-input").fill("To delete");
  await page.getByTestId("comment-save").click();
  await expect(card).toHaveCount(2);
  await card.nth(1).getByTestId("comment-delete").click();
  await expect(card).toHaveCount(1);

  // The tray sits over the doc column, not the rail.
  const [tray, rail] = await Promise.all([
    page.getByTestId("send-comments").boundingBox(),
    outline(page).boundingBox(),
  ]);
  expect(tray!.x).toBeGreaterThanOrEqual(rail!.x + rail!.width);

  // Send: one chat message carrying the quote, and no outline-only text.
  await page.getByTestId("send-all").click();
  await expect(page.getByTestId("plan-chat")).toBeVisible();
  const message = page.getByTestId("chat-user").first();
  await expect(message).toContainText(quote);
  await expect(message).toContainText("Edited body");
});

// --- Outline in the Architecture view (R3, task 002) -----------------------------
// The `in-progress` workspace is served with tests/fixtures/outline/design.md as
// its docs/design.md: nested headings, an H4, four mermaid blocks (three valid,
// one failing) with `#` lines inside mermaid and bash blocks, and enough content
// to scroll. The content column (`arch-scroll`) is the scroll container.

const OUTLINE_DESIGN = readFileSync(resolve("tests/fixtures/outline/design.md"), "utf8");

const ARCH_ENTRIES = [
  ["Outline Fixture Design", "1"],
  ["Context", "2"],
  ["Goals", "3"],
  ["Components", "2"],
  ["Outline module", "3"],
  ["Views", "3"],
  ["Decisions", "2"],
  ["Appendix", "1"],
  ["Glossary", "2"],
];

/** Serve `markdown` as the in-progress workspace's design, open it and go to Plan › Architecture. */
async function openArch(page: Page, markdown: string | null = OUTLINE_DESIGN): Promise<void> {
  await page.evaluate(
    ([p, md]) => {
      const f = (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend;
      f.resetFakeBackend();
      f.setWorkspaceOverride(p!, { ...f.getFixtureWorkspace(p!)!, design_markdown: md });
      f.setNextFolderPick(p!);
    },
    [PATH, markdown] as const,
  );
  await page.getByRole("button", { name: "Open project" }).first().click();
  await page.getByTestId("plan-tab-arch").click();
}

async function changeDesignOnDisk(page: Page, markdown: string): Promise<void> {
  await page.evaluate(
    ([p, md]) => {
      const f = (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend;
      f.setWorkspaceOverride(p, { ...f.getFixtureWorkspace(p)!, design_markdown: md });
      void f.emitWorkspaceChanged(p);
    },
    [PATH, markdown] as const,
  );
}

const archScroll = (page: Page) => page.getByTestId("arch-scroll");

/** Wait until every valid diagram is drawn and the failing one shows its error. */
async function diagramsRendered(page: Page): Promise<void> {
  await expect(page.getByTestId("mermaid-diagram").locator("svg")).toHaveCount(3);
  await expect(page.getByTestId("mermaid-error")).toHaveCount(1);
}

function archHeading(page: Page, text: string): Locator {
  return archScroll(page)
    .locator(".doc")
    .locator("h1, h2, h3")
    .filter({ hasText: new RegExp(`^${reEscape(text)}$`) });
}

async function archOffset(page: Page, h: Locator): Promise<number> {
  const [hb, sb] = await Promise.all([h.boundingBox(), archScroll(page).boundingBox()]);
  return hb!.y - sb!.y;
}

async function archScrollHeadingTo(page: Page, h: Locator, delta: number): Promise<void> {
  const off = await archOffset(page, h);
  await archScroll(page).evaluate((el, d) => el.scrollTo({ top: el.scrollTop + d }), off - delta);
}

test("[T002] Architecture: outline lists H1–H3 nested, left of the doc; diagrams add no entries", async ({
  page,
}) => {
  await openArch(page);
  await diagramsRendered(page);

  const nav = outline(page);
  await expect(nav).toBeVisible();
  await expect(entries(page)).toHaveText(ARCH_ENTRIES.map(([t]) => t));
  const levels = await nav
    .getByTestId("outline-item")
    .evaluateAll((lis) => lis.map((li) => li.getAttribute("data-level")));
  expect(levels).toEqual(ARCH_ENTRIES.map(([, l]) => l));
  await expect(nav).not.toContainText("Deep H4 heading");
  await expect(nav).not.toContainText("mermaid line");
  await expect(nav).not.toContainText("not a heading");

  // Mermaid still renders as before: the failing block shows its source, `#` line included.
  await expect(page.getByTestId("mermaid-error")).toContainText("# mermaid line in a broken diagram");

  // Nesting and indentation.
  const components = nav
    .locator('li[data-level="2"]')
    .filter({ has: page.getByRole("button", { name: "Components", exact: true }) });
  await expect(components.getByTestId("outline-entry")).toHaveText(["Components", "Outline module", "Views"]);
  const x = async (t: string) => (await entry(page, t).boundingBox())!.x;
  expect(await x("Context")).toBeGreaterThan(await x("Outline Fixture Design"));
  expect(await x("Goals")).toBeGreaterThan(await x("Context"));

  // Layout: rail | content column (Read-only header + doc).
  const [rail, content] = await Promise.all([nav.boundingBox(), archScroll(page).boundingBox()]);
  expect(rail!.x + rail!.width).toBeLessThanOrEqual(content!.x + 1);
  await expect(archScroll(page).getByTestId("arch-readonly")).toBeVisible();
});

test("[T002] Architecture: clicking an entry below rendered diagrams puts its heading at the top", async ({
  page,
}) => {
  await openArch(page);
  await diagramsRendered(page);
  const railBefore = await outline(page).boundingBox();

  for (const name of ["Views", "Decisions", "Outline module"]) {
    await entry(page, name).click();
    await expect.poll(() => archOffset(page, archHeading(page, name))).toBeCloseTo(0, 0);
    await expect.poll(() => currentEntries(page)).toEqual([name]);
  }
  expect(await archScroll(page).evaluate((el) => el.scrollTop)).toBeGreaterThan(0);

  // Only the content column scrolled: the rail did not move and is still visible.
  expect(await outline(page).boundingBox()).toEqual(railBefore);
  await expect(entry(page, "Outline Fixture Design")).toBeInViewport();
});

test("[T002] Architecture: active entry follows scrolling; collapse highlights the visible ancestor", async ({
  page,
}) => {
  await openArch(page);
  await diagramsRendered(page);
  await expect.poll(() => currentEntries(page)).toEqual(["Outline Fixture Design"]);

  await archScrollHeadingTo(page, archHeading(page, "Components"), 20);
  await expect.poll(() => currentEntries(page)).toEqual(["Goals"]);
  await archScrollHeadingTo(page, archHeading(page, "Components"), 0);
  await expect.poll(() => currentEntries(page)).toEqual(["Components"]);

  await archScrollHeadingTo(page, archHeading(page, "Views"), 0);
  await expect.poll(() => currentEntries(page)).toEqual(["Views"]);

  const toggles = outline(page).getByTestId("outline-toggle");
  await expect(toggles).toHaveCount(4);
  const compToggle = outline(page).getByRole("button", { name: "Sub-sections of Components" });
  await compToggle.click();
  await expect(compToggle).toHaveAttribute("aria-expanded", "false");
  await expect(entry(page, "Views")).toHaveCount(0);
  await expect(archHeading(page, "Views")).toHaveCount(1);
  await expect.poll(() => currentEntries(page)).toEqual(["Components"]);

  await compToggle.click();
  await expect.poll(() => currentEntries(page)).toEqual(["Views"]);

  await archScroll(page).evaluate((el) => el.scrollTo({ top: 0 }));
  await expect.poll(() => currentEntries(page)).toEqual(["Outline Fixture Design"]);
});

test("[T002] Architecture: an external design edit updates the outline and keeps collapse state", async ({
  page,
}) => {
  await openArch(page);
  await outline(page).getByRole("button", { name: "Sub-sections of Components" }).click();
  await outline(page).getByRole("button", { name: "Sub-sections of Context" }).click();

  const changed = OUTLINE_DESIGN.replace("## Context", "## Background").replace(
    "## Decisions",
    "## Added Section\n\nNew text.\n\n## Decisions",
  );
  await changeDesignOnDisk(page, changed);

  await expect(entry(page, "Added Section")).toBeVisible();
  await expect(entry(page, "Background")).toBeVisible();
  await expect(entry(page, "Context")).toHaveCount(0);
  await expect(
    outline(page).getByRole("button", { name: "Sub-sections of Components" }),
  ).toHaveAttribute("aria-expanded", "false");
  await expect(entry(page, "Views")).toHaveCount(0);
  await expect(
    outline(page).getByRole("button", { name: "Sub-sections of Background" }),
  ).toHaveAttribute("aria-expanded", "true");
  await expect(entry(page, "Goals")).toBeVisible();
});

test("[T002] Architecture: entries and toggles work with Tab + Enter/Space", async ({ page }) => {
  await openArch(page);
  await diagramsRendered(page);

  await outline(page).getByRole("button", { name: "Sub-sections of Outline Fixture Design" }).focus();
  await page.keyboard.press("Tab");
  await expect(entry(page, "Outline Fixture Design")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(outline(page).getByRole("button", { name: "Sub-sections of Context" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(entry(page, "Context")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect.poll(() => archOffset(page, archHeading(page, "Context"))).toBeCloseTo(0, 0);
  await expect(entry(page, "Context")).toHaveAttribute("aria-current", "location");

  const compToggle = outline(page).getByRole("button", { name: "Sub-sections of Components" });
  await compToggle.focus();
  await page.keyboard.press("Space");
  await expect(compToggle).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("Enter");
  await expect(compToggle).toHaveAttribute("aria-expanded", "true");

  await entry(page, "Decisions").focus();
  await page.keyboard.press("Space");
  await expect.poll(() => archOffset(page, archHeading(page, "Decisions"))).toBeCloseTo(0, 0);
});

test("[T002] Architecture: no headings → no rail; missing design → empty state without rail", async ({
  page,
}) => {
  await openArch(page, "Just a paragraph.\n\n#### Only an H4\n\n```mermaid\nflowchart LR\n  A --> B\n```\n");
  await expect(page.getByTestId("architecture-view")).toContainText("Just a paragraph.");
  await expect(page.getByTestId("mermaid-diagram").locator("svg")).toBeVisible();
  await expect(outline(page)).toHaveCount(0);
  await expect(page.getByTestId("architecture-view")).not.toHaveClass(/has-outline/);
  const [view, content] = await Promise.all([
    page.getByTestId("architecture-view").boundingBox(),
    archScroll(page).boundingBox(),
  ]);
  expect(Math.abs(content!.x - view!.x)).toBeLessThan(1);
  expect(Math.abs(content!.width - view!.width)).toBeLessThan(1);

  await page.getByRole("button", { name: "All projects" }).click();
  await openArch(page, null);
  await expect(page.getByTestId("arch-empty")).toBeVisible();
  await expect(page.getByTestId("arch-empty")).toContainText("No design yet");
  await expect(outline(page)).toHaveCount(0);
});

test("[T002] the Architecture view with the outline passes axe in light and dark", async ({ page }) => {
  for (const theme of ["light", "dark"] as const) {
    await page.getByTestId("settings-open").click();
    await page.getByTestId(`theme-${theme}`).click();
    await page.getByRole("button", { name: "All projects" }).click();
    await openArch(page);
    await expect(outline(page)).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.getAttribute("data-theme")))
      .toBe(theme);
    await diagramsRendered(page);
    await entry(page, "Decisions").click();
    await outline(page).getByRole("button", { name: "Sub-sections of Components" }).click();
    await expectNoSeriousA11yIssues(page, `architecture with outline (${theme})`);
  }
});
