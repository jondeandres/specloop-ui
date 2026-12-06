// Typed IPC client over Tauri's `invoke`. One thin wrapper per backend command;
// the payload types are generated from Rust (ADR-005). Keeping the calls here
// means components never touch `invoke` directly and the e2e fake backend only
// has to answer these command names.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

import type { ChatMessage } from "./types/ChatMessage";
import type { Comment } from "./types/Comment";
import type { FeedEntry } from "./types/FeedEntry";
import type { ProjectEntry } from "./types/ProjectEntry";
import type { Theme } from "./types/Theme";
import type { ToolSettings } from "./types/ToolSettings";
import type { Workspace } from "./types/Workspace";

/** Event name the backend emits when a watched workspace changes on disk (R11). */
export const WORKSPACE_CHANGED = "workspace-changed";

/** Plan-chat stream events (R2): a streamed chunk, turn end, turn error. */
export const PLAN_CHAT_DELTA = "plan-chat-delta";
export const PLAN_CHAT_DONE = "plan-chat-done";
export const PLAN_CHAT_ERROR = "plan-chat-error";
/** Plan-chat event for an agent question (R9): the turn is awaiting an answer. */
export const PLAN_CHAT_QUESTION = "plan-chat-question";
/** Plan-chat event for a proposed spec edit (R4): the turn awaits Accept/Reject. */
export const PLAN_CHAT_PROPOSAL = "plan-chat-proposal";

/** Run-control stream events (R7): the loop started, an iteration began/ended,
 * the loop is waiting (ADR-010), and the run ended. */
export const RUN_STARTED = "run-started";
export const RUN_ITERATION = "run-iteration";
export const RUN_WAITING = "run-waiting";
export const RUN_ENDED = "run-ended";
/** Activity-feed event (R8, ADR-004): one condensed entry for the running run. */
export const RUN_FEED = "run-feed";
/** Run event for a mid-run agent question (R9, S7c): the run awaits an answer. */
export const RUN_QUESTION = "run-question";

/** List every project in the registry with its current one-line status. */
export function listProjects(): Promise<ProjectEntry[]> {
  return invoke<ProjectEntry[]>("list_projects");
}

/**
 * Add/open a project folder. Rejects (throws) when the folder is not a Specloop
 * workspace; the message is suitable to show to the user.
 */
export function openProject(path: string, name: string): Promise<ProjectEntry> {
  return invoke<ProjectEntry>("open_project", { path, name });
}

/** Remove a project from the registry (no files are deleted). */
export function removeProject(path: string): Promise<boolean> {
  return invoke<boolean>("remove_project", { path });
}

/**
 * Create a new project: scaffold the (empty) folder as a Specloop workspace and
 * add it. Rejects (throws) when the folder is not empty; the message is suitable
 * to show to the user.
 */
export function newProject(path: string, name: string): Promise<ProjectEntry> {
  return invoke<ProjectEntry>("new_project", { path, name });
}

/**
 * Read a project's full workspace (spec/design markdown, tasks, spec-changes,
 * progress and the computed summary) for the read-only sections (R6+). Rejects
 * (throws) if the folder cannot be read.
 */
export function readWorkspace(path: string): Promise<Workspace> {
  return invoke<Workspace>("read_workspace", { path });
}

/**
 * Current tool settings (ADR-007): the user's `node`/`claude` overrides plus the
 * resolved paths, or a typed error naming the setting to fix. The settings panel
 * renders either the resolved paths or the error.
 */
export function getToolSettings(): Promise<ToolSettings> {
  return invoke<ToolSettings>("get_tool_settings");
}

/**
 * Save the `node`/`claude` path overrides (empty string clears an override, so
 * the login shell is used), then re-resolve and return the new settings.
 */
export function setToolSettings(node: string, claude: string): Promise<ToolSettings> {
  return invoke<ToolSettings>("set_tool_settings", { node, claude });
}

/**
 * The persisted theme preference (R12, ADR-009): `"light" | "dark" | "system"`.
 * An unset preference resolves to `"system"` (first launch follows the OS). The
 * `ThemeProvider` resolves `"system"` to light/dark itself via `matchMedia`.
 */
export function getTheme(): Promise<Theme> {
  return invoke<Theme>("get_theme");
}

/** Persist the theme preference; survives a restart. Echoes the saved value. */
export function setTheme(theme: Theme): Promise<Theme> {
  return invoke<Theme>("set_theme", { theme });
}

/**
 * Subscribe to `WORKSPACE_CHANGED` events for the given workspace `path`; `onChange`
 * runs only for changes to that workspace. Returns a promise of an unlisten
 * function to call on cleanup.
 *
 * The backend watches every registered project for the app's lifetime (ADR-006),
 * so a view only needs to subscribe — it never starts or stops the watch.
 */
export function onWorkspaceChanged(
  path: string,
  onChange: () => void,
): Promise<() => void> {
  return listen<string>(WORKSPACE_CHANGED, (event) => {
    if (event.payload === path) onChange();
  });
}

/**
 * Subscribe to `WORKSPACE_CHANGED` events for *any* registered project; `onChange`
 * receives the changed project's path. The project list uses this to refresh its
 * status lines live (R11, ADR-006) regardless of which project changed. Returns a
 * promise of an unlisten function to call on cleanup.
 */
export function onAnyWorkspaceChanged(
  onChange: (path: string) => void,
): Promise<() => void> {
  return listen<string>(WORKSPACE_CHANGED, (event) => onChange(event.payload));
}

// --- Plan chat (R2) ---------------------------------------------------------

/** The stored plan conversation for a project (oldest first). */
export function readPlanChat(project: string): Promise<ChatMessage[]> {
  return invoke<ChatMessage[]>("read_plan_chat", { project });
}

/**
 * Send a user message to the project's plan session. The backend persists it,
 * returns the stored user message, and streams the agent's reply back as
 * `plan-chat-*` events. Rejects if the agent (node/claude) cannot be resolved.
 */
export function sendPlanChat(project: string, text: string): Promise<ChatMessage> {
  return invoke<ChatMessage>("send_plan_chat", { project, text });
}

/** Cancel the in-flight plan turn for a project (no-op if nothing is running). */
export function cancelPlanChat(project: string): Promise<void> {
  return invoke<void>("cancel_plan_chat", { project });
}

/**
 * Answer the agent's pending question (R9). `id` is the question turn's
 * correlation id (from the `plan-chat-question` event); `answers` maps each
 * question's text to the chosen answer (multi-select = labels joined by ", ").
 * The agent continues the turn, streaming `plan-chat-*` events as before.
 */
export function answerPlanChat(
  project: string,
  id: string,
  answers: Record<string, string>,
): Promise<void> {
  return invoke<void>("answer_plan_chat", { project, id, answers });
}

/**
 * Accept or reject the agent's pending spec proposal (R4, ADR-003). `id` is the
 * proposal turn's correlation id (from the `plan-chat-proposal` event). Accept
 * (`accept: true`) lets the edit through — the spec-edit skill then logs `C00N`
 * and commits; reject denies it with `message` (the agent is told). The turn
 * then continues streaming `plan-chat-*` events.
 */
export function decidePlanProposal(
  project: string,
  id: string,
  accept: boolean,
  message: string,
): Promise<void> {
  return invoke<void>("decide_plan_proposal", { project, id, accept, message });
}

// --- Run control (R7) -------------------------------------------------------

/**
 * The PID of a live external loop holding `files/loop.pid` for a project (R7),
 * or `null` when none/stale. A CLI loop running the same project shows as a
 * disabled-Start reason (ADR-010).
 */
export function externalLoopHolder(path: string): Promise<number | null> {
  return invoke<number | null>("external_loop_holder", { path });
}

/**
 * Start the build loop for a project (R7). The loop runs `/specloop:run-next`
 * once per iteration; progress streams back as `run-*` events. Rejects if the
 * agent (node/claude) cannot be resolved.
 */
export function startRun(project: string): Promise<void> {
  return invoke<void>("start_run", { project });
}

/**
 * Stop the running loop for a project after the current iteration (R7). A no-op
 * if nothing is running.
 */
export function stopRun(project: string): Promise<void> {
  return invoke<void>("stop_run", { project });
}

/**
 * Answer a mid-run agent question (R9, prototype S7c). `id` is the run question's
 * correlation id (from the `run-question` event); `answers` maps each question's
 * text to the chosen answer. The held iteration continues.
 */
export function answerRun(
  project: string,
  id: string,
  answers: Record<string, string>,
): Promise<void> {
  return invoke<void>("answer_run", { project, id, answers });
}

/**
 * Start an unblock session for a project (R9, prototype S7d). Runs
 * `/specloop:unblock` once so the user can resolve the open questions from
 * `tasks/progress.yaml`; its `AskUserQuestion` calls stream back as `run-question`
 * events (answered via `answerRun`), bookended by `run-started`/`run-ended`.
 */
export function startUnblock(project: string): Promise<void> {
  return invoke<void>("start_unblock", { project });
}

/** Payload of a `run-started` / `run-ended` event. `reason` is set on `ended`. */
export interface RunEvent {
  project: string;
  reason?: string;
}

/** Payload of a `run-iteration` event: an iteration began or (if `ended`) finished. */
export interface RunIteration {
  project: string;
  iteration: number;
  ended: boolean;
  signal?: string;
  reason?: string;
  log_path?: string;
}

/** Payload of a `run-waiting` event (ADR-010). */
export interface RunWaiting {
  project: string;
  reason: string;
  until: number;
}

export type { FeedEntry } from "./types/FeedEntry";

/** Payload of a `run-feed` event (R8): the project plus the persisted entry. */
export type RunFeedEvent = { project: string } & FeedEntry;

/** Payload of a `run-question` event (R9, S7c): a mid-run `AskUserQuestion`. */
export interface RunQuestionEvent {
  project: string;
  /** The run question's correlation id, passed back to `answerRun`. */
  id: string;
  questions: QuestionItem[];
}

/** The persisted activity feed for a project (R8, ADR-004), oldest first. */
export function listFeed(project: string): Promise<FeedEntry[]> {
  return invoke<FeedEntry[]>("list_feed", { project });
}

/**
 * Subscribe to a project's run-control stream (R7). `onStarted` fires when the
 * loop takes the lock, `onIteration` per iteration begin/end, `onWaiting` on a
 * retry/usage-limit pause, `onEnded` when the run finishes (with the reason).
 * Each callback is filtered to `project`. Returns a promise of a single unlisten
 * function that detaches all of them.
 */
export function onRun(
  project: string,
  handlers: {
    onStarted: () => void;
    onIteration: (it: RunIteration) => void;
    onWaiting: (w: RunWaiting) => void;
    onEnded: (reason: string) => void;
    /** A condensed activity-feed entry for the run (R8, ADR-004). */
    onFeed?: (entry: FeedEntry) => void;
    /** A mid-run agent question (R9, S7c): the run awaits `answerRun(id, …)`. */
    onQuestion?: (id: string, questions: QuestionItem[]) => void;
  },
): Promise<() => void> {
  const subs = Promise.all([
    listen<RunEvent>(RUN_STARTED, (e) => {
      if (e.payload.project === project) handlers.onStarted();
    }),
    listen<RunIteration>(RUN_ITERATION, (e) => {
      if (e.payload.project === project) handlers.onIteration(e.payload);
    }),
    listen<RunWaiting>(RUN_WAITING, (e) => {
      if (e.payload.project === project) handlers.onWaiting(e.payload);
    }),
    listen<RunEvent>(RUN_ENDED, (e) => {
      if (e.payload.project === project) handlers.onEnded(e.payload.reason ?? "stopped");
    }),
    listen<RunFeedEvent>(RUN_FEED, (e) => {
      if (e.payload.project === project) handlers.onFeed?.(e.payload);
    }),
    listen<RunQuestionEvent>(RUN_QUESTION, (e) => {
      if (e.payload.project === project) handlers.onQuestion?.(e.payload.id, e.payload.questions);
    }),
  ]);
  return subs.then((offs) => () => offs.forEach((off) => off()));
}

/**
 * Track which projects are waiting on the user (R9, S7c): a `run-question`
 * flags a project; its `run-ended` clears it. Unlike {@link onRun} this is not
 * filtered to one project, so the rail can badge any waiting project while the
 * user is elsewhere. Calls `onChange(path, pending)` with the open-question
 * count for the project whose state changed.
 */
export function onAnyRunQuestion(
  onChange: (project: string, pending: number) => void,
): Promise<() => void> {
  const subs = Promise.all([
    listen<RunQuestionEvent>(RUN_QUESTION, (e) => onChange(e.payload.project, e.payload.questions.length)),
    listen<RunEvent>(RUN_ENDED, (e) => onChange(e.payload.project, 0)),
  ]);
  return subs.then((offs) => () => offs.forEach((off) => off()));
}

// --- Spec comments (R3) -----------------------------------------------------

/** Every comment on a project's spec (oldest first). */
export function listComments(project: string): Promise<Comment[]> {
  return invoke<Comment[]>("list_comments", { project });
}

/**
 * Add a comment anchored to a span of the project's spec. The anchor fields come
 * from the text selection (`src/comments/anchor.ts`). Returns the stored comment
 * with its assigned id.
 */
export function addComment(
  project: string,
  quote: string,
  headingPath: string,
  offset: number,
  body: string,
): Promise<Comment> {
  return invoke<Comment>("add_comment", {
    project,
    quote,
    headingPath,
    offset,
    body,
  });
}

/**
 * Edit a comment's body. Resolves to the updated comment, or `null` if it was
 * already deleted.
 */
export function updateComment(id: number, body: string): Promise<Comment | null> {
  return invoke<Comment | null>("update_comment", { id, body });
}

/** Delete a comment. Resolves to whether a row was removed. */
export function deleteComment(id: number): Promise<boolean> {
  return invoke<boolean>("delete_comment", { id });
}

/** One selectable option in an agent question. */
export interface QuestionOption {
  label: string;
  description: string;
}

/** One question the agent is asking (`AskUserQuestion`). */
export interface QuestionItem {
  question: string;
  header: string;
  options: QuestionOption[];
  multi_select: boolean;
}

/** Payload of a `plan-chat-delta` event. */
export interface PlanChatDelta {
  project: string;
  text: string;
}

/** Payload of a `plan-chat-done` / `plan-chat-error` event. */
export interface PlanChatEnd {
  project: string;
  message?: string;
}

/** Payload of a `plan-chat-question` event (R9). */
export interface PlanChatQuestion {
  project: string;
  /** The turn's correlation id to pass to `answerPlanChat`. */
  id: string;
  questions: QuestionItem[];
}

/** Payload of a `plan-chat-proposal` event (R4): a proposed spec edit. */
export interface PlanChatProposal {
  project: string;
  /** The turn's correlation id to pass to `decidePlanProposal`. */
  id: string;
  path: string;
  before: string;
  after: string;
}

/**
 * Subscribe to a project's plan-chat stream. `onDelta` fires per streamed chunk,
 * `onDone` when the turn finishes, `onError` on a failed turn, `onQuestion` when
 * the agent asks the user (R9). Each callback is filtered to `project`. Returns
 * a promise of a single unlisten function that detaches all of them.
 */
export function onPlanChat(
  project: string,
  handlers: {
    onDelta: (text: string) => void;
    onDone: () => void;
    onError: (message: string) => void;
    onQuestion: (id: string, questions: QuestionItem[]) => void;
    onProposal: (proposal: PlanChatProposal) => void;
  },
): Promise<() => void> {
  const subs = Promise.all([
    listen<PlanChatDelta>(PLAN_CHAT_DELTA, (e) => {
      if (e.payload.project === project) handlers.onDelta(e.payload.text);
    }),
    listen<PlanChatEnd>(PLAN_CHAT_DONE, (e) => {
      if (e.payload.project === project) handlers.onDone();
    }),
    listen<PlanChatEnd>(PLAN_CHAT_ERROR, (e) => {
      if (e.payload.project === project) handlers.onError(e.payload.message ?? "The agent turn failed.");
    }),
    listen<PlanChatQuestion>(PLAN_CHAT_QUESTION, (e) => {
      if (e.payload.project === project) handlers.onQuestion(e.payload.id, e.payload.questions);
    }),
    listen<PlanChatProposal>(PLAN_CHAT_PROPOSAL, (e) => {
      if (e.payload.project === project) handlers.onProposal(e.payload);
    }),
  ]);
  return subs.then((offs) => () => offs.forEach((off) => off()));
}

/**
 * Subscribe only to a project's spec-proposal events (R4). The shell uses this
 * so the proposal view (Spec tab) can appear whatever sub-tab is open, without
 * coupling to the chat transcript's subscription. Returns a promise of an
 * unlisten function.
 */
export function onPlanChatProposal(
  project: string,
  onProposal: (proposal: PlanChatProposal) => void,
): Promise<() => void> {
  return listen<PlanChatProposal>(PLAN_CHAT_PROPOSAL, (e) => {
    if (e.payload.project === project) onProposal(e.payload);
  });
}
