#!/usr/bin/env node
// Prepares a release in the working tree (used by .github/workflows/release.yml):
//   - picks the next calendar version from the git tags (YYYY.MM.X),
//   - collects the commits since the previous release into changelog sections,
//   - prepends them to CHANGELOG.md and sets the app version,
//   - writes the GitHub release notes to $RUNNER_TEMP (or the OS temp dir).
// Prints the result as key=value lines and appends them to $GITHUB_OUTPUT when set.
// Run locally to preview: `node scripts/release/prepare.mjs` (then `git checkout .` to undo).

import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { changelogSection, groupCommits, latestTag, nextRelease, prependChangelog, releaseNotes } from "./lib.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const repo = process.env.GITHUB_REPOSITORY ?? "jondeandres/specloop-ui";
const now = new Date();

const tags = git("tag", "--list").split("\n").filter(Boolean);
const { tag, version } = nextRelease(tags, now);
const previous = latestTag(tags);
const range = previous ? [`${previous}..HEAD`] : ["HEAD"];
const subjects = git("log", "--no-merges", "--format=%s", ...range).split("\n").filter(Boolean);
const groups = groupCommits(subjects);
const compareUrl = previous ? `https://github.com/${repo}/compare/${previous}...${tag}` : null;
const section = changelogSection({ tag, date: now, groups, compareUrl });

const changelogPath = join(root, "CHANGELOG.md");
const existing = existsSync(changelogPath) ? readFileSync(changelogPath, "utf8") : "";
writeFileSync(changelogPath, prependChangelog(existing, section));

for (const file of ["src-tauri/tauri.conf.json", "package.json"]) {
  const path = join(root, file);
  // Replace only the top-level "version" line so the file's formatting is kept.
  const text = readFileSync(path, "utf8");
  const updated = text.replace(/^(  "version": )"[^"]*"/m, `$1"${version}"`);
  if (updated === text && !text.includes(`"version": "${version}"`)) throw new Error(`no version field in ${file}`);
  writeFileSync(path, updated);
}

const dmgName = `Specloop-UI_${tag}_aarch64.dmg`;
const notesPath = join(process.env.RUNNER_TEMP ?? tmpdir(), "release-notes.md");
mkdirSync(dirname(notesPath), { recursive: true });
writeFileSync(notesPath, releaseNotes({ tag, section, dmgName }));

const outputs = { tag, version, previous: previous ?? "", notes_file: notesPath, dmg_name: dmgName };
const lines = Object.entries(outputs).map(([k, v]) => `${k}=${v}`).join("\n");
console.log(lines);
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, lines + "\n");
