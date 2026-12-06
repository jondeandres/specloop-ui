import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// R12 / ADR-009: the design tokens are the single source of colour, type, spacing,
// radius and elevation. `src/styles/tokens.css` must be a verbatim copy of the
// design contract `docs/ui/tokens.css` (committed into the repo from the Specloop
// workspace's `docs/ui/`). This test fails the moment the two drift, so the app can
// never ship a look that diverges from the committed design contract.
describe("design tokens", () => {
  it("src/styles/tokens.css is identical to docs/ui/tokens.css", () => {
    // Resolved from the vitest `frontend` root (the repo root); readable under
    // happy-dom where `import.meta.url` is not a file: URL.
    const appTokens = readFileSync(resolve("src/styles/tokens.css"), "utf8");
    const designTokens = readFileSync(resolve("docs/ui/tokens.css"), "utf8");
    expect(appTokens).toBe(designTokens);
  });
});
