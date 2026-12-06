#!/usr/bin/env bash
# Regression suite. Skips the Rust tests when the working tree has uncommitted
# changes and none of them touch src-tauri/ (a frontend-only task in progress).
# A clean tree (finalize, a full re-check) always runs everything, and so does
# TEST_ALL_FULL=1.
set -euo pipefail
cd "$(dirname "$0")/.."

changes="$(git status --porcelain)"
if [[ -z "${TEST_ALL_FULL:-}" && -n "$changes" && -z "$(git status --porcelain -- src-tauri)" ]]; then
  echo "test:all: no changes under src-tauri/ — skipping Rust tests (TEST_ALL_FULL=1 to force)"
else
  pnpm test:rust
fi
pnpm test:unit
pnpm test:e2e
