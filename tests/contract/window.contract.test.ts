import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

// R12 (task 039) — the main window cannot be made smaller than the minimum size
// the layout is verified at (980×640, tests/e2e/finalize-fixes.spec.ts).
describe("tauri.conf.json main window", () => {
  it("[T039] sets minWidth 980 and minHeight 640", () => {
    const conf = JSON.parse(readFileSync(resolve(__dirname, "../../src-tauri/tauri.conf.json"), "utf8"));
    const main = conf.app.windows[0];
    expect(main.minWidth).toBe(980);
    expect(main.minHeight).toBe(640);
  });
});
