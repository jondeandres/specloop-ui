import { expect, test, type Page } from "@playwright/test";

import { expectNoSeriousA11yIssues } from "./axe";
import { fixturePath, type FixtureWorkspace } from "./fixture-paths";

// R5 + R12 (task 022) — the Architecture view in the Plan section (prototype S5),
// driven against the fake backend (ADR-005). The `in-progress` fixture has a
// docs/design.md with markdown plus two Mermaid blocks — one valid (drawn as SVG)
// and one intentionally malformed (shown as an error panel with its source) — so
// it exercises diagram rendering, the failure path and the read-only layout. The
// `spec-only` fixture has no docs/design.md so it shows the S5 empty state whose
// action asks the agent for the design (/specloop:design-review in the chat).

type Workspace = { design_markdown: string | null; [k: string]: unknown };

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

/** Add a fixture workspace (which enters its shell) and open Plan › Architecture. */
async function openArch(page: Page, fixture: FixtureWorkspace): Promise<string> {
  const path = fixturePath(fixture);
  await page.evaluate((p) => {
    const f = (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend;
    f.resetFakeBackend();
    f.setNextFolderPick(p);
  }, path);

  await page.getByRole("button", { name: "Open project" }).first().click();
  await page.getByTestId("plan-tab-arch").click();
  return path;
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await waitForFakeBackend(page);
});

test("[T022] design.md renders with a valid Mermaid block drawn as an SVG", async ({ page }) => {
  await openArch(page, "in-progress");

  const view = page.getByTestId("architecture-view");
  await expect(view).toBeVisible();

  // Read-only: a lock marker, and no comment/edit controls.
  await expect(view).toContainText(/read-only/i);
  await expect(page.getByTestId("comment-margin")).toHaveCount(0);
  await expect(page.getByTestId("add-comment")).toHaveCount(0);

  // Markdown headings from the fixture design.md render.
  await expect(view.getByRole("heading", { name: "Components" })).toBeVisible();

  // The valid block becomes an <svg>; wait for the async render to finish.
  const diagram = page.getByTestId("mermaid-diagram").first();
  await expect(diagram.locator("svg")).toBeVisible();
});

test("[T022] an invalid Mermaid block shows an error and its source; the rest renders", async ({
  page,
}) => {
  await openArch(page, "in-progress");

  // The malformed stateDiagram block shows an error panel carrying its own source.
  const err = page.getByTestId("mermaid-error");
  await expect(err).toBeVisible();
  await expect(err).toContainText(/could not be drawn|error/i);
  await expect(err).toContainText("stateDiagram-v2");

  // The valid diagram still rendered, and the surrounding prose still shows.
  await expect(page.getByTestId("mermaid-diagram").locator("svg").first()).toBeVisible();
  await expect(page.getByTestId("architecture-view")).toContainText(
    "The rest of the document keeps rendering",
  );
});

test("[T022] a workspace with no design.md shows the empty state asking the agent", async ({
  page,
}) => {
  await openArch(page, "spec-only");

  const empty = page.getByTestId("arch-empty");
  await expect(empty).toBeVisible();
  await expect(empty).toContainText("design.md");
  await expect(page.getByTestId("architecture-view")).toHaveCount(0);

  // The action asks the agent for the design: it switches to Chat and queues the
  // /specloop:design-review request for the agent.
  await empty.getByRole("button", { name: /design/i }).click();
  await expect(page.getByTestId("plan-tab-chat")).toHaveAttribute("aria-selected", "true");
  const sent = page.getByTestId("plan-chat").getByTestId("chat-user");
  await expect(sent).toContainText("/specloop:design-review");
});

test("[T022] an external design change re-renders without a reload", async ({ page }) => {
  const path = await openArch(page, "in-progress");
  await expect(page.getByTestId("mermaid-diagram").locator("svg").first()).toBeVisible();

  // Simulate docs/design.md changing on disk: push new markdown, fire the watcher.
  await page.evaluate((p) => {
    const f = (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend;
    const base = f.getFixtureWorkspace(p)!;
    f.setWorkspaceOverride(p, {
      ...base,
      design_markdown: "# Rewritten Design\n\n## Fresh Section\n\nNew prose from the loop.",
    });
    void f.emitWorkspaceChanged(p);
  }, path);

  const view = page.getByTestId("architecture-view");
  await expect(view.getByRole("heading", { level: 1 })).toContainText("Rewritten Design");
  await expect(view).toContainText("New prose from the loop.");
});

test("[T022] the Architecture view (S5) passes the a11y check in light and dark", async ({
  page,
}) => {
  await openArch(page, "in-progress");
  await expect(page.getByTestId("mermaid-diagram").locator("svg").first()).toBeVisible();

  await setTheme(page, "in-progress", "light");
  await expect.poll(() => dataTheme(page)).toBe("light");
  await expect(page.getByTestId("mermaid-diagram").locator("svg").first()).toBeVisible();
  await expectNoSeriousA11yIssues(page, "architecture S5 (light)");

  await setTheme(page, "in-progress", "dark");
  await expect.poll(() => dataTheme(page)).toBe("dark");
  await expect(page.getByTestId("mermaid-diagram").locator("svg").first()).toBeVisible();
  await expectNoSeriousA11yIssues(page, "architecture S5 (dark)");
});

function dataTheme(page: Page): Promise<string | null> {
  return page.evaluate(() => document.documentElement.getAttribute("data-theme"));
}

/** Set the theme via the Settings radiogroup, then return to the Architecture tab. */
async function setTheme(
  page: Page,
  fixture: FixtureWorkspace,
  theme: "light" | "dark",
): Promise<void> {
  await page.getByTestId("settings-open").click();
  await page.getByTestId(`theme-${theme}`).click();
  await page.getByRole("button", { name: "All projects" }).click();
  await openArch(page, fixture);
}
