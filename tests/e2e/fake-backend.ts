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
import type { ChatMessage } from "../../src/ipc/types/ChatMessage";
import type { Comment } from "../../src/ipc/types/Comment";
import type { FeedEntry } from "../../src/ipc/types/FeedEntry";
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

// R2 (plan chat). Per-project message log + stored SDK session id, standing in
// for the real SQLite `chat_messages`/`chat_sessions` (persisted in localStorage
// so a page reload re-reads the history, the UI-layer analogue of surviving a
// restart). `nextChatReply` scripts the agent's streamed reply for the next
// `send_plan_chat`: its deltas + done are emitted as `plan-chat-*` events, and
// its `session_id` becomes the stored resume id — so a spec can drive streaming,
// resume and cancel. `lastResume` records the resume id the last send used, so a
// spec can assert the stored session id was passed back.
const CHAT_KEY = "specloop-fake-chat";
type ChatStore = { messages: Record<string, ChatMessage[]>; sessions: Record<string, string> };
let memChat: ChatStore = { messages: {}, sessions: {} };

function loadChat(): ChatStore {
  if (!hasLocalStorage()) return memChat;
  const raw = globalThis.localStorage.getItem(CHAT_KEY);
  return raw ? (JSON.parse(raw) as ChatStore) : { messages: {}, sessions: {} };
}

function saveChat(store: ChatStore): void {
  memChat = store;
  if (hasLocalStorage()) globalThis.localStorage.setItem(CHAT_KEY, JSON.stringify(store));
}

// A scripted agent question (R9): when `nextQuestion` is set, the next turn
// emits a `plan-chat-question` event and pauses until `answer_plan_chat` is
// called, then streams the deltas/done — mirroring the real sidecar's held
// `AskUserQuestion` call. `QuestionItem` matches the protocol shape (snake_case
// `multi_select`). The answer the spec sends is recorded in `lastAnswer`.
type FakeQuestionOption = { label: string; description: string };
type FakeQuestion = { question: string; header: string; options: FakeQuestionOption[]; multi_select: boolean };
// A scripted spec proposal (R4): when set, the next turn emits a
// `plan-chat-proposal` event and pauses until `decide_plan_proposal`, mirroring
// the real sidecar holding the `Edit`/`Write` call.
type FakeProposal = { path: string; before: string; after: string };
type ChatReply = { deltas: string[]; session_id: string; question?: FakeQuestion[]; proposal?: FakeProposal };
let nextChatReply: ChatReply = { deltas: ["Hello", " there"], session_id: "sdk-sess-1" };
let lastResume: string | null = null;
// The id the fake uses for a scripted question turn, and a resolver the turn
// awaits until the spec answers via `answer_plan_chat`.
const QUESTION_ID = "fake-q-1";
let pendingAnswer: ((answers: Record<string, string>) => void) | null = null;
let lastAnswer: { id: string; answers: Record<string, string> } | null = null;
// The id for a scripted proposal turn, a resolver the turn awaits until the spec
// decides via `decide_plan_proposal`, and the last decision (for assertions).
const PROPOSAL_ID = "fake-p-1";
let pendingDecision: (() => void) | null = null;
let lastDecision: { id: string; accept: boolean; message: string } | null = null;
// When true, `cancel_plan_chat` was called before the current turn streamed its
// `done`; the fake then suppresses that turn's `done` (the real backend's abort
// ends the turn with no `chat_done`).
let cancelled = false;

// R7 (run control). A scripted run: `start_run` emits `run-*` events in order
// (mirroring the sidecar loop). `runSteps` is the scripted sequence; a step with
// `waitForStop` pauses the run until `stop_run` is called, then emits an
// `ended` with its reason — so a spec can drive Start → Stop → ended and the
// waiting-state → Stop path. `externalLock` is the PID `external_loop_holder`
// reports (null = none), driving the CLI-lock disabled-Start case.
type RunStep =
  | { kind: "started" }
  | { kind: "iteration"; iteration: number }
  | { kind: "iteration-end"; iteration: number; signal: string; reason: string }
  | { kind: "waiting"; reason: "retry" | "usage_limit"; until: number }
  // R8: a condensed feed entry (persisted + emitted as `run-feed`), mirroring a
  // `feed` message from the sidecar's condenser.
  | { kind: "feed"; entry: Omit<FeedEntry, "id" | "run_seq" | "at"> }
  // R9 (S7c): a mid-run `AskUserQuestion`. Emits `run-question` and pauses the
  // run until `answer_run`, then continues with the remaining steps — the
  // analogue of the sidecar holding the tool call until the host answers.
  | { kind: "run-question"; id: string; questions: FakeQuestion[] }
  | { kind: "wait-for-stop"; stoppedReason: string }
  | { kind: "ended"; reason: string };
let nextRunSteps: RunStep[] = [];
// R9 (S7d): the scripted unblock run started by `start_unblock` (separate from
// `nextRunSteps` so a spec can script both a build run and an unblock session).
let nextUnblockSteps: RunStep[] = [];
let externalLock: number | null = null;
// A resolver the run awaits at a `wait-for-stop` step until `stop_run` is called.
let pendingStop: (() => void) | null = null;
// A resolver the run awaits at a `run-question` step until `answer_run` arrives;
// `lastRunAnswer` records the delivered answers for assertions (R9).
let pendingRunAnswer: (() => void) | null = null;
let lastRunAnswer: { id: string; answers: Record<string, string> } | null = null;

// R3 (spec comments). Per-project comment list, standing in for the real SQLite
// `comments` table (persisted in localStorage so a page reload re-reads them —
// the UI-layer analogue of surviving an app restart). `commentSeq` assigns ids
// like the autoincrement rowid.
const COMMENTS_KEY = "specloop-fake-comments";
type CommentStore = { comments: Record<string, Comment[]>; seq: number };
let memComments: CommentStore = { comments: {}, seq: 0 };

function loadComments(): CommentStore {
  if (!hasLocalStorage()) return memComments;
  const raw = globalThis.localStorage.getItem(COMMENTS_KEY);
  return raw ? (JSON.parse(raw) as CommentStore) : { comments: {}, seq: 0 };
}

function saveComments(store: CommentStore): void {
  memComments = store;
  if (hasLocalStorage()) globalThis.localStorage.setItem(COMMENTS_KEY, JSON.stringify(store));
}

// R8 (activity feed). Per-project feed entries, standing in for the real SQLite
// `feed_entries` table (persisted in localStorage so a reload re-reads them —
// the UI-layer analogue of surviving an app restart). `feedSeq` assigns row ids.
const FEED_KEY = "specloop-fake-feed";
type FeedStore = { entries: Record<string, FeedEntry[]>; seq: number };
let memFeed: FeedStore = { entries: {}, seq: 0 };

function loadFeed(): FeedStore {
  if (!hasLocalStorage()) return memFeed;
  const raw = globalThis.localStorage.getItem(FEED_KEY);
  return raw ? (JSON.parse(raw) as FeedStore) : { entries: {}, seq: 0 };
}

function saveFeed(store: FeedStore): void {
  memFeed = store;
  if (hasLocalStorage()) globalThis.localStorage.setItem(FEED_KEY, JSON.stringify(store));
}

/** Append a feed entry for a project (assigns id + at), persist it, and return it. */
function appendFeed(project: string, runSeq: number, partial: Omit<FeedEntry, "id" | "run_seq" | "at">): FeedEntry {
  const store = loadFeed();
  const entry: FeedEntry = {
    ...partial,
    id: ++store.seq,
    run_seq: runSeq,
    at: `2026-12-05T14:0${Math.min(store.seq, 9)}`,
  };
  store.entries[project] = [...(store.entries[project] ?? []), entry];
  saveFeed(store);
  return entry;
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
// `claudeVersion` stands in for `claude --version` (ADR-013 amendment); it must
// be >= MIN_CLAUDE_VERSION, mirroring `tools::check_claude_version`.
const MIN_CLAUDE_VERSION = "2.1.337";
type FakeShellQuery = {
  node: string | null;
  claude: string | null;
  nodeVersion: string | null;
  claudeVersion: string | null;
};
const defaultShellQuery = (): FakeShellQuery => ({
  node: "/usr/local/bin/node",
  claude: "/usr/local/bin/claude",
  nodeVersion: "v20.18.1",
  claudeVersion: "2.1.337 (Claude Code)",
});

function parseSemver(version: string | null): [number, number, number] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version?.trim() ?? "");
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function claudeTooOld(version: string | null): ToolSettings["error"] {
  const found = parseSemver(version);
  const min = parseSemver(MIN_CLAUDE_VERSION)!;
  const cmp = found ? found[0] - min[0] || found[1] - min[1] || found[2] - min[2] : -1;
  if (cmp >= 0) return null;
  return {
    kind: "claude_too_old",
    found: found ? found.join(".") : "unknown",
    minimum: MIN_CLAUDE_VERSION,
    setting: "claude",
  };
}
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
    const tooOld = claudeTooOld(shellQuery.claudeVersion);
    if (tooOld) return { overrides, paths: null, error: tooOld };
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
        // Reject with a plain string like Tauri does for a `Display` error (the
        // real `open_project` returns RegistryError::NotAWorkspace), so the UI
        // formats it the same way for both backends — no "Error:" prefix.
        throw `"${path}" is not a Specloop workspace: it has no docs/ or tasks/ folder`;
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

    // Plan chat (task 016, R2). `read_plan_chat` returns the stored log;
    // `send_plan_chat` persists the user turn and streams the scripted reply
    // back as `plan-chat-*` events; `cancel_plan_chat` ends the turn early.
    case "read_plan_chat": {
      const project = String(args?.project ?? "");
      return loadChat().messages[project] ?? [];
    }

    // Activity feed (task 029, R8). `list_feed` returns the stored entries; a
    // run streams new ones as `run-feed` events (see `streamRun`).
    case "list_feed": {
      const project = String(args?.project ?? "");
      return loadFeed().entries[project] ?? [];
    }
    case "send_plan_chat": {
      // Like Rust, a turn needs resolved tools; a too-old claude fails it with
      // the Display text (the Plan chat shows it instead of the SDK error).
      const tools = resolveToolSettings();
      if (tools.error?.kind === "claude_too_old") {
        const e = tools.error;
        throw `Update Claude Code to ≥ ${e.minimum} (found ${e.found}): older versions cannot hold spec edits for review`;
      }
      const project = String(args?.project ?? "");
      const text = String(args?.text ?? "");
      const store = loadChat();
      lastResume = store.sessions[project] ?? null;
      cancelled = false;
      const userMessage: ChatMessage = { role: "user", text, at: "t" };
      store.messages[project] = [...(store.messages[project] ?? []), userMessage];
      saveChat(store);
      // Streaming the reply is only meaningful where Tauri events fire (the
      // browser/e2e). In the Node contract tests there is no `window`, so skip
      // it — persistence above is enough and a stray async stream would race
      // across tests.
      if (typeof window !== "undefined") void streamReply(project);
      return userMessage;
    }
    case "cancel_plan_chat": {
      cancelled = true;
      // Release a turn waiting on an unanswered question or an undecided
      // proposal so it ends quietly (the `cancelled` flag makes `streamReply`
      // return without streaming).
      const waitingAnswer = pendingAnswer;
      pendingAnswer = null;
      waitingAnswer?.({});
      const waitingDecision = pendingDecision;
      pendingDecision = null;
      waitingDecision?.();
      return null;
    }
    case "answer_plan_chat": {
      const id = String(args?.id ?? "");
      const answers = (args?.answers ?? {}) as Record<string, string>;
      lastAnswer = { id, answers };
      const resolve = pendingAnswer;
      pendingAnswer = null;
      resolve?.(answers);
      return null;
    }
    case "decide_plan_proposal": {
      // R4: accept/reject the held spec proposal; the turn then resumes.
      lastDecision = {
        id: String(args?.id ?? ""),
        accept: Boolean(args?.accept),
        message: String(args?.message ?? ""),
      };
      const resolve = pendingDecision;
      pendingDecision = null;
      resolve?.();
      return null;
    }

    // Run control (task 027, R7). `external_loop_holder` reports a live CLI lock;
    // `start_run` streams the scripted `run-*` events; `stop_run` releases a run
    // paused at a `wait-for-stop` step (and is a no-op otherwise).
    case "external_loop_holder":
      return externalLock;
    case "start_run": {
      const project = String(args?.project ?? "");
      if (typeof window !== "undefined") void streamRun(project, nextRunSteps);
      return null;
    }
    case "stop_run": {
      const resolve = pendingStop;
      pendingStop = null;
      resolve?.();
      return null;
    }

    // R9 (S7c). `answer_run` delivers the user's answer to a mid-run question,
    // resolving the `run-question` step so the run continues; `start_unblock`
    // runs the scripted unblock session (a short run via the same `run-*` path).
    case "answer_run": {
      lastRunAnswer = {
        id: String(args?.id ?? ""),
        answers: (args?.answers ?? {}) as Record<string, string>,
      };
      const resolve = pendingRunAnswer;
      pendingRunAnswer = null;
      resolve?.();
      return null;
    }
    case "start_unblock": {
      const project = String(args?.project ?? "");
      if (typeof window !== "undefined") void streamRun(project, nextUnblockSteps);
      return null;
    }

    // Spec comments (task 019, R3). Mirrors `comments.rs`: list/add/update/delete
    // keyed by project path, persisted (localStorage) so a reload re-reads them.
    case "list_comments": {
      const project = String(args?.project ?? "");
      return loadComments().comments[project] ?? [];
    }
    case "add_comment": {
      const project = String(args?.project ?? "");
      const store = loadComments();
      const comment: Comment = {
        id: ++store.seq,
        quote: String(args?.quote ?? ""),
        heading_path: String(args?.headingPath ?? ""),
        offset: Number(args?.offset ?? 0),
        body: String(args?.body ?? ""),
        at: "t",
      };
      store.comments[project] = [...(store.comments[project] ?? []), comment];
      saveComments(store);
      return comment;
    }
    case "update_comment": {
      const id = Number(args?.id ?? 0);
      const body = String(args?.body ?? "");
      const store = loadComments();
      let updated: Comment | null = null;
      for (const project of Object.keys(store.comments)) {
        store.comments[project] = store.comments[project].map((c) => {
          if (c.id === id) {
            updated = { ...c, body };
            return updated;
          }
          return c;
        });
      }
      saveComments(store);
      return updated;
    }
    case "delete_comment": {
      const id = Number(args?.id ?? 0);
      const store = loadComments();
      let removed = false;
      for (const project of Object.keys(store.comments)) {
        const kept = store.comments[project].filter((c) => c.id !== id);
        if (kept.length < store.comments[project].length) removed = true;
        store.comments[project] = kept;
      }
      saveComments(store);
      return removed;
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
 * Stream the scripted reply for a project's turn as `plan-chat-*` events, as the
 * real backend does from the sidecar stream: one `plan-chat-delta` per chunk,
 * then `plan-chat-done` (persisting the assistant message + the SDK session id).
 * If `cancel_plan_chat` was called first, the turn ends with no `done` — exactly
 * like the real backend's aborted turn.
 */
async function streamReply(project: string): Promise<void> {
  const reply = nextChatReply;
  // A scripted question pauses the turn until the spec answers (R9), just like
  // the real sidecar holding the `AskUserQuestion` call.
  if (reply.question) {
    await emitEvent("plan-chat-question", { project, id: QUESTION_ID, questions: reply.question });
    await new Promise<void>((resolve) => {
      pendingAnswer = () => resolve();
    });
    // A cancel while waiting clears `pendingAnswer` and sets `cancelled`.
    if (cancelled) return;
  }
  // A scripted proposal pauses the turn until the spec accepts/rejects (R4),
  // like the real sidecar holding the `Edit`/`Write` on docs/spec.md.
  if (reply.proposal) {
    await emitEvent("plan-chat-proposal", { project, id: PROPOSAL_ID, ...reply.proposal });
    await new Promise<void>((resolve) => {
      pendingDecision = () => resolve();
    });
    if (cancelled) return;
  }
  for (const text of reply.deltas) {
    if (cancelled) return;
    await emitEvent("plan-chat-delta", { project, text });
    // Yield so the UI renders each delta (observable streaming).
    await new Promise((r) => setTimeout(r, 10));
  }
  if (cancelled) return;
  const store = loadChat();
  store.messages[project] = [
    ...(store.messages[project] ?? []),
    { role: "assistant", text: reply.deltas.join(""), at: "t" },
  ];
  store.sessions[project] = reply.session_id;
  saveChat(store);
  await emitEvent("plan-chat-done", { project });
}

/**
 * Emit a Tauri event, tolerating the Node-only contract-test environment where
 * `window` (and so Tauri's `emit`) is absent: there we persist state but skip
 * the event. In the browser (e2e) events fire for real.
 */
async function emitEvent(name: string, payload: unknown): Promise<void> {
  try {
    await emit(name, payload);
  } catch {
    // No `window` (contract/node run): the persistence above is enough.
  }
}

/**
 * Stream a scripted run's `run-*` events for a project (R7), mirroring the real
 * backend forwarding the sidecar loop. A `wait-for-stop` step pauses until
 * `stop_run`, then ends the run with the step's reason — the analogue of the
 * runner honouring `files/STOP` after the current iteration.
 */
async function streamRun(project: string, steps: RunStep[]): Promise<void> {
  // A fresh run gets the next sequence number (one past the project's max), so
  // its feed entries are distinguishable from an earlier run's (R8, ADR-004).
  let runSeq = 1;
  for (const step of steps) {
    switch (step.kind) {
      case "started": {
        const existing = loadFeed().entries[project] ?? [];
        runSeq = existing.reduce((m, e) => Math.max(m, e.run_seq), 0) + 1;
        await emitEvent("run-started", { project });
        break;
      }
      case "feed": {
        const entry = appendFeed(project, runSeq, step.entry);
        await emitEvent("run-feed", { project, ...entry });
        break;
      }
      case "iteration":
        await emitEvent("run-iteration", { project, iteration: step.iteration, ended: false });
        break;
      case "iteration-end":
        await emitEvent("run-iteration", {
          project,
          iteration: step.iteration,
          ended: true,
          signal: step.signal,
          reason: step.reason,
          log_path: `files/logs/iter${step.iteration}.jsonl`,
        });
        break;
      case "waiting":
        await emitEvent("run-waiting", { project, reason: step.reason, until: step.until });
        break;
      case "run-question":
        await emitEvent("run-question", { project, id: step.id, questions: step.questions });
        await new Promise<void>((resolve) => {
          pendingRunAnswer = () => resolve();
        });
        break;
      case "wait-for-stop":
        await new Promise<void>((resolve) => {
          pendingStop = () => resolve();
        });
        await emitEvent("run-ended", { project, reason: step.stoppedReason });
        return;
      case "ended":
        await emitEvent("run-ended", { project, reason: step.reason });
        return;
    }
    // Yield so the UI renders each state transition.
    await new Promise((r) => setTimeout(r, 10));
  }
}

/** Script the next `start_run`'s `run-*` event sequence (R7). */
export function setNextRun(steps: RunStep[]): void {
  nextRunSteps = steps;
}

/** Set the PID `external_loop_holder` reports (a CLI loop); `null` = none (R7). */
export function setExternalLock(pid: number | null): void {
  externalLock = pid;
}

/**
 * Simulate the sidecar crashing under a run (ADR-014): emit what the Rust
 * backend emits on a sidecar exit — `run-ended` with the crash reason. A paused
 * `run-question` step is simply abandoned, as the dead sidecar's was.
 */
export async function emitSidecarCrash(project: string, reason: string): Promise<void> {
  await emitEvent("run-ended", { project, reason });
}

/** Script the next `start_unblock` session's `run-*` event sequence (R9, S7d). */
export function setNextUnblock(steps: RunStep[]): void {
  nextUnblockSteps = steps;
}

/** The answer the last `answer_run` received (id + answers), or null (R9, S7c). */
export function getLastRunAnswer(): { id: string; answers: Record<string, string> } | null {
  return lastRunAnswer;
}

/** Script the agent's reply for the next `send_plan_chat` (R2 streaming). */
export function setNextChatReply(reply: { deltas: string[]; session_id: string }): void {
  nextChatReply = reply;
}

/**
 * Script an agent question (R9) into the next turn: the turn emits a
 * `plan-chat-question`, pauses until `answer_plan_chat`, then streams `deltas`.
 * `question` is the `QuestionItem[]` the card renders (snake_case `multi_select`).
 */
export function setNextChatQuestion(reply: {
  question: FakeQuestion[];
  deltas: string[];
  session_id: string;
}): void {
  nextChatReply = reply;
}

/**
 * Script a spec proposal (R4) into the next turn: the turn emits a
 * `plan-chat-proposal`, pauses until `decide_plan_proposal`, then streams
 * `deltas`. `proposal` is the `{path, before, after}` the diff view renders.
 */
export function setNextChatProposal(reply: {
  proposal: FakeProposal;
  deltas: string[];
  session_id: string;
}): void {
  nextChatReply = reply;
}

/** The answer the last `answer_plan_chat` received (id + answers), or null. */
export function getLastAnswer(): { id: string; answers: Record<string, string> } | null {
  return lastAnswer;
}

/** The last `decide_plan_proposal` (id + accept + message), or null. */
export function getLastDecision(): { id: string; accept: boolean; message: string } | null {
  return lastDecision;
}

/** The resume (SDK session) id the last `send_plan_chat` would have passed. */
export function lastChatResume(): string | null {
  return lastResume;
}

/** Seed a project's stored conversation (history reload / resume tests). */
export function seedChat(project: string, messages: ChatMessage[], sessionId?: string): void {
  const store = loadChat();
  store.messages[project] = messages;
  if (sessionId) store.sessions[project] = sessionId;
  saveChat(store);
}

/** Seed a project's stored activity feed (R8: feed-survives-restart tests). */
export function seedFeed(project: string, entries: FeedEntry[]): void {
  const store = loadFeed();
  store.entries[project] = entries;
  store.seq = Math.max(store.seq, ...entries.map((e) => e.id), 0);
  saveFeed(store);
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
  nextChatReply = { deltas: ["Hello", " there"], session_id: "sdk-sess-1" };
  lastResume = null;
  cancelled = false;
  pendingAnswer = null;
  lastAnswer = null;
  pendingDecision = null;
  lastDecision = null;
  nextRunSteps = [];
  nextUnblockSteps = [];
  externalLock = null;
  pendingStop = null;
  pendingRunAnswer = null;
  lastRunAnswer = null;
  saveRegistry([]);
  saveTheme("system");
  saveChat({ messages: {}, sessions: {} });
  saveComments({ comments: {}, seq: 0 });
  saveFeed({ entries: {}, seq: 0 });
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
