// Raw-colour scan (R12, ADR-009). Colours must come only from the design tokens
// (tokens.css); component code references them as `var(--token)` and never writes
// a colour value directly. This scanner flags the literal forms design.md calls
// out — hex, rgb()/rgba(), hsl()/hsla(), oklch(), and Tailwind arbitrary colour
// utilities (e.g. `bg-[#abc]`, `text-[rgb(...)]`) — anywhere outside tokens.css.
// `pnpm test:all` runs it over `src/`; a hit fails the suite.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/** One offending line found by the scan. */
export interface RawColorHit {
  file: string;
  line: number;
  text: string;
}

// The literal colour forms that must not appear in component code. `tokens.css`
// is the one place real values live, so it is excluded by the caller, not here.
const PATTERNS: RegExp[] = [
  /#[0-9a-fA-F]{3,8}\b/, // hex: #abc, #aabbcc, #aabbccdd
  /\brgba?\(/, // rgb( / rgba(
  /\bhsla?\(/, // hsl( / hsla(
  /\boklch\(/, // oklch(
  /\b(?:bg|text|border|fill|stroke|ring|shadow|from|via|to|decoration|outline|caret|accent)-\[[^\]]*(?:#|rgb|hsl|oklch)/,
  // Tailwind arbitrary colour utility, e.g. bg-[#fff] or text-[rgb(0,0,0)].
];

/** The files the scan considers (TS/TSX/CSS); test and generated files skipped. */
function isScannable(path: string): boolean {
  if (/\.(test|spec)\.[tj]sx?$/.test(path)) return false;
  return /\.(tsx?|css)$/.test(path);
}

/** Recursively collect scannable files under `dir`. */
function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === "node_modules") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      out.push(...walk(path));
    } else if (isScannable(path)) {
      out.push(path);
    }
  }
  return out;
}

/**
 * Scan `root` for raw colour values, skipping any file whose path matches an
 * entry in `exclude` (relative to `root`). Returns every offending line.
 */
export function scanForRawColors(root: string, exclude: string[] = []): RawColorHit[] {
  const skip = new Set(exclude.map((e) => e.replace(/\\/g, "/")));
  const hits: RawColorHit[] = [];
  for (const file of walk(root)) {
    const rel = relative(root, file).replace(/\\/g, "/");
    if (skip.has(rel)) continue;
    const lines = readFileSync(file, "utf8").split("\n");
    lines.forEach((text: string, i: number) => {
      if (PATTERNS.some((re) => re.test(text))) {
        hits.push({ file: rel, line: i + 1, text: text.trim() });
      }
    });
  }
  return hits;
}
