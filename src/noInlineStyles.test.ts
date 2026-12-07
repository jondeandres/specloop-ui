import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// R1/R12 (task 013) — the restyled shell screens carry no inline style objects:
// every colour, size and radius comes from tokens via Tailwind utilities / the
// shared .btn/.input classes. This guards acceptance criterion 4 for the three
// files the task names.

const FILES = [
  "App.tsx",
  "ProjectShell.tsx",
  "SettingsPanel.tsx",
  "outline/DocOutline.tsx",
  "outline/useDocOutline.ts",
];

describe("restyled shell screens have no inline style objects", () => {
  for (const file of FILES) {
    it(`${file} uses no style={...}`, () => {
      const src = readFileSync(join(__dirname, file), "utf8");
      expect(src.includes("style=")).toBe(false);
    });
  }
});
