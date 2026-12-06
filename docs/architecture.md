# Architecture

This document describes how Specloop UI is built. For what the app does, see the [README](../README.md).

## Overview

Specloop UI is a [Tauri 2](https://tauri.app) desktop app made of three processes:

```mermaid
flowchart LR
  subgraph App["Specloop UI"]
    FE["Frontend<br/>React · TypeScript"]
    RS["Rust backend<br/>Tauri 2"]
    SC["Agent sidecar<br/>Node · Claude Agent SDK"]
  end
  CC["claude CLI<br/>+ Specloop plugin"]
  WS[("Workspace<br/>docs/ · tasks/ · repos/")]
  DB[("SQLite<br/>app data")]

  FE <-- "commands / events" --> RS
  RS <-- "JSON lines over stdio" --> SC
  SC <-- "Agent SDK" --> CC
  CC -- "reads / writes" --> WS
  RS -- "reads + watches" --> WS
  RS --- DB
```

| Component | Location | Responsibility |
|---|---|---|
| **Frontend** | `src/` | All views. Talks only to the Rust backend, through typed Tauri commands and events. React, TypeScript, Vite, Tailwind CSS v4 on the design tokens, Radix UI primitives, cmdk. |
| **Rust backend** | `src-tauri/` | Project registry, workspace parsing, a file watcher on every registered project, SQLite storage, `node`/`claude` resolution, and supervision of the agent sidecar. |
| **Agent sidecar** | `sidecar/` | Runs every Claude session: Plan chat, unblock and build-loop iterations. It runs on the installed `claude` with user and project settings, so the existing login and the Specloop plugin are used as-is. |

## Design principles

- **Workspace files are the source of truth.** The app reads `docs/` and `tasks/` but never writes them; the agent does, following the plugin's rules. The app's own data (chat history and SDK session ids, comments, the activity feed) lives in SQLite at `~/Library/Application Support/sh.nodea.specloop-ui/app.db`.
- **Spec edits need explicit approval.** In Plan sessions a programmatic `PreToolUse` hook intercepts `Edit`/`Write` on `docs/spec.md` and Bash commands that would write it. The hook runs before permission rules, so a workspace allowlist such as `Edit(docs/**)` cannot bypass the review, and it fails closed (`onFailure: "block"`). Agent questions (`AskUserQuestion`) are answered through `canUseTool`.
- **The loop is compatible with the CLI.** The app's loop runner follows the plugin's `specloop-loop` rules: one fresh session per iteration running `/specloop:run-next`, reading `files/.loop-signal`, honouring `files/STOP`, the iteration and time limits, retries on transient API errors, waiting out usage limits, and `caffeinate` while running. It shares the `files/loop.pid` lock with the CLI runner, so two loops never run on one project.
- **The activity feed is condensed in the sidecar.** Raw SDK messages are mapped to short entries (edits, commands and their outcome, validator verdicts, commits, task status) with a capped detail. Each iteration's raw messages are also kept in `files/logs/<ts>-iter<N>.jsonl` for debugging.
- **Failures are visible.** If the sidecar crashes mid-run, the run ends with an error naming the last iteration log, the orphaned `claude` process is stopped and the lock released.
- **One source of truth for types.** IPC payloads and the sidecar protocol are defined in Rust and exported to TypeScript with [`ts-rs`](https://github.com/Aleph-Alpha/ts-rs). A staleness check fails the test suite when they drift.

## Requirements

| | |
|---|---|
| OS | macOS |
| Node.js | 20 or newer, with pnpm via `corepack enable` |
| Rust | stable toolchain |
| Claude Code | 2.1.337 or newer (needed for `onFailure` on hooks), logged in |
| Specloop | the [Specloop plugin](https://github.com/jondeandres/specloop) installed in Claude Code |

`node` and `claude` are found through the user's login shell at startup, so nvm and similar setups work when the app is launched from Finder. Both paths can be overridden in **Settings**.

## Project layout

```
src/            React frontend (views, palette, run control, IPC client)
src-tauri/      Rust backend (registry, workspace reader, watcher, store, supervisor)
sidecar/        Node agent sidecar (sessions, loop runner, feed condenser, policies)
tests/          Playwright e2e, contract tests and fixture workspaces
docs/ui/        Design tokens and the visual prototype
```

## Building

```bash
corepack enable
pnpm install
pnpm tauri dev               # run in development
pnpm tauri build --debug     # debug app bundle
pnpm release:build           # release bundle, as published (Apple Silicon, sidecar bundled)
```

In development the app starts the sidecar from `sidecar/dist/index.js`. Release builds
use `src-tauri/tauri.release.conf.json`, which bundles the sidecar into one file
(`pnpm --filter sidecar bundle` → `sidecar/bundle/index.mjs`, esbuild) and ships it as an
app resource. At runtime the app prefers that resource; `SPECLOOP_SIDECAR_ENTRY` overrides
both (the smoke test uses it to exercise the bundle).

## Releasing

Releases are cut by hand with the **Release** workflow (`.github/workflows/release.yml`):
Actions → Release → *Run workflow* on `main`, or `gh workflow run release.yml`. Tick
*dry run* to build and preview the notes without publishing.

The workflow:

1. Picks the next version, `YYYY.MM.X` (calendar versioning; `X` counts the releases of
   that month, starting at 1). The git tag and release use that form; the app's semver
   version drops the month's leading zero (`2027.01.2` → `2027.1.2`).
2. Collects the commits since the previous release tag and groups them into Features
   (`[Txxx]` task commits, `feat:`), Fixes, Documentation and Other changes.
3. Prepends that section to `CHANGELOG.md` and sets the version in `package.json` and
   `src-tauri/tauri.conf.json`.
4. Builds the app for Apple Silicon (`pnpm release:build`) on a macOS runner.
5. Commits `release: <version>` to `main`, tags it, and publishes a GitHub release with the
   `.dmg`, a zipped `.app` and `SHA256SUMS.txt`. If `main` moved during the build, the push
   fails and nothing is published.

The logic lives in `scripts/release/` (unit-tested in `pnpm test:all`); run
`node scripts/release/prepare.mjs` locally to preview, then discard the changes.

Builds are ad-hoc signed and **not notarized**: on first launch macOS asks the user to
confirm (right-click → Open, or `xattr -dr com.apple.quarantine "/Applications/Specloop UI.app"`).
The release notes say so. Developer ID signing and notarization can be added later through
Tauri's `APPLE_*` environment variables as repository secrets.

## Testing

| Command | What it runs |
|---|---|
| `pnpm test:all` | Rust tests, Vitest for the frontend and sidecar, and Playwright end-to-end tests |
| `pnpm test:smoke` | The real sidecar against the real `claude`: a chat, a question, a rejected and an accepted spec edit. Needs network and a login; not part of `test:all`. |
| `pnpm gen:types` | Regenerates the TypeScript types from Rust |

How the layers fit together:

- **Rust:**
  - the workspace reader against fixture workspaces;
  - store migrations and the registry;
  - the file watcher;
  - supervisor integration tests that drive a fake sidecar through scripted scenarios.
- **Sidecar:** the permission policies, the loop runner and the feed condenser. The Agent SDK's `query()` is replaced by recorded SDK message streams.
- **End-to-end:** Playwright cannot drive the Tauri webview on macOS. Instead, the suite runs the production frontend build in Chromium against a fake backend (`@tauri-apps/api/mocks`) that serves the fixture workspaces. A contract test keeps the fake in step with the Rust types.
- **Quality gates in `test:all`:**
  - axe accessibility checks on the main screens in light and dark themes;
  - a scan that rejects colour values outside the design tokens.

Run `npx playwright install chromium` once before the first end-to-end run.

**Known gap:** no automated test runs the real webview, the Rust backend and the sidecar together. The contract tests, the Rust–sidecar integration tests and the real-`claude` smoke test cover the seams between them.
