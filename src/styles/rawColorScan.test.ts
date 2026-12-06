import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { scanForRawColors } from "../../tests/support/rawColorScan";

// R12 / ADR-009: colours come only from the design tokens. This gate fails the
// suite if any component writes a raw colour value. tokens.css is the single
// place real values live, so it is the only exclusion.
describe("raw-colour scan", () => {
  it("fails on a planted raw hex in a fixture file", () => {
    const hits = scanForRawColors(resolve("tests/fixtures/raw-color"));
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.some((h) => h.file === "planted.tsx")).toBe(true);
  });

  it("passes on src/ (every colour is a token reference)", () => {
    // tokens.css is the single file that holds real colour values. The scanner
    // itself lives under tests/, so scanning src/ never trips on its patterns.
    const hits = scanForRawColors(resolve("src"), ["styles/tokens.css"]);
    // Surface the offending lines in the failure message if any slip in.
    expect(hits, JSON.stringify(hits, null, 2)).toEqual([]);
  });
});
