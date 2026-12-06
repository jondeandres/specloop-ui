import { describe, expect, it } from "vitest";
import { changelogSection, groupCommits, latestTag, nextRelease, prependChangelog, releaseNotes } from "./lib.mjs";

const dec = new Date("2026-12-06T10:00:00Z");
const jan = new Date("2027-01-03T10:00:00Z");

describe("nextRelease", () => {
  it("starts at 1 in a month without releases", () => {
    expect(nextRelease([], dec)).toEqual({ tag: "2026.12.1", version: "2026.12.1" });
    expect(nextRelease(["2026.11.4"], dec).tag).toBe("2026.12.1");
  });

  it("increments within the month, by number not text", () => {
    expect(nextRelease(["2026.12.1", "2026.12.9", "2026.12.10"], dec).tag).toBe("2026.12.11");
  });

  it("ignores tags that are not calendar versions", () => {
    expect(nextRelease(["v0.1.0", "2026.12.x", "2025.12.3"], dec).tag).toBe("2026.12.1");
  });

  it("keeps the two-digit month in the tag but not in the semver version", () => {
    expect(nextRelease(["2027.01.1"], jan)).toEqual({ tag: "2027.01.2", version: "2027.1.2" });
  });
});

describe("latestTag", () => {
  it("returns the highest calendar version", () => {
    expect(latestTag(["2026.11.3", "2026.12.10", "2026.12.9", "v1.0.0"])).toBe("2026.12.10");
    expect(latestTag(["2026.12.2", "2027.01.1"])).toBe("2027.01.1");
  });

  it("returns null without releases", () => {
    expect(latestTag(["v0.1.0"])).toBeNull();
  });
});

describe("groupCommits", () => {
  it("sorts task commits, fixes, docs and the rest; skips merges and release commits", () => {
    const g = groupCommits([
      "[T007] Watch the workspace",
      "feat: release pipeline",
      "fix: crash on empty spec",
      "Add README, architecture guide and product images",
      "test: faster e2e",
      "Merge pull request #1 from x/y",
      "release: 2026.12.1",
    ]);
    expect(g.features).toEqual(["[T007] Watch the workspace", "feat: release pipeline"]);
    expect(g.fixes).toEqual(["fix: crash on empty spec"]);
    expect(g.docs).toEqual(["Add README, architecture guide and product images"]);
    expect(g.other).toEqual(["test: faster e2e"]);
  });
});

describe("changelog", () => {
  const groups = groupCommits(["[T001] Bootstrap", "fix: typo"]);

  it("renders a dated section with only the non-empty groups and the diff link", () => {
    const s = changelogSection({ tag: "2026.12.2", date: dec, groups, compareUrl: "https://x/compare/a...b" });
    expect(s).toContain("## 2026.12.2 — 2026-12-06");
    expect(s).toContain("### Features\n\n- [T001] Bootstrap");
    expect(s).toContain("### Fixes\n\n- fix: typo");
    expect(s).not.toContain("### Other changes");
    expect(s).toContain("**Full diff:** https://x/compare/a...b");
  });

  it("says so when there are no changes", () => {
    const s = changelogSection({ tag: "2026.12.2", date: dec, groups: groupCommits([]), compareUrl: null });
    expect(s).toContain("No changes since the previous release.");
  });

  it("creates the file, then puts each new release above the older ones", () => {
    const first = prependChangelog("", "## 2026.12.1 — 2026-12-01\n\n- a\n");
    expect(first.startsWith("# Changelog\n")).toBe(true);
    const second = prependChangelog(first, "## 2026.12.2 — 2026-12-06\n\n- b\n");
    expect(second.indexOf("## 2026.12.2")).toBeLessThan(second.indexOf("## 2026.12.1"));
    expect(second.match(/^# Changelog/gm)).toHaveLength(1);
  });

  it("release notes start with install steps for the unsigned build and keep the changes", () => {
    const section = changelogSection({ tag: "2026.12.2", date: dec, groups, compareUrl: null });
    const notes = releaseNotes({ tag: "2026.12.2", section, dmgName: "Specloop-UI_2026.12.2_aarch64.dmg" });
    expect(notes.startsWith("## Install")).toBe(true);
    expect(notes).toContain("Specloop-UI_2026.12.2_aarch64.dmg");
    expect(notes).toContain("xattr -dr com.apple.quarantine");
    expect(notes).toContain("## Features\n\n- [T001] Bootstrap");
    expect(notes).not.toContain("## 2026.12.2 —");
  });
});
