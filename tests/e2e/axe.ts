// Accessibility check helper (R12, ADR-009), shared by the e2e specs that assert
// no serious or critical a11y issues on a screen in both themes. Later tasks
// (which build S0/S2/S3/S6/S7b) call `expectNoSeriousA11yIssues` after rendering
// a screen. Kept here so the axe configuration (which severities fail) lives in
// one place.

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";

/** Impact levels that fail the check; "minor"/"moderate" are reported but tolerated. */
const FAILING_IMPACTS = new Set(["serious", "critical"]);

/**
 * Run axe-core over the current page (or a CSS-selector subtree, via `include`)
 * and assert it reports no serious or critical violations. `context` scopes the
 * message so a failure says which screen/theme tripped it.
 */
export async function expectNoSeriousA11yIssues(
  page: Page,
  context = "page",
  include?: string,
): Promise<void> {
  let builder = new AxeBuilder({ page });
  if (include) builder = builder.include(include);
  const results = await builder.analyze();
  const serious = results.violations.filter((v) => FAILING_IMPACTS.has(v.impact ?? ""));
  const summary = serious
    .map((v) => `${v.impact} · ${v.id}: ${v.help} (${v.nodes.length} node(s))`)
    .join("\n");
  expect(serious, `${context}: serious/critical a11y issues:\n${summary}`).toEqual([]);
}
