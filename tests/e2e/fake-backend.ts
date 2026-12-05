// Fake backend for the e2e suite.
//
// Playwright drives the Vite build in Chromium with Tauri IPC mocked
// (docs/design.md, ADR-005). This module is the single place that answers the
// `invoke(cmd, args)` calls the real Rust backend will answer. Later tasks extend
// `handleCommand` as they add commands; the contract test (tests/contract) checks
// its responses against the IPC types generated from Rust.
//
// Task 004 adds the project registry (list/open/remove) and intercepts the
// dialog plugin's folder picker so the "Open project" flow is drivable end to end.

import { mockIPC, clearMocks } from "@tauri-apps/api/mocks";
import { emit } from "@tauri-apps/api/event";
import { FIXTURE_WORKSPACE_DATA } from "../../src/ipc/fixtures";
import type { LoopSignal } from "../../src/ipc/types/LoopSignal";
import type { ProjectEntry } from "../../src/ipc/types/ProjectEntry";
import type { Theme } from "../../src/ipc/types/Theme";
import type { ToolSettings } from "../../src/ipc/types/ToolSettings";
import type { Workspace } from "../../src/ipc/types/Workspace";
import {
  EMPTY_FOLDER_PATH,
  FIXTURE_WORKSPACES,
  fixturePath,
  type FixtureWorkspace,
} from "./fixture-paths";

export {
  EMPTY_FOLDER_PATH,
  FIXTURE_WORKSPACES,
  fixturePath,
  NON_EMPTY_FOLDER_PATH,
  NON_WORKSPACE_PATH,
} from "./fixture-paths";
export type { FixtureWorkspace } from "./fixture-paths";

/**
 * Screaming-snake label for a loop signal — mirrors `signal_label` in the Rust
 * registry so the status line matches byte-for-byte.
 */
function signalLabel(signal: LoopSignal): string {
  return signal === "OTHER" ? "UNKNOWN" : signal;
}

/**
 * Build a `ProjectEntry` for a known fixture path, mirroring the Rust registry's
 * `entry_for`/`status_for`: the status comes from the same workspace a
 * `read_workspace(path)` would return, so a per-path override (set by an e2e
 * simulating an on-disk change, R11/ADR-006) changes the list's status line too —
 * exactly as the real backend recomputes it from the files.
 */
function entryFor(path: string, name: string): ProjectEntry {
  const override = workspaceOverrides.get(path);
  // A freshly-initialized project (via "New project") is an empty workspace:
  // 0/0, no signal — mirrors what the real reader returns for a just-scaffolded
  // folder with no tasks yet. An override (if any) still wins.
  if (!override && path === EMPTY_FOLDER_PATH) {
    return { path, name, done: 0, total: 0, loop_signal: null, status_line: "0/0 done" };
  }
  const fixture = pathToFixture(path);
  const ws = override ?? (fixture ? FIXTURE_WORKSPACE_DATA[fixture] : undefined);
  // A folder that no longer reads as a workspace (e.g. deleted after being added)
  // still lists, with the same explanatory status the Rust `status_for` gives.
  if (!ws) {
    return { path, name, done: 0, total: 0, loop_signal: null, status_line: "could not read folder" };
  }
  if (!ws.is_workspace) {
    return {
      path,
      name,
      done: 0,
      total: 0,
      loop_signal: null,
      status_line: "folder is no longer a workspace",
    };
  }
  const { done, total, last_signal } = ws.summary;
  const status_line =
    last_signal != null ? `${done}/${total} done · ${signalLabel(last_signal)}` : `${done}/${total} done`;
  return { path, name, done, total, loop_signal: last_signal, status_line };
}

/** Reverse of `fixturePath`: the fixture a synthetic path points at, or null. */
function pathToFixture(path: string): FixtureWorkspace | null {
  const match = FIXTURE_WORKSPACES.find((name) => fixturePath(name) === path);
  return match ?? null;
}

/** Whether a folder path is a recognised Specloop workspace fixture. */
function isWorkspace(path: string): boolean {
  const fixture = pathToFixture(path);
  return fixture != null && FIXTURE_WORKSPACE_DATA[fixture].is_workspace;
}

// --- Mutable fake state -----------------------------------------------------
// The registry is in memory and survives across `invoke` calls within a page
// session, so a reload re-lists what was opened (the real store persists in
// SQLite; here the module-level map stands in for it). `resetFakeBackend`
// clears it between tests, and `setNextFolderPick` chooses what the dialog
// returns for the next "Open project" click.

type Row = { path: string; name: string; order: number };

// The registry is persisted in `localStorage` when available (browser/e2e) so it
// survives a page reload — the UI-layer stand-in for the real SQLite store
// surviving a restart. In Node (unit/contract tests) it falls back to a plain
// in-memory array.
const STORE_KEY = "specloop-fake-registry";

function hasLocalStorage(): boolean {
  try {
    return typeof globalThis.localStorage !== "undefined" && globalThis.localStorage !== null;
  } catch {
    return false;
  }
}

function loadRegistry(): Row[] {
  if (!hasLocalStorage()) return memRegistry;
  const raw = globalThis.localStorage.getItem(STORE_KEY);
  return raw ? (JSON.parse(raw) as Row[]) : [];
}

function saveRegistry(rows: Row[]): void {
  memRegistry = rows;
  if (hasLocalStorage()) {
    globalThis.localStorage.setItem(STORE_KEY, JSON.stringify(rows));
  }
}

let memRegistry: Row[] = [];
let addSeq = 0;
let nextFolderPick: string | null = null;

// R12/ADR-009: the theme preference, stand-in for the real SQLite `settings`
// `theme` row. Persisted in localStorage when available so it survives a page
// reload (the UI-layer analogue of the choice surviving an app restart); an
// unset preference resolves to "system", exactly like `theme::Theme::parse`.
const THEME_KEY = "specloop-fake-theme";
let memTheme: Theme = "system";

function loadTheme(): Theme {
  if (!hasLocalStorage()) return memTheme;
  const raw = globalThis.localStorage.getItem(THEME_KEY);
  return raw === "light" || raw === "dark" ? raw : "system";
}

function saveTheme(theme: Theme): void {
  memTheme = theme;
  if (hasLocalStorage()) globalThis.localStorage.setItem(THEME_KEY, theme);
}

// R11: per-path workspace overrides. When set, `read_workspace` returns the
// override instead of the fixture snapshot — this is how an e2e simulates the
// files changing on disk: push an override, then fire `workspace-changed` so the
// open view refetches and sees the new data. Empty = serve the fixture snapshot.
const workspaceOverrides = new Map<string, Workspace>();

// ADR-007 (tool resolver). The login shell's view of the tool paths + node
// version, stand-in for `tools::query_login_shell`; a spec seeds it with
// `setFakeShellQuery` to drive the resolved/missing/too-old cases. The overrides
// are the persisted `settings` rows. `resolveToolSettings` mirrors the Rust
// `tools::resolve` (override wins; else the shell result; node must be >= 20).
const MIN_NODE_MAJOR = 20;
type FakeShellQuery = { node: string | null; claude: string | null; nodeVersion: string | null };
const defaultShellQuery = (): FakeShellQuery => ({
  node: "/usr/local/bin/node",
  claude: "/usr/local/bin/claude",
  nodeVersion: "v20.18.1",
});
let shellQuery: FakeShellQuery = defaultShellQuery();
let toolOverrides = { node: "", claude: "" };

function parseNodeMajor(version: string | null): number | null {
  if (!version) return null;
  const major = version.trim().replace(/^v/, "").split(".")[0];
  const n = Number(major);
  return Number.isInteger(n) ? n : null;
}

/** Mirror of `tools::resolve` + `ToolSettings::from_resolution`. */
function resolveToolSettings(): ToolSettings {
  const overrides = { node: toolOverrides.node.trim(), claude: toolOverrides.claude.trim() };

  function resolveOne(override: string, shell: string | null, setting: string): string {
    if (override) return override;
    const v = shell?.trim();
    if (v) return v;
    throw { kind: "missing_tool" as const, tool: setting, setting };
  }

  try {
    const node = resolveOne(overrides.node, shellQuery.node, "node");
    const claude = resolveOne(overrides.claude, shellQuery.claude, "claude");
    if (!overrides.node) {
      const major = parseNodeMajor(shellQuery.nodeVersion);
      if (major === null) {
        return {
          overrides,
          paths: null,
          error: { kind: "shell_failed", message: "could not read node's version" },
        };
      }
      if (major < MIN_NODE_MAJOR) {
        return {
          overrides,
          paths: null,
          error: {
            kind: "node_too_old",
            found: (shellQuery.nodeVersion ?? "").trim(),
            minimum: MIN_NODE_MAJOR,
            setting: "node",
          },
        };
      }
    }
    return { overrides, paths: { node, claude }, error: null };
  } catch (e) {
    return { overrides, paths: null, error: e as ToolSettings["error"] };
  }
}

/**
 * Pure-ish command router. Registry commands read/write the module-level state
 * above; the fixture commands (`ping`, `list_fixture_workspaces`,
 * `read_workspace`) are pure. Returns the value `invoke(cmd, args)` resolves to,
 * or throws for an unknown command / rejected case (surfaces as a rejected
 * promise, exactly as the real backend's `Err(String)` does).
 */
export function handleCommand(cmd: string, args?: Record<string, unknown>): unknown {
  switch (cmd) {
    case "ping":
      return "pong";
    case "list_fixture_workspaces":
      return [...FIXTURE_WORKSPACES];
    case "read_workspace": {
      // Mirrors the real Rust command (`read_workspace(path)` → `Workspace`):
      // resolve the folder path to its fixture snapshot, the same way the
      // registry commands map a path to a fixture. An override (set by an e2e
      // simulating an on-disk change, R11) wins over the snapshot.
      const path = String(args?.path ?? "");
      const override = workspaceOverrides.get(path);
      if (override) return override;
      const fixture = pathToFixture(path);
      if (fixture) {
        return FIXTURE_WORKSPACE_DATA[fixture];
      }
      throw new Error(`fake-backend: no workspace fixture for path "${path}"`);
    }

    // Registry (task 004).
    case "list_projects":
      return loadRegistry()
        .slice()
        .sort((a, b) => a.order - b.order)
        .map((r) => entryFor(r.path, r.name));
    case "open_project": {
      const path = String(args?.path ?? "");
      const name = String(args?.name ?? "");
      if (!isWorkspace(path)) {
        throw new Error(
          `"${path}" is not a Specloop workspace: it has no docs/ or tasks/ folder`,
        );
      }
      const rows = loadRegistry();
      const existing = rows.find((r) => r.path === path);
      if (existing) {
        existing.name = name;
      } else {
        const order = rows.reduce((max, r) => Math.max(max, r.order + 1), addSeq++);
        rows.push({ path, name, order });
      }
      saveRegistry(rows);
      return entryFor(path, name);
    }
    case "remove_project": {
      const path = String(args?.path ?? "");
      const rows = loadRegistry();
      const kept = rows.filter((r) => r.path !== path);
      saveRegistry(kept);
      return kept.length < rows.length;
    }
    case "new_project": {
      // "New project" refuses a non-empty folder; the empty folder is scaffolded
      // into a fresh workspace and added. (Mirrors init::new_project in Rust.)
      const path = String(args?.path ?? "");
      const name = String(args?.name ?? "");
      if (path !== EMPTY_FOLDER_PATH) {
        throw new Error(
          `"${path}" is not empty: pick an empty folder for a new project`,
        );
      }
      const rows = loadRegistry();
      if (!rows.some((r) => r.path === path)) {
        const order = rows.reduce((max, r) => Math.max(max, r.order + 1), addSeq++);
        rows.push({ path, name, order });
      }
      saveRegistry(rows);
      return entryFor(path, name);
    }

    // Tool resolver / settings (task 011, ADR-007).
    case "get_tool_settings":
      return resolveToolSettings();
    case "set_tool_settings": {
      toolOverrides = {
        node: String(args?.node ?? "").trim(),
        claude: String(args?.claude ?? "").trim(),
      };
      return resolveToolSettings();
    }

    // Theme preference (task 012, ADR-009). Persisted (localStorage) so a page
    // reload re-reads the saved choice, as the real SQLite store does on restart.
    case "get_theme":
      return loadTheme();
    case "set_theme": {
      const theme = args?.theme;
      const value: Theme = theme === "light" || theme === "dark" ? theme : "system";
      saveTheme(value);
      return value;
    }

    // Dialog plugin: the folder picker. The e2e seeds the pick via
    // `setNextFolderPick`; `null` means the user cancelled.
    case "plugin:dialog|open":
      return nextFolderPick;

    default:
      throw new Error(`fake-backend: no handler for command "${cmd}"`);
  }
}

/** Seed the folder the next "Open project" dialog returns (`null` = cancel). */
export function setNextFolderPick(path: string | null): void {
  nextFolderPick = path;
}

/**
 * R11: override what `read_workspace(path)` returns, standing in for the files
 * changing on disk. Pass the next `emitWorkspaceChanged(path)` to make an open
 * view refetch and see it.
 */
export function setWorkspaceOverride(path: string, workspace: Workspace): void {
  workspaceOverrides.set(path, workspace);
}

/**
 * The fixture snapshot a synthetic path currently resolves to (ignoring any
 * override). A spec reads it to build a mutated workspace for `setWorkspaceOverride`
 * without importing the JSON snapshots (which the Playwright Node loader can't).
 */
export function getFixtureWorkspace(path: string): Workspace | null {
  const fixture = pathToFixture(path);
  return fixture ? FIXTURE_WORKSPACE_DATA[fixture] : null;
}

/**
 * R11: fire a `workspace-changed` event for `path`, exactly as the real backend's
 * FS watcher does. Requires `installFakeBackend()` (events are mocked there).
 */
export function emitWorkspaceChanged(path: string): Promise<void> {
  return emit("workspace-changed", path);
}

/**
 * ADR-007: seed what the (fake) login shell reports for the tool paths, driving
 * the resolved / missing-tool / too-old cases. `null` for a path means the shell
 * did not find that tool. Saved overrides still win when resolving.
 */
export function setFakeShellQuery(query: Partial<FakeShellQuery>): void {
  shellQuery = { ...defaultShellQuery(), ...query };
}

/** Clear the registry (memory + localStorage), dialog pick and overrides. */
export function resetFakeBackend(): void {
  addSeq = 0;
  nextFolderPick = null;
  workspaceOverrides.clear();
  shellQuery = defaultShellQuery();
  toolOverrides = { node: "", claude: "" };
  saveRegistry([]);
  saveTheme("system");
}

/**
 * Install the fake backend on `window` so Tauri's `invoke` resolves through it.
 * `shouldMockEvents` makes `listen`/`emit` work in the browser so the FS-watcher
 * `workspace-changed` flow (R11) is drivable end to end.
 */
export function installFakeBackend(): void {
  mockIPC((cmd, args) => handleCommand(cmd, args as Record<string, unknown>), {
    shouldMockEvents: true,
  });
}

/** Tear the fake backend down. */
export function uninstallFakeBackend(): void {
  clearMocks();
}
