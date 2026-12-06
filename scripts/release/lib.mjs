// Pure helpers for the release pipeline (.github/workflows/release.yml).
// Versions are calendar based: YYYY.MM.X, X counting releases within the month.

/** A release tag: `2026.12.3`. */
const TAG_RE = /^(\d{4})\.(\d{2})\.(\d+)$/;

/**
 * The next release for `date` given the existing git tags.
 * `tag` keeps the two-digit month (YYYY.MM.X). `version` is the same release as
 * semver for Cargo/Tauri/npm, which forbid leading zeros: 2026.01.2 → 2026.1.2.
 */
export function nextRelease(tags, date) {
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + 1;
  const mm = String(month).padStart(2, "0");
  let last = 0;
  for (const tag of tags) {
    const m = TAG_RE.exec(tag.trim());
    if (m && Number(m[1]) === year && m[2] === mm) last = Math.max(last, Number(m[3]));
  }
  const n = last + 1;
  return { tag: `${year}.${mm}.${n}`, version: `${year}.${month}.${n}` };
}

/** The newest release tag in `tags` (by version, not by date), or null. */
export function latestTag(tags) {
  const parsed = tags
    .map((t) => t.trim())
    .map((t) => [t, TAG_RE.exec(t)])
    .filter(([, m]) => m)
    .map(([t, m]) => [t, Number(m[1]), Number(m[2]), Number(m[3])]);
  parsed.sort((a, b) => a[1] - b[1] || a[2] - b[2] || a[3] - b[3]);
  return parsed.length ? parsed[parsed.length - 1][0] : null;
}

const SECTIONS = [
  ["features", "Features"],
  ["fixes", "Fixes"],
  ["docs", "Documentation"],
  ["other", "Other changes"],
];

/** Sort commit subjects into changelog sections; release and merge commits are skipped. */
export function groupCommits(subjects) {
  const groups = { features: [], fixes: [], docs: [], other: [] };
  for (const raw of subjects) {
    const s = raw.trim();
    if (!s || /^Merge (pull request|branch)/.test(s) || /^release: /i.test(s)) continue;
    if (/^\[T\d+\]/.test(s) || /^feat(\(.+\))?!?:/i.test(s)) groups.features.push(s);
    else if (/^fix(\(.+\))?!?:/i.test(s) || /^fix\b/i.test(s)) groups.fixes.push(s);
    else if (/^docs?(\(.+\))?:/i.test(s) || /\breadme\b/i.test(s)) groups.docs.push(s);
    else groups.other.push(s);
  }
  return groups;
}

/** The changelog section for one release (Markdown, starting with `## <tag>`). */
export function changelogSection({ tag, date, groups, compareUrl }) {
  const day = date.toISOString().slice(0, 10);
  const lines = [`## ${tag} — ${day}`, ""];
  let any = false;
  for (const [key, title] of SECTIONS) {
    if (!groups[key].length) continue;
    any = true;
    lines.push(`### ${title}`, "", ...groups[key].map((s) => `- ${s}`), "");
  }
  if (!any) lines.push("No changes since the previous release.", "");
  if (compareUrl) lines.push(`**Full diff:** ${compareUrl}`, "");
  return lines.join("\n");
}

/** CHANGELOG.md with `section` added as the newest entry. */
export function prependChangelog(existing, section) {
  const header = "# Changelog\n\nAll notable changes to Specloop UI. Versions follow `YYYY.MM.X` (calendar versioning).\n";
  const first = existing ? existing.search(/^## /m) : -1;
  const older = first >= 0 ? existing.slice(first).trimEnd() : "";
  return `${header}\n${section.trimEnd()}\n${older ? `\n${older}\n` : ""}`;
}

/** The GitHub release notes: install instructions for the unsigned build, then the changes. */
export function releaseNotes({ tag, section, dmgName }) {
  const changes = section.split("\n").slice(2).join("\n").replace(/^### /gm, "## ");
  return [
    `## Install`,
    ``,
    `1. Download **${dmgName}** below (Apple Silicon) and drag **Specloop UI** to Applications.`,
    `2. This build is not notarized by Apple. On first launch, open it once with right-click → **Open**, or run:`,
    ``,
    "   ```bash",
    `   xattr -dr com.apple.quarantine "/Applications/Specloop UI.app"`,
    "   ```",
    ``,
    `Requires Node.js 20+ and Claude Code 2.1.337+ with the [Specloop plugin](https://github.com/jondeandres/specloop).`,
    ``,
    changes.trim(),
    ``,
  ].join("\n");
}
