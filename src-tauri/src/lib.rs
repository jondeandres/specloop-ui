pub mod chat;
pub mod comments;
pub mod crash;
pub mod feed;
pub mod init;
pub mod protocol;
pub mod supervisor;
pub mod registry;
pub mod theme;
pub mod tools;
pub mod watcher;
pub mod workspace;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use serde::Serialize;
use tauri::{Emitter, Manager};

use chat::ChatRole;
use protocol::{
    AnswerPayload, ChatPayload, Envelope, Message, ProposalDecisionPayload, RunStartPayload,
};
use registry::{ProjectEntry, Store};
use supervisor::{SpawnConfig, Supervisor, SupervisorEvent};
use theme::{Theme, THEME_SETTING};
use tools::{ShellQuery, ToolError, ToolOverrides, ToolPaths, ToolSettings, CLAUDE_SETTING, NODE_SETTING};
use watcher::WatcherSet;

/// App data dir filename for the SQLite store (ADR-005).
const DB_FILENAME: &str = "app.db";

/// Event the backend emits when a watched workspace changes on disk (R11). The
/// frontend listens for this and refetches the affected views. The payload is
/// the workspace path so a listener can match its own project.
const WORKSPACE_CHANGED: &str = "workspace-changed";

/// Plan-chat events the backend emits to the frontend as a turn streams (R2).
/// Each carries the project path so the open Plan view filters to its own
/// project. `delta` is a streamed chunk; `done` ends the turn; `error` reports a
/// failed turn.
const PLAN_CHAT_DELTA: &str = "plan-chat-delta";
const PLAN_CHAT_DONE: &str = "plan-chat-done";
const PLAN_CHAT_ERROR: &str = "plan-chat-error";
/// Plan-chat event for an agent question (R9): the agent called
/// `AskUserQuestion` and the turn is waiting for the user's answer. Carries the
/// correlation `id` so the frontend sends the answer back on the same turn.
const PLAN_CHAT_QUESTION: &str = "plan-chat-question";
/// Plan-chat event for a proposed spec edit (R4, ADR-003): the agent called
/// `Edit`/`Write` on `docs/spec.md` and the turn is waiting for Accept/Reject.
/// Carries the correlation `id` so the frontend decides on the same turn.
const PLAN_CHAT_PROPOSAL: &str = "plan-chat-proposal";

/// Run-control events the backend emits as the build loop runs (R7). Each
/// carries the project path so the open Implementation view filters to its own
/// project. `started` = the loop took the lock; `iteration` = an iteration began
/// or ended; `waiting` = a retry/usage-limit pause (ADR-010); `ended` = the run
/// finished for any reason (signal, limit, error or stop).
const RUN_STARTED: &str = "run-started";
const RUN_ITERATION: &str = "run-iteration";
const RUN_WAITING: &str = "run-waiting";
const RUN_ENDED: &str = "run-ended";
/// Activity-feed event (R8, ADR-004): one condensed entry for the running
/// iteration. Carries the project path so the open Implementation view filters
/// to its own project; the entry is also persisted so the feed survives a restart.
const RUN_FEED: &str = "run-feed";
/// Run event for a mid-run agent question (R9, prototype S7c): a
/// `/specloop:run-next` or `/specloop:unblock` iteration called `AskUserQuestion`
/// and the run is waiting for the user's answer. Carries the project path and the
/// correlation `id` so the Implementation view answers on the same run.
const RUN_QUESTION: &str = "run-question";

/// Env override for the sidecar entry script, so the smoke test (and a future
/// bundled layout) can point at it explicitly. Defaults to the built
/// `sidecar/dist/index.js` next to the repo (dev layout).
const SIDECAR_ENTRY_ENV: &str = "SPECLOOP_SIDECAR_ENTRY";

/// Payload of a `plan-chat-delta` event: a streamed chunk for a project's turn.
#[derive(Clone, Serialize)]
struct PlanChatDelta {
    project: String,
    text: String,
}

/// Payload of a `plan-chat-done`/`plan-chat-error` event for a project's turn.
#[derive(Clone, Serialize)]
struct PlanChatEnd {
    project: String,
    /// Set only on `plan-chat-error`.
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<String>,
}

/// Payload of a `plan-chat-question` event (R9): the agent is asking the user.
/// `id` is the turn's correlation id — the frontend passes it to
/// `answer_plan_chat` so the answer reaches the waiting tool call.
#[derive(Clone, Serialize)]
struct PlanChatQuestion {
    project: String,
    id: String,
    questions: Vec<protocol::QuestionItem>,
}

/// Payload of a `plan-chat-proposal` event (R4): the agent proposes a spec edit.
/// `id` is the turn's correlation id — the frontend passes it to
/// `decide_plan_proposal` to accept or reject. `before`/`after` drive the diff.
#[derive(Clone, Serialize)]
struct PlanChatProposal {
    project: String,
    id: String,
    path: String,
    before: String,
    after: String,
}

/// Payload of a `run-started`/`run-ended` event (R7). `reason` is set only on
/// `run-ended` (the stopping signal, a limit, an error, or "stopped").
#[derive(Clone, Serialize)]
struct RunEvent {
    project: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<String>,
}

/// Payload of a `run-iteration` event (R7): an iteration began (`ended: false`)
/// or finished (`ended: true`, carrying the loop `signal`/`reason` and log path).
#[derive(Clone, Serialize)]
struct RunIteration {
    project: String,
    iteration: u32,
    ended: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    signal: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    log_path: Option<String>,
}

/// Payload of a `run-waiting` event (ADR-010): the loop is pausing before
/// (re)running an iteration. `reason` is `retry` or `usage_limit`; `until` is the
/// wall clock (epoch ms) the wait ends at.
#[derive(Clone, Serialize)]
struct RunWaiting {
    project: String,
    reason: String,
    until: f64,
}

/// Payload of a `run-feed` event (R8, ADR-004): one condensed feed entry for a
/// project, as persisted (so a live append and a reload read the same shape).
#[derive(Clone, Serialize)]
struct RunFeed {
    project: String,
    #[serde(flatten)]
    entry: feed::FeedEntry,
}

/// The store behind a mutex: rusqlite's `Connection` is not `Sync`, and the
/// registry commands are short, serial operations. Wrapped in an `Arc` so the
/// sidecar supervisor's reader-thread callback can persist chat turns (R2)
/// through the same store. `watchers` keeps one live FS watcher per registered
/// project (ADR-006): the set is started at launch and reconciled as projects
/// are added and removed, so the project list's status lines stay live (R11) —
/// not just the open project's views.
struct AppState {
    store: Arc<Mutex<Store>>,
    watchers: Mutex<WatcherSet>,
    /// The login shell's view of the tool paths, queried once at startup and
    /// cached (ADR-007): one shell spawn, not one per settings read. A settings
    /// override still wins over this when resolving.
    shell_query: ShellQuery,
    /// `claude --version` output per (claude path, mtime); `None` = could not run.
    claude_versions: Mutex<HashMap<(String, Option<std::time::SystemTime>), Option<String>>>,
    /// The one agent sidecar (ADR-008), started lazily on the first plan turn.
    supervisor: Mutex<Option<Supervisor>>,
    /// Per-session accumulator of the assistant's streamed text, so the full
    /// reply is persisted once on `chat_done`. Keyed by session id (= project
    /// path). Shared with the supervisor callback.
    pending: Arc<Mutex<HashMap<String, String>>>,
    /// The current run's sequence number per project (R8, ADR-004), assigned on
    /// `run_started` and used to stamp that run's feed entries so the UI can
    /// separate runs. Keyed by project path; shared with the supervisor callback.
    run_seq: Arc<Mutex<HashMap<String, i32>>>,
    /// The runs and plan turns in flight per project, so a sidecar crash can end
    /// them with an error (ADR-014). Shared with the supervisor callback.
    sessions: Arc<crash::Sessions>,
}

/// Start (or replace) the watcher for `path`, emitting `WORKSPACE_CHANGED` with
/// the path whenever its files change. Used at launch for every registered
/// project and when one is added. A path that cannot be watched is skipped (its
/// folder is gone or was never a real workspace); the list still shows it with an
/// explanatory status from the registry, so this never surfaces an error.
fn watch_project(app: &tauri::AppHandle, watchers: &mut WatcherSet, path: &str) {
    let app = app.clone();
    let event_path = path.to_string();
    watchers.watch(path, move || {
        move || {
            let _ = app.emit(WORKSPACE_CHANGED, event_path.clone());
        }
    });
}

#[tauri::command]
fn list_projects(state: tauri::State<'_, AppState>) -> Result<Vec<ProjectEntry>, String> {
    let store = state.store.lock().map_err(|e| e.to_string())?;
    registry::list_projects(&store).map_err(|e| e.to_string())
}

#[tauri::command]
fn open_project(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    path: String,
    name: String,
) -> Result<ProjectEntry, String> {
    let entry = {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        let now = now_iso8601();
        registry::open_project(&store, &path, &name, &now).map_err(|e| e.to_string())?
    };
    // A newly added project joins the watched set (ADR-006).
    let mut watchers = state.watchers.lock().map_err(|e| e.to_string())?;
    watch_project(&app, &mut watchers, &path);
    Ok(entry)
}

#[tauri::command]
fn remove_project(
    state: tauri::State<'_, AppState>,
    path: String,
) -> Result<bool, String> {
    let removed = {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        registry::remove_project(&store, &path).map_err(|e| e.to_string())?
    };
    // Stop watching a project once it leaves the registry (ADR-006).
    let mut watchers = state.watchers.lock().map_err(|e| e.to_string())?;
    watchers.unwatch(&path);
    Ok(removed)
}

/// Create a new project: scaffold the folder with the plugin's `specloop-init`,
/// then add it to the registry and return its entry. The init binary is the one
/// found newest in the Claude plugin cache, or the path in `SPECLOOP_INIT_BIN`
/// if set (the settings override seam; a full settings UI comes later).
#[tauri::command]
fn new_project(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    path: String,
    name: String,
) -> Result<ProjectEntry, String> {
    let override_path = std::env::var("SPECLOOP_INIT_BIN").ok();
    let init_bin = init::resolve_init(override_path.as_deref(), &plugin_cache_dir())
        .map_err(|e| e.to_string())?;
    init::new_project(&init_bin, &path).map_err(|e| e.to_string())?;

    let entry = {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        let now = now_iso8601();
        registry::open_project(&store, &path, &name, &now).map_err(|e| e.to_string())?
    };
    // The freshly scaffolded project joins the watched set (ADR-006).
    let mut watchers = state.watchers.lock().map_err(|e| e.to_string())?;
    watch_project(&app, &mut watchers, &path);
    Ok(entry)
}

/// Read the full Specloop workspace at `path` (spec/design markdown, tasks,
/// spec-changes, progress and the computed summary). The Tasks and other
/// read-only sections render from this (R6+). IO errors on the root surface as
/// `Err(String)`; a missing optional file or a malformed task file does not
/// fail the read (see `workspace::read_workspace`).
#[tauri::command]
fn read_workspace(path: String) -> Result<workspace::Workspace, String> {
    workspace::read_workspace(std::path::Path::new(&path)).map_err(|e| e.to_string())
}

/// Read the current tool overrides from the store and resolve them against the
/// cached login-shell query (ADR-007). Returns the resolved paths or a typed
/// error naming the setting to fix — the settings panel renders either.
fn resolve_tool_settings(state: &AppState) -> Result<ToolSettings, String> {
    let overrides = {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        ToolOverrides {
            node: store.get_setting(NODE_SETTING).map_err(|e| e.to_string())?.unwrap_or_default(),
            claude: store
                .get_setting(CLAUDE_SETTING)
                .map_err(|e| e.to_string())?
                .unwrap_or_default(),
        }
    };
    let result = resolve_checked_tools(state, &overrides);
    Ok(ToolSettings::from_resolution(overrides, result))
}

/// Resolve the tools and require a Claude Code >= `tools::MIN_CLAUDE_VERSION`
/// (ADR-013 amendment), so the Plan chat and Settings show "Update Claude Code"
/// instead of the SDK's startup error. `claude --version` is cached per
/// (path, mtime): one spawn per binary, re-run after claude is updated.
fn resolve_checked_tools(state: &AppState, overrides: &ToolOverrides) -> Result<ToolPaths, ToolError> {
    tools::resolve_checked(overrides, &state.shell_query, |paths| {
        let mtime = std::fs::metadata(&paths.claude).and_then(|m| m.modified()).ok();
        let key = (paths.claude.clone(), mtime);
        if let Some(v) = state.claude_versions.lock().ok()?.get(&key) {
            return v.clone();
        }
        let version = tools::query_claude_version(paths);
        if let Ok(mut cache) = state.claude_versions.lock() {
            cache.insert(key, version.clone());
        }
        version
    })
}

/// Current tool settings: the overrides plus the resolved paths (or the error).
#[tauri::command]
fn get_tool_settings(state: tauri::State<'_, AppState>) -> Result<ToolSettings, String> {
    resolve_tool_settings(&state)
}

/// Save the tool overrides, then re-resolve and return the new settings. An
/// empty string clears an override (fall back to the login shell).
#[tauri::command]
fn set_tool_settings(
    state: tauri::State<'_, AppState>,
    node: String,
    claude: String,
) -> Result<ToolSettings, String> {
    {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        store.set_setting(NODE_SETTING, node.trim()).map_err(|e| e.to_string())?;
        store
            .set_setting(CLAUDE_SETTING, claude.trim())
            .map_err(|e| e.to_string())?;
    }
    resolve_tool_settings(&state)
}

/// The current theme preference (R12, ADR-009). Stored in the `settings` table;
/// an absent or unknown value defaults to `System`, so first launch follows the
/// OS. The frontend resolves `System` to light/dark itself.
#[tauri::command]
fn get_theme(state: tauri::State<'_, AppState>) -> Result<Theme, String> {
    let store = state.store.lock().map_err(|e| e.to_string())?;
    let stored = store.get_setting(THEME_SETTING).map_err(|e| e.to_string())?;
    Ok(Theme::parse(stored.as_deref()))
}

/// Persist the theme preference and echo it back. Survives a restart via the
/// SQLite `settings` table.
#[tauri::command]
fn set_theme(state: tauri::State<'_, AppState>, theme: Theme) -> Result<Theme, String> {
    let store = state.store.lock().map_err(|e| e.to_string())?;
    store
        .set_setting(THEME_SETTING, theme.as_str())
        .map_err(|e| e.to_string())?;
    Ok(theme)
}

// --- Plan chat (R2) ---------------------------------------------------------

/// The sidecar bundle inside the app's resources (release builds ship
/// `sidecar/bundle/index.mjs` there, see `tauri.release.conf.json`).
const BUNDLED_SIDECAR: &str = "sidecar/index.mjs";

/// The sidecar entry script. `SPECLOOP_SIDECAR_ENTRY` wins (the smoke test);
/// then the bundle in the app's resources (a released app); otherwise the built
/// `sidecar/dist/index.js` beside the repo (dev layout, relative to this crate).
fn sidecar_entry(resource_dir: Option<PathBuf>) -> PathBuf {
    if let Ok(path) = std::env::var(SIDECAR_ENTRY_ENV) {
        return PathBuf::from(path);
    }
    if let Some(bundled) = resource_dir.map(|dir| dir.join(BUNDLED_SIDECAR)) {
        if bundled.is_file() {
            return bundled;
        }
    }
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("sidecar")
        .join("dist")
        .join("index.js")
}

/// Start the agent sidecar if it is not already running, wiring its events to
/// the frontend and persisting each finished turn (R2). Idempotent: a running
/// supervisor is left in place.
fn ensure_supervisor(app: &tauri::AppHandle, state: &AppState) -> Result<(), String> {
    let mut guard = state.supervisor.lock().map_err(|e| e.to_string())?;
    if guard.is_some() {
        return Ok(());
    }

    // The sidecar runs on the resolved `node` (ADR-007); a resolver error here
    // means node is missing/too old — surface it to the user.
    let node = {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        let overrides = ToolOverrides {
            node: store.get_setting(NODE_SETTING).map_err(|e| e.to_string())?.unwrap_or_default(),
            claude: store.get_setting(CLAUDE_SETTING).map_err(|e| e.to_string())?.unwrap_or_default(),
        };
        tools::resolve(&overrides, &state.shell_query)
            .map_err(|e| e.to_string())?
            .node
    };
    let entry = sidecar_entry(app.path().resource_dir().ok());
    let config = SpawnConfig::new(node, vec![entry.to_string_lossy().into_owned()]);

    let app = app.clone();
    let store = Arc::clone(&state.store);
    let pending = Arc::clone(&state.pending);
    let run_seq = Arc::clone(&state.run_seq);
    let sessions = Arc::clone(&state.sessions);
    let supervisor = Supervisor::start(config, move |event| {
        on_sidecar_event(&app, &store, &pending, &run_seq, &sessions, event);
    });
    *guard = Some(supervisor);
    Ok(())
}

/// What a sidecar message means for the frontend: the event name and payload to
/// emit, if any. Returned by [`apply_sidecar_message`] so the persistence and
/// routing logic is testable without a running Tauri app.
enum FrontendEvent {
    Delta(PlanChatDelta),
    Done(PlanChatEnd),
    Question(PlanChatQuestion),
    Proposal(PlanChatProposal),
    Error(PlanChatEnd),
    RunStarted(RunEvent),
    RunIteration(RunIteration),
    RunWaiting(RunWaiting),
    RunEnded(RunEvent),
    RunFeed(RunFeed),
    RunQuestion(PlanChatQuestion),
}

/// Apply one decoded sidecar message to the store and accumulator and return the
/// frontend event to emit (if any). Pure wrt Tauri: the caller emits. A
/// message's `session` is the project path; a sessionless message (connection
/// `ready`/`error`) yields nothing. Runs on the supervisor's reader thread.
fn apply_sidecar_message(
    store: &Arc<Mutex<Store>>,
    pending: &Arc<Mutex<HashMap<String, String>>>,
    run_seq: &Arc<Mutex<HashMap<String, i32>>>,
    sessions: &crash::Sessions,
    env: Envelope,
) -> Option<FrontendEvent> {
    let project = env.session.clone()?;
    let id = env.id.clone();
    match env.message {
        Message::ChatDelta(p) => {
            pending
                .lock()
                .map(|mut m| m.entry(project.clone()).or_default().push_str(&p.text))
                .ok();
            Some(FrontendEvent::Delta(PlanChatDelta { project, text: p.text }))
        }
        Message::ChatDone(p) => {
            let text = pending
                .lock()
                .map(|mut m| m.remove(&project).unwrap_or_default())
                .unwrap_or_default();
            if let Ok(store) = store.lock() {
                let now = now_iso8601();
                let _ = chat::append_message(&store, &project, ChatRole::Assistant, &text, &now);
                if !p.session_id.is_empty() {
                    let _ = chat::set_session(&store, &project, &p.session_id);
                }
            }
            sessions.chat_ended(&project);
            Some(FrontendEvent::Done(PlanChatEnd { project, message: None }))
        }
        Message::Question(p) => Some(FrontendEvent::Question(PlanChatQuestion {
            project,
            id,
            questions: p.questions,
        })),
        Message::SpecProposal(p) => Some(FrontendEvent::Proposal(PlanChatProposal {
            project,
            id,
            path: p.path,
            before: p.before,
            after: p.after,
        })),
        Message::Error(p) => {
            pending.lock().map(|mut m| m.remove(&project)).ok();
            sessions.chat_ended(&project);
            Some(FrontendEvent::Error(PlanChatEnd {
                project,
                message: Some(p.message),
            }))
        }
        // The loop runner's events (R7, task 026): forwarded to the Implementation
        // view (task 027). The run's `session` is the project path, so they are
        // already scoped like the chat events.
        Message::RunStarted => {
            // Assign this run a sequence number so its feed entries are
            // distinguishable from earlier runs (R8, ADR-004).
            if let Ok(store) = store.lock() {
                let seq = feed::next_run_seq(&store, &project).unwrap_or(1);
                run_seq.lock().map(|mut m| m.insert(project.clone(), seq)).ok();
            }
            sessions.run_started(&project);
            Some(FrontendEvent::RunStarted(RunEvent { project, reason: None }))
        }
        Message::Feed(p) => {
            // Persist the condensed entry (R8 survives a restart) and forward it
            // live. The run's sequence number was set on `run_started`; default
            // to 1 if a feed arrives before it (should not happen in practice).
            let seq = run_seq
                .lock()
                .ok()
                .and_then(|m| m.get(&project).copied())
                .unwrap_or(1);
            let store = store.lock().ok()?;
            let at = now_iso8601();
            let entry = feed::append(
                &store,
                &project,
                seq,
                p.iteration as i32,
                &p.task,
                &p.kind,
                &p.text,
                p.detail.as_deref(),
                &at,
            )
            .ok()?;
            Some(FrontendEvent::RunFeed(RunFeed { project, entry }))
        }
        Message::IterationStarted(p) => Some(FrontendEvent::RunIteration(RunIteration {
            project,
            iteration: p.iteration,
            ended: false,
            signal: None,
            reason: None,
            log_path: None,
        })),
        Message::IterationEnded(p) => Some(FrontendEvent::RunIteration(RunIteration {
            project,
            iteration: p.iteration,
            ended: true,
            signal: Some(p.signal),
            reason: Some(p.reason),
            log_path: Some(p.log_path),
        })),
        Message::RunWaiting(p) => Some(FrontendEvent::RunWaiting(RunWaiting {
            project,
            reason: p.reason,
            until: p.until,
        })),
        Message::RunEnded(p) => {
            sessions.run_ended(&project);
            Some(FrontendEvent::RunEnded(RunEvent {
                project,
                reason: Some(p.reason),
            }))
        }
        // The iteration's claude process + log (ADR-014): remembered so a sidecar
        // crash can kill the orphan and name the log. Nothing to show.
        Message::ClaudeProcess(p) => {
            sessions.claude_process(&project, p.pid, &p.log_path);
            None
        }
        // A mid-run `AskUserQuestion` (R9): same payload as a plan question but
        // routed to the Implementation view, not the chat. No persistence; the
        // run is held until the frontend sends `answer_run`.
        Message::RunQuestion(p) => Some(FrontendEvent::RunQuestion(PlanChatQuestion {
            project,
            id,
            questions: p.questions,
        })),
        // Host→sidecar messages never arrive here; `ready` needs no action.
        Message::Ready(_)
        | Message::Chat(_)
        | Message::Cancel
        | Message::Answer(_)
        | Message::AnswerRun(_)
        | Message::UnblockStart(_)
        | Message::ProposalDecision(_)
        | Message::RunStart(_)
        | Message::RunStop => None,
    }
}

/// The frontend events for one supervisor event. A message goes through
/// [`apply_sidecar_message`]; a sidecar exit (ADR-014) ends every active run with
/// the crash reason (killing its claude tree with `kill_tree` and removing a
/// stale `files/loop.pid`) and fails every in-flight plan turn. Pure wrt Tauri.
fn handle_supervisor_event(
    store: &Arc<Mutex<Store>>,
    pending: &Arc<Mutex<HashMap<String, String>>>,
    run_seq: &Arc<Mutex<HashMap<String, i32>>>,
    sessions: &crash::Sessions,
    event: SupervisorEvent,
    kill_tree: &dyn Fn(u32),
) -> Vec<FrontendEvent> {
    match event {
        SupervisorEvent::Message(env) => apply_sidecar_message(store, pending, run_seq, sessions, env)
            .into_iter()
            .collect(),
        SupervisorEvent::Exited { pid, .. } => {
            let outcome = sessions.on_sidecar_exit(pid, kill_tree);
            let mut events = Vec::new();
            for project in outcome.failed_chats {
                pending.lock().map(|mut m| m.remove(&project)).ok();
                events.push(FrontendEvent::Error(PlanChatEnd {
                    project,
                    message: Some(format!("{} — the turn was lost. Send it again.", crash::CRASH_REASON)),
                }));
            }
            for (project, reason) in outcome.ended_runs {
                events.push(FrontendEvent::RunEnded(RunEvent { project, reason: Some(reason) }));
            }
            events
        }
    }
}

/// Forward one supervisor event to the frontend and persist finished turns. Runs
/// on the supervisor's reader thread.
fn on_sidecar_event(
    app: &tauri::AppHandle,
    store: &Arc<Mutex<Store>>,
    pending: &Arc<Mutex<HashMap<String, String>>>,
    run_seq: &Arc<Mutex<HashMap<String, i32>>>,
    sessions: &crash::Sessions,
    event: SupervisorEvent,
) {
    for ev in handle_supervisor_event(store, pending, run_seq, sessions, event, &crash::kill_process_tree) {
        emit_frontend_event(app, ev);
    }
}

/// Emit one frontend event under its event name.
fn emit_frontend_event(app: &tauri::AppHandle, event: FrontendEvent) {
    match event {
        FrontendEvent::Delta(p) => {
            let _ = app.emit(PLAN_CHAT_DELTA, p);
        }
        FrontendEvent::Done(p) => {
            let _ = app.emit(PLAN_CHAT_DONE, p);
        }
        FrontendEvent::Question(p) => {
            let _ = app.emit(PLAN_CHAT_QUESTION, p);
        }
        FrontendEvent::Proposal(p) => {
            let _ = app.emit(PLAN_CHAT_PROPOSAL, p);
        }
        FrontendEvent::Error(p) => {
            let _ = app.emit(PLAN_CHAT_ERROR, p);
        }
        FrontendEvent::RunStarted(p) => {
            let _ = app.emit(RUN_STARTED, p);
        }
        FrontendEvent::RunIteration(p) => {
            let _ = app.emit(RUN_ITERATION, p);
        }
        FrontendEvent::RunWaiting(p) => {
            let _ = app.emit(RUN_WAITING, p);
        }
        FrontendEvent::RunEnded(p) => {
            let _ = app.emit(RUN_ENDED, p);
        }
        FrontendEvent::RunFeed(p) => {
            let _ = app.emit(RUN_FEED, p);
        }
        FrontendEvent::RunQuestion(p) => {
            let _ = app.emit(RUN_QUESTION, p);
        }
    }
}

/// The plan conversation for a project (R2): the stored message log, oldest
/// first. Reloads on open so the history survives a restart.
#[tauri::command]
fn read_plan_chat(
    state: tauri::State<'_, AppState>,
    project: String,
) -> Result<Vec<chat::ChatMessage>, String> {
    let store = state.store.lock().map_err(|e| e.to_string())?;
    chat::history(&store, &project).map_err(|e| e.to_string())
}

/// The persisted activity feed for a project (R8, ADR-004), oldest first.
/// Reloaded when the Implementation view opens so the feed survives a restart.
#[tauri::command]
fn list_feed(
    state: tauri::State<'_, AppState>,
    project: String,
) -> Result<Vec<feed::FeedEntry>, String> {
    let store = state.store.lock().map_err(|e| e.to_string())?;
    feed::list(&store, &project).map_err(|e| e.to_string())
}

/// Send a user message to the project's plan session (R2). Persists the user
/// turn, starts the sidecar if needed, and sends a `chat` turn carrying the
/// workspace cwd, the resolved `claude` path and the stored resume id. The
/// assistant's reply streams back as `plan-chat-*` events. Returns the stored
/// user message so the UI can render it immediately.
#[tauri::command]
fn send_plan_chat(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    project: String,
    text: String,
) -> Result<chat::ChatMessage, String> {
    // Resolve the claude path and the resume id, and persist the user turn.
    let (claude_path, resume, user_message) = {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        let overrides = ToolOverrides {
            node: store.get_setting(NODE_SETTING).map_err(|e| e.to_string())?.unwrap_or_default(),
            claude: store.get_setting(CLAUDE_SETTING).map_err(|e| e.to_string())?.unwrap_or_default(),
        };
        let claude_path = resolve_checked_tools(state.inner(), &overrides)
            .map_err(|e| e.to_string())?
            .claude;
        let resume = chat::get_session(&store, &project).map_err(|e| e.to_string())?;
        let now = now_iso8601();
        let user_message =
            chat::append_message(&store, &project, ChatRole::User, &text, &now).map_err(|e| e.to_string())?;
        (claude_path, resume, user_message)
    };

    ensure_supervisor(&app, &state)?;

    let env = Envelope::new(
        req_id(),
        Some(project.clone()),
        Message::Chat(ChatPayload {
            text,
            cwd: project.clone(),
            claude_path,
            resume,
        }),
    );
    // Track the turn before sending so a fast reply cannot finish it first; a
    // failed send untracks it (ADR-014: a crash fails tracked turns).
    state.sessions.chat_started(&project);
    let guard = state.supervisor.lock().map_err(|e| e.to_string())?;
    let sent = guard
        .as_ref()
        .ok_or_else(|| "the agent sidecar is not running".to_string())
        .and_then(|sup| sup.send(&env));
    if let Err(e) = sent {
        state.sessions.chat_ended(&project);
        return Err(e);
    }
    Ok(user_message)
}

/// Cancel the in-flight plan turn for a project (R2). A no-op if nothing is
/// running or the sidecar has not started.
#[tauri::command]
fn cancel_plan_chat(state: tauri::State<'_, AppState>, project: String) -> Result<(), String> {
    let guard = state.supervisor.lock().map_err(|e| e.to_string())?;
    if let Some(sup) = guard.as_ref() {
        let env = Envelope::new(req_id(), Some(project), Message::Cancel);
        // A send failure here (sidecar between restarts) is not worth surfacing:
        // there is nothing to cancel.
        let _ = sup.send(&env);
    }
    Ok(())
}

/// Answer the agent's pending question (R9). `id` is the question turn's
/// correlation id (from the `plan-chat-question` event) so the answer reaches
/// the held `AskUserQuestion` call; `answers` maps each question's text to the
/// user's answer string (multi-select = chosen labels joined by `", "`). The
/// turn then continues streaming the agent's reply.
#[tauri::command]
fn answer_plan_chat(
    state: tauri::State<'_, AppState>,
    project: String,
    id: String,
    answers: HashMap<String, String>,
) -> Result<(), String> {
    let guard = state.supervisor.lock().map_err(|e| e.to_string())?;
    let env = Envelope::new(id, Some(project), Message::Answer(AnswerPayload { answers }));
    guard
        .as_ref()
        .ok_or("the agent sidecar is not running")?
        .send(&env)
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// Answer a mid-run agent question (R9, prototype S7c). `id` is the run
/// question's correlation id (from the `run-question` event) so the answer
/// reaches the held `AskUserQuestion` call in the current iteration; `answers`
/// maps each question's text to the user's answer. The run then continues.
#[tauri::command]
fn answer_run(
    state: tauri::State<'_, AppState>,
    project: String,
    id: String,
    answers: HashMap<String, String>,
) -> Result<(), String> {
    let guard = state.supervisor.lock().map_err(|e| e.to_string())?;
    let env = Envelope::new(id, Some(project), Message::AnswerRun(AnswerPayload { answers }));
    guard
        .as_ref()
        .ok_or("the agent sidecar is not running")?
        .send(&env)
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// Accept or reject the agent's pending spec proposal (R4, ADR-003). `id` is the
/// proposal turn's correlation id (from the `plan-chat-proposal` event) so the
/// decision reaches the held `Edit`/`Write` call; `accept` lets the edit through
/// (the spec-edit skill then logs `C00N` and commits), `message` is the reason
/// the agent receives on reject. The turn then continues streaming.
#[tauri::command]
fn decide_plan_proposal(
    state: tauri::State<'_, AppState>,
    project: String,
    id: String,
    accept: bool,
    message: String,
) -> Result<(), String> {
    let guard = state.supervisor.lock().map_err(|e| e.to_string())?;
    let env = Envelope::new(
        id,
        Some(project),
        Message::ProposalDecision(ProposalDecisionPayload { accept, message }),
    );
    guard
        .as_ref()
        .ok_or("the agent sidecar is not running")?
        .send(&env)
        .map_err(|e| e.to_string())?;
    Ok(())
}

// --- Run control (R7) -------------------------------------------------------

/// The live external loop holding `files/loop.pid` for a project, if any (R7).
/// Returns the PID when the lock file names a *live* process that is not this
/// app's own run; `None` when the file is absent, unreadable, stale (its process
/// is gone), or held by a run we started ourselves. Lets the frontend disable
/// Start with "a loop is already running (PID N)" for a CLI loop (ADR-010).
#[tauri::command]
fn external_loop_holder(path: String) -> Option<u32> {
    let pid_file = std::path::Path::new(&path).join("files").join("loop.pid");
    let raw = std::fs::read_to_string(&pid_file).ok()?;
    let pid: u32 = raw.trim().parse().ok()?;
    // A run we started lives in *this* process (the sidecar is our child), so a
    // lock we hold would be the sidecar's PID, not ours. We only need to flag a
    // separate loop; any live PID in the file means one is running.
    if pid != 0 && pid_is_alive(pid) {
        Some(pid)
    } else {
        None
    }
}

/// Whether `pid` is a live process, by probing with `kill -0` (no signal sent),
/// which exits 0 for a live process the user may signal and non-zero otherwise.
/// Mirrors the sidecar's `isAlive` (deps.ts). On non-unix, assume alive (the lock
/// file's presence is the signal). Shelling out avoids adding a `libc` dep for
/// one probe that runs only when the user opens the Implementation view.
#[cfg(unix)]
fn pid_is_alive(pid: u32) -> bool {
    std::process::Command::new("kill")
        .args(["-0", &pid.to_string()])
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

#[cfg(not(unix))]
fn pid_is_alive(_pid: u32) -> bool {
    true
}

/// Start the build loop for a project (R7). Resolves the `claude` path, starts
/// the sidecar if needed, and sends a `run_start` carrying the workspace cwd. The
/// loop's progress streams back as `run-*` events; it runs `/specloop:run-next`
/// once per iteration until a non-`CONTINUE` signal, an error, `files/STOP`, or a
/// limit stops it. Returns the claude path on error if it cannot be resolved.
#[tauri::command]
fn start_run(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    project: String,
) -> Result<(), String> {
    let claude_path = {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        let overrides = ToolOverrides {
            node: store.get_setting(NODE_SETTING).map_err(|e| e.to_string())?.unwrap_or_default(),
            claude: store.get_setting(CLAUDE_SETTING).map_err(|e| e.to_string())?.unwrap_or_default(),
        };
        resolve_checked_tools(state.inner(), &overrides)
            .map_err(|e| e.to_string())?
            .claude
    };

    ensure_supervisor(&app, &state)?;

    let env = Envelope::new(
        req_id(),
        Some(project.clone()),
        Message::RunStart(RunStartPayload {
            cwd: project,
            claude_path,
            ..Default::default()
        }),
    );
    let guard = state.supervisor.lock().map_err(|e| e.to_string())?;
    guard
        .as_ref()
        .ok_or("the agent sidecar is not running")?
        .send(&env)
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// Stop the running loop for a project after the current iteration (R7). Sends a
/// `run_stop` to the sidecar; the runner also honours `files/STOP` written
/// directly. A no-op if nothing is running or the sidecar has not started — the
/// run simply has nothing to stop.
#[tauri::command]
fn stop_run(state: tauri::State<'_, AppState>, project: String) -> Result<(), String> {
    let guard = state.supervisor.lock().map_err(|e| e.to_string())?;
    if let Some(sup) = guard.as_ref() {
        let env = Envelope::new(req_id(), Some(project), Message::RunStop);
        let _ = sup.send(&env);
    }
    Ok(())
}

/// Start an unblock session for a project (R9, prototype S7d). Resolves `claude`,
/// starts the sidecar if needed, and sends an `unblock_start` carrying the
/// workspace cwd. The session runs `/specloop:unblock` once; its questions stream
/// back as `run-question` events (answered via `answer_run`) and it bookends with
/// `run-started`/`run-ended` so the Implementation view treats it as a short run.
#[tauri::command]
fn start_unblock(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    project: String,
) -> Result<(), String> {
    let claude_path = {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        let overrides = ToolOverrides {
            node: store.get_setting(NODE_SETTING).map_err(|e| e.to_string())?.unwrap_or_default(),
            claude: store.get_setting(CLAUDE_SETTING).map_err(|e| e.to_string())?.unwrap_or_default(),
        };
        resolve_checked_tools(state.inner(), &overrides)
            .map_err(|e| e.to_string())?
            .claude
    };

    ensure_supervisor(&app, &state)?;

    let env = Envelope::new(
        req_id(),
        Some(project.clone()),
        Message::UnblockStart(ChatPayload {
            cwd: project,
            claude_path,
            ..Default::default()
        }),
    );
    let guard = state.supervisor.lock().map_err(|e| e.to_string())?;
    guard
        .as_ref()
        .ok_or("the agent sidecar is not running")?
        .send(&env)
        .map_err(|e| e.to_string())?;
    Ok(())
}

// --- Spec comments (R3) -----------------------------------------------------

/// Every comment on a project's spec (R3), oldest first. The frontend re-anchors
/// each by its quoted text against the current rendered spec and floats detached
/// ones to the top.
#[tauri::command]
fn list_comments(
    state: tauri::State<'_, AppState>,
    project: String,
) -> Result<Vec<comments::Comment>, String> {
    let store = state.store.lock().map_err(|e| e.to_string())?;
    comments::list(&store, &project).map_err(|e| e.to_string())
}

/// Add a comment anchored to a span of the project's spec and return it (with its
/// assigned id). The anchor fields (`quote`, `heading_path`, `offset`) come from
/// the frontend's text selection (`src/comments/anchor.ts`).
#[tauri::command]
fn add_comment(
    state: tauri::State<'_, AppState>,
    project: String,
    quote: String,
    heading_path: String,
    offset: i32,
    body: String,
) -> Result<comments::Comment, String> {
    let store = state.store.lock().map_err(|e| e.to_string())?;
    let now = now_iso8601();
    comments::add(&store, &project, &quote, &heading_path, offset, &body, &now)
        .map_err(|e| e.to_string())
}

/// Edit a comment's body. Returns the updated comment, or `None` if it was
/// already deleted (the frontend then drops it from the margin).
#[tauri::command]
fn update_comment(
    state: tauri::State<'_, AppState>,
    id: i32,
    body: String,
) -> Result<Option<comments::Comment>, String> {
    let store = state.store.lock().map_err(|e| e.to_string())?;
    comments::update_body(&store, id, &body).map_err(|e| e.to_string())
}

/// Delete a comment. Returns whether a row was removed.
#[tauri::command]
fn delete_comment(state: tauri::State<'_, AppState>, id: i32) -> Result<bool, String> {
    let store = state.store.lock().map_err(|e| e.to_string())?;
    comments::delete(&store, id).map_err(|e| e.to_string())
}

/// A short request/correlation id for an outgoing envelope. Monotonic per run;
/// uniqueness within a process is enough (the id only correlates a reply).
fn req_id() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static N: AtomicU64 = AtomicU64::new(1);
    format!("req-{}", N.fetch_add(1, Ordering::Relaxed))
}

/// The Claude plugin cache (`~/.claude/plugins/cache`), where `specloop-init`
/// is discovered. Falls back to an unlikely path if the home dir is unknown, so
/// discovery simply finds nothing rather than panicking.
fn plugin_cache_dir() -> PathBuf {
    let home = std::env::var("HOME")
        .ok()
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("/nonexistent"));
    home.join(".claude").join("plugins").join("cache")
}

/// Current time as an ISO-8601 string (seconds, UTC-less local wall clock is not
/// needed; we only use it to order the list). Uses the standard library so no
/// extra date dependency is pulled in.
fn now_iso8601() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    // Seconds-since-epoch sorts identically to wall-clock time and is enough to
    // order the registry; it is not shown to the user.
    format!("{secs}")
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let db_path = app.path().app_data_dir()?.join(DB_FILENAME);
            let store = Arc::new(Mutex::new(
                Store::open(&db_path).map_err(|e| Box::new(e) as Box<dyn std::error::Error>)?,
            ));

            // Watch every registered project for the app's lifetime (ADR-006), so
            // the project list's status lines stay live without a project being
            // open. Paths whose folders are gone are skipped (no watcher, but still
            // listed with an explanatory status).
            let mut watchers = WatcherSet::new();
            if let Ok(projects) = store.lock().map(|s| registry::list_projects(&s)) {
                if let Ok(projects) = projects {
                    let handle = app.handle().clone();
                    for p in &projects {
                        watch_project(&handle, &mut watchers, &p.path);
                    }
                }
            }

            // Ask the login shell for the tool paths once at startup and cache
            // the result (ADR-007). A failure here is not fatal: resolution
            // falls back to an empty query, and the settings panel shows a
            // missing-tool error the user can fix with an override.
            let shell_query = tools::query_login_shell().unwrap_or_default();

            app.manage(AppState {
                store,
                watchers: Mutex::new(watchers),
                shell_query,
                claude_versions: Mutex::new(HashMap::new()),
                supervisor: Mutex::new(None),
                pending: Arc::new(Mutex::new(HashMap::new())),
                run_seq: Arc::new(Mutex::new(HashMap::new())),
                sessions: Arc::new(crash::Sessions::default()),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_projects,
            open_project,
            remove_project,
            new_project,
            read_workspace,
            get_tool_settings,
            set_tool_settings,
            get_theme,
            set_theme,
            read_plan_chat,
            list_feed,
            send_plan_chat,
            cancel_plan_chat,
            answer_plan_chat,
            decide_plan_proposal,
            external_loop_holder,
            start_run,
            stop_run,
            answer_run,
            start_unblock,
            list_comments,
            add_comment,
            update_comment,
            delete_comment
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::time::Duration;

    #[test]
    fn sidecar_entry_prefers_the_bundled_resource() {
        let dir = std::env::temp_dir().join(format!("specloop-sidecar-res-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("sidecar")).unwrap();
        std::fs::write(dir.join(BUNDLED_SIDECAR), "// bundle").unwrap();
        assert_eq!(sidecar_entry(Some(dir.clone())), dir.join(BUNDLED_SIDECAR));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn sidecar_entry_falls_back_to_the_dev_build() {
        let missing = std::env::temp_dir().join("specloop-no-such-resource-dir");
        for resource_dir in [None, Some(missing)] {
            let entry = sidecar_entry(resource_dir);
            assert!(entry.ends_with("sidecar/dist/index.js"), "{entry:?}");
        }
    }

    /// Path to the shared fixture workspaces (../tests/fixtures/workspaces).
    fn fixtures_dir() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("tests")
            .join("fixtures")
            .join("workspaces")
    }

    #[test]
    fn the_five_fixture_workspaces_exist() {
        let base = fixtures_dir();
        for name in ["empty", "spec-only", "in-progress", "blocked", "done", "tasks-rich"] {
            assert!(
                base.join(name).join("tasks").join("progress.yaml").is_file(),
                "missing fixture workspace: {name}"
            );
        }
    }

    // --- Plan chat wiring (R2) ---------------------------------------------
    // These drive the real supervisor against the **fake sidecar** (design.md →
    // Validation layer 1) and exercise `apply_sidecar_message` — the Tauri-free
    // persistence + routing seam `on_sidecar_event` calls — so a full turn's
    // effect on the store is checked without a running app.

    pub(super) fn fake_sidecar() -> String {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("sidecar")
            .join("fake")
            .join("index.js")
            .to_string_lossy()
            .into_owned()
    }

    pub(super) fn scenario(name: &str) -> String {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("tests")
            .join("fixtures")
            .join("sidecar")
            .join(name)
            .to_string_lossy()
            .into_owned()
    }

    /// Absolute `node` path (PATH scan), for the same reason as the supervisor
    /// tests: a concurrent `tools::tests` case transiently rewrites the process
    /// PATH, so a bare-name spawn can race to ENOENT.
    pub(super) fn node_path() -> String {
        use std::sync::OnceLock;
        static NODE: OnceLock<String> = OnceLock::new();
        NODE.get_or_init(|| {
            for _ in 0..50 {
                let path = std::env::var("PATH").unwrap_or_default();
                for dir in std::env::split_paths(&path) {
                    let candidate = dir.join("node");
                    if candidate.is_file() {
                        return candidate.to_string_lossy().into_owned();
                    }
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            "node".to_string()
        })
        .clone()
    }

    /// AC: a user message plus the agent's reply round-trip through the sidecar;
    /// the assistant text and the SDK session id are persisted (survive restart),
    /// and the host passes the stored id back as `resume` on the next turn.
    #[test]
    fn a_plan_turn_persists_the_reply_and_session_id() {
        let store = Arc::new(Mutex::new(Store::open_in_memory().unwrap()));
        let pending = Arc::new(Mutex::new(HashMap::new()));
        let project = "/ws/plan-proj".to_string();

        // Persist the user turn, as send_plan_chat does.
        {
            let s = store.lock().unwrap();
            chat::append_message(&s, &project, ChatRole::User, "Add R12", "t0").unwrap();
        }

        // Wire the supervisor's callback to the Tauri-free seam.
        let store_cb = Arc::clone(&store);
        let pending_cb = Arc::clone(&pending);
        let run_seq_cb: Arc<Mutex<HashMap<String, i32>>> = Arc::new(Mutex::new(HashMap::new()));
        let done = Arc::new(Mutex::new(false));
        let done_cb = Arc::clone(&done);
        let config = SpawnConfig::new(node_path(), vec![fake_sidecar(), scenario("plan-chat.jsonl")]);
        let sup = Supervisor::start(config, move |event| {
            if let SupervisorEvent::Message(env) = event {
                if let Some(ev) = apply_sidecar_message(&store_cb, &pending_cb, &run_seq_cb, &crash::Sessions::default(), env) {
                    if matches!(ev, FrontendEvent::Done(_)) {
                        *done_cb.lock().unwrap() = true;
                    }
                }
            }
        });

        // Wait for `ready`, then send a chat; the fake replies with a delta + done.
        std::thread::sleep(Duration::from_millis(300));
        sup.send(&Envelope::new(
            req_id(),
            Some(project.clone()),
            Message::Chat(ChatPayload {
                text: "Add R12".to_string(),
                cwd: project.clone(),
                claude_path: "/usr/bin/claude".to_string(),
                resume: None,
            }),
        ))
        .unwrap();

        // Wait for the turn to finish.
        let start = std::time::Instant::now();
        while start.elapsed() < Duration::from_secs(10) {
            if *done.lock().unwrap() {
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(*done.lock().unwrap(), "turn did not finish");

        // The reply is persisted after the user message, and the session id is stored.
        let s = store.lock().unwrap();
        let log = chat::history(&s, &project).unwrap();
        assert_eq!(log.len(), 2, "user + assistant");
        assert_eq!(log[0].role, ChatRole::User);
        assert_eq!(log[1].role, ChatRole::Assistant);
        assert_eq!(log[1].text, "Drafting R12.");
        assert_eq!(chat::get_session(&s, &project).unwrap(), Some("sdk-sess-7".to_string()));
    }

    /// A session error ends the turn with an error event and leaves no partial
    /// assistant message; the pending accumulator is cleared.
    #[test]
    fn a_session_error_yields_an_error_event_and_no_assistant_message() {
        let store = Arc::new(Mutex::new(Store::open_in_memory().unwrap()));
        let pending = Arc::new(Mutex::new(HashMap::new()));
        let run_seq = Arc::new(Mutex::new(HashMap::new()));
        let project = "/ws/err".to_string();
        // A stray delta then an error for the same session.
        apply_sidecar_message(
            &store,
            &pending,
            &run_seq,
            &crash::Sessions::default(),
            Envelope::new(
                "r1",
                Some(project.clone()),
                Message::ChatDelta(protocol::ChatDeltaPayload { text: "partial".into() }),
            ),
        );
        let ev = apply_sidecar_message(
            &store,
            &pending,
            &run_seq,
            &crash::Sessions::default(),
            Envelope::new(
                "r1",
                Some(project.clone()),
                Message::Error(protocol::ErrorPayload { message: "claude failed".into() }),
            ),
        );
        assert!(matches!(ev, Some(FrontendEvent::Error(_))));
        let s = store.lock().unwrap();
        assert!(chat::history(&s, &project).unwrap().is_empty(), "no assistant message on error");
        assert!(pending.lock().unwrap().get(&project).is_none(), "accumulator cleared");
    }

    /// A `question` message becomes a `Question` frontend event carrying the
    /// turn's correlation id and the questions, and does not touch the chat log
    /// or the accumulator (the turn is still running).
    #[test]
    fn a_question_message_yields_a_question_event_carrying_the_id() {
        let store = Arc::new(Mutex::new(Store::open_in_memory().unwrap()));
        let pending = Arc::new(Mutex::new(HashMap::new()));
        let run_seq = Arc::new(Mutex::new(HashMap::new()));
        let project = "/ws/q".to_string();
        let ev = apply_sidecar_message(
            &store,
            &pending,
            &run_seq,
            &crash::Sessions::default(),
            Envelope::new(
                "turn-42",
                Some(project.clone()),
                Message::Question(protocol::QuestionPayload {
                    questions: vec![protocol::QuestionItem {
                        question: "Which approach?".into(),
                        header: "Approach".into(),
                        multi_select: false,
                        options: vec![protocol::QuestionOption {
                            label: "A".into(),
                            description: "".into(),
                        }],
                    }],
                }),
            ),
        );
        match ev {
            Some(FrontendEvent::Question(q)) => {
                assert_eq!(q.id, "turn-42");
                assert_eq!(q.project, project);
                assert_eq!(q.questions.len(), 1);
                assert_eq!(q.questions[0].question, "Which approach?");
            }
            other => panic!("expected a Question event, got {:?}", other.is_some()),
        }
        let s = store.lock().unwrap();
        assert!(chat::history(&s, &project).unwrap().is_empty(), "question does not persist a message");
    }

}

// --- Run control wiring (R7) -----------------------------------------------
// In its own module so `cargo test runs` selects the whole run lifecycle suite
// (the module path `runs::…` matches the filter), per the task's validation.
#[cfg(test)]
mod runs {
    use super::tests::{fake_sidecar, node_path, scenario};
    use super::*;
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    /// The loop runner's messages map to the run frontend events, carrying the
    /// project (the envelope `session`), iteration data and the end reason.
    #[test]
    fn run_messages_map_to_run_frontend_events() {
        let store = Arc::new(Mutex::new(Store::open_in_memory().unwrap()));
        let pending = Arc::new(Mutex::new(HashMap::new()));
        let run_seq = Arc::new(Mutex::new(HashMap::new()));
        let project = "/ws/run".to_string();

        let started = apply_sidecar_message(
            &store,
            &pending,
            &run_seq,
            &crash::Sessions::default(),
            Envelope::new("run-1", Some(project.clone()), Message::RunStarted),
        );
        assert!(matches!(started, Some(FrontendEvent::RunStarted(ref e)) if e.project == project));

        let begun = apply_sidecar_message(
            &store,
            &pending,
            &run_seq,
            &crash::Sessions::default(),
            Envelope::new(
                "run-1",
                Some(project.clone()),
                Message::IterationStarted(protocol::IterationStartedPayload { iteration: 3 }),
            ),
        );
        match begun {
            Some(FrontendEvent::RunIteration(i)) => {
                assert_eq!(i.iteration, 3);
                assert!(!i.ended);
                assert!(i.signal.is_none());
            }
            _ => panic!("expected a RunIteration (started) event"),
        }

        let finished = apply_sidecar_message(
            &store,
            &pending,
            &run_seq,
            &crash::Sessions::default(),
            Envelope::new(
                "run-1",
                Some(project.clone()),
                Message::IterationEnded(protocol::IterationEndedPayload {
                    iteration: 3,
                    signal: "CONTINUE".into(),
                    reason: "task 003 done".into(),
                    log_path: "files/logs/x-iter3.jsonl".into(),
                }),
            ),
        );
        match finished {
            Some(FrontendEvent::RunIteration(i)) => {
                assert!(i.ended);
                assert_eq!(i.signal.as_deref(), Some("CONTINUE"));
                assert_eq!(i.reason.as_deref(), Some("task 003 done"));
                assert_eq!(i.log_path.as_deref(), Some("files/logs/x-iter3.jsonl"));
            }
            _ => panic!("expected a RunIteration (ended) event"),
        }

        let ended = apply_sidecar_message(
            &store,
            &pending,
            &run_seq,
            &crash::Sessions::default(),
            Envelope::new(
                "run-1",
                Some(project.clone()),
                Message::RunEnded(protocol::RunEndedPayload { reason: "checkpoint 004".into() }),
            ),
        );
        match ended {
            Some(FrontendEvent::RunEnded(e)) => {
                assert_eq!(e.project, project);
                assert_eq!(e.reason.as_deref(), Some("checkpoint 004"));
            }
            _ => panic!("expected a RunEnded event"),
        }

        // A run leaves the chat log untouched (it is a separate subsystem).
        let s = store.lock().unwrap();
        assert!(chat::history(&s, &project).unwrap().is_empty());
    }

    /// A `feed` message (R8, ADR-004) persists a condensed entry under the run's
    /// sequence number (assigned on `run_started`) and yields a `RunFeed` event;
    /// the entry is then readable via `feed::list`, so it survives a restart.
    #[test]
    fn a_feed_message_persists_and_yields_a_run_feed_event() {
        let store = Arc::new(Mutex::new(Store::open_in_memory().unwrap()));
        let pending = Arc::new(Mutex::new(HashMap::new()));
        let run_seq = Arc::new(Mutex::new(HashMap::new()));
        let project = "/ws/feed".to_string();

        // run_started assigns this run its sequence number (1 for the first run).
        apply_sidecar_message(
            &store,
            &pending,
            &run_seq,
            &crash::Sessions::default(),
            Envelope::new("run-1", Some(project.clone()), Message::RunStarted),
        );

        let ev = apply_sidecar_message(
            &store,
            &pending,
            &run_seq,
            &crash::Sessions::default(),
            Envelope::new(
                "run-1",
                Some(project.clone()),
                Message::Feed(protocol::FeedPayload {
                    iteration: 1,
                    task: "010".into(),
                    kind: "validator".into(),
                    text: "Validator: PASS".into(),
                    detail: Some("VERDICT: PASS".into()),
                }),
            ),
        );
        match ev {
            Some(FrontendEvent::RunFeed(f)) => {
                assert_eq!(f.project, project);
                assert_eq!(f.entry.run_seq, 1);
                assert_eq!(f.entry.task, "010");
                assert_eq!(f.entry.text, "Validator: PASS");
                assert_eq!(f.entry.detail.as_deref(), Some("VERDICT: PASS"));
            }
            _ => panic!("expected a RunFeed event"),
        }

        // The entry is persisted (R8: the feed survives a restart).
        let s = store.lock().unwrap();
        let entries = feed::list(&s, &project).unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].kind, "validator");
    }

    /// AC (R7): starting a run drives the loop through the sidecar and the whole
    /// `run_started → iteration_* → run_ended` sequence reaches the host, mapped
    /// to run frontend events scoped to the project. Drives the real supervisor
    /// against the fake sidecar replaying `run-loop.jsonl`.
    #[test]
    fn a_run_streams_its_lifecycle_events_through_the_sidecar() {
        let store = Arc::new(Mutex::new(Store::open_in_memory().unwrap()));
        let pending = Arc::new(Mutex::new(HashMap::new()));
        let project = "/ws/run-proj".to_string();

        let events: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
        let store_cb = Arc::clone(&store);
        let pending_cb = Arc::clone(&pending);
        let run_seq_cb: Arc<Mutex<HashMap<String, i32>>> = Arc::new(Mutex::new(HashMap::new()));
        let events_cb = Arc::clone(&events);
        let config = SpawnConfig::new(node_path(), vec![fake_sidecar(), scenario("run-loop.jsonl")]);
        let sup = Supervisor::start(config, move |event| {
            if let SupervisorEvent::Message(env) = event {
                if let Some(ev) = apply_sidecar_message(&store_cb, &pending_cb, &run_seq_cb, &crash::Sessions::default(), env) {
                    let tag = match ev {
                        FrontendEvent::RunStarted(_) => "started".to_string(),
                        FrontendEvent::RunIteration(i) => {
                            if i.ended {
                                format!("iter-end:{}:{}", i.iteration, i.signal.unwrap_or_default())
                            } else {
                                format!("iter-start:{}", i.iteration)
                            }
                        }
                        FrontendEvent::RunEnded(e) => format!("ended:{}", e.reason.unwrap_or_default()),
                        _ => "other".to_string(),
                    };
                    events_cb.lock().unwrap().push(tag);
                }
            }
        });

        // Wait for `ready`, then start the run; the fake replays the sequence.
        std::thread::sleep(Duration::from_millis(300));
        sup.send(&Envelope::new(
            req_id(),
            Some(project.clone()),
            Message::RunStart(RunStartPayload {
                cwd: project.clone(),
                claude_path: "/usr/bin/claude".to_string(),
                ..Default::default()
            }),
        ))
        .unwrap();

        // Wait until the run ends.
        let start = std::time::Instant::now();
        while start.elapsed() < Duration::from_secs(10) {
            if events.lock().unwrap().iter().any(|e| e.starts_with("ended:")) {
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }

        let seen = events.lock().unwrap().clone();
        assert_eq!(
            seen,
            vec![
                "started".to_string(),
                "iter-start:1".to_string(),
                "iter-end:1:CONTINUE".to_string(),
                "iter-start:2".to_string(),
                "iter-end:2:CHECKPOINT".to_string(),
                "ended:checkpoint 002: run /specloop:design-review".to_string(),
            ],
            "the full run lifecycle reached the host in order"
        );
    }

    /// AC (ADR-014): the sidecar crashes mid-run (fake `run-crash.jsonl`: takes
    /// the lock, reports its claude process, exits 1). The frontend gets
    /// `run-ended` with the crash reason naming the iteration log, the in-flight
    /// plan turn fails, the run's claude process is killed, and the stale
    /// `files/loop.pid` is gone so Start/Resume is enabled again.
    #[test]
    fn a_sidecar_crash_mid_run_ends_the_run_with_an_error() {
        let dir = std::env::temp_dir().join(format!("specloop-crash-run-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("files")).unwrap();
        let project = dir.to_string_lossy().into_owned();

        let store = Arc::new(Mutex::new(Store::open_in_memory().unwrap()));
        let pending = Arc::new(Mutex::new(HashMap::new()));
        let run_seq: Arc<Mutex<HashMap<String, i32>>> = Arc::new(Mutex::new(HashMap::new()));
        let sessions = Arc::new(crash::Sessions::default());
        let events: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
        let killed: Arc<Mutex<Vec<u32>>> = Arc::new(Mutex::new(Vec::new()));

        let (store_cb, pending_cb, run_seq_cb, sessions_cb, events_cb, killed_cb) = (
            Arc::clone(&store),
            Arc::clone(&pending),
            Arc::clone(&run_seq),
            Arc::clone(&sessions),
            Arc::clone(&events),
            Arc::clone(&killed),
        );
        let config = SpawnConfig::new(node_path(), vec![fake_sidecar(), scenario("run-crash.jsonl")]);
        let sup = Supervisor::start(config, move |event| {
            let kill = |pid: u32| killed_cb.lock().unwrap().push(pid);
            for ev in handle_supervisor_event(&store_cb, &pending_cb, &run_seq_cb, &sessions_cb, event, &kill) {
                let tag = match ev {
                    FrontendEvent::Delta(d) => format!("chat-delta:{}", d.text),
                    FrontendEvent::Error(e) => format!("chat-error:{}", e.message.unwrap_or_default()),
                    FrontendEvent::RunStarted(_) => "started".to_string(),
                    FrontendEvent::RunIteration(i) => format!("iter-start:{}", i.iteration),
                    FrontendEvent::RunEnded(e) => format!("ended:{}", e.reason.unwrap_or_default()),
                    _ => "other".to_string(),
                };
                events_cb.lock().unwrap().push(tag);
            }
        });
        let wait_for = |pred: &dyn Fn(&[String]) -> bool| {
            let start = std::time::Instant::now();
            while start.elapsed() < Duration::from_secs(10) {
                if pred(&events.lock().unwrap()) {
                    return true;
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            false
        };

        // A plan turn starts streaming (tracked as send_plan_chat does) …
        std::thread::sleep(Duration::from_millis(300));
        sessions.chat_started(&project);
        sup.send(&Envelope::new(
            req_id(),
            Some(project.clone()),
            Message::Chat(ChatPayload { text: "hi".into(), cwd: project.clone(), ..Default::default() }),
        ))
        .unwrap();
        assert!(wait_for(&|e| e.iter().any(|t| t.starts_with("chat-delta"))), "the turn streams");

        // … then a run starts and the sidecar crashes under it.
        sup.send(&Envelope::new(
            req_id(),
            Some(project.clone()),
            Message::RunStart(RunStartPayload {
                cwd: project.clone(),
                claude_path: "/usr/bin/claude".to_string(),
                ..Default::default()
            }),
        ))
        .unwrap();
        assert!(wait_for(&|e| e.iter().any(|t| t.starts_with("ended:"))), "the run ends");

        let seen = events.lock().unwrap().clone();
        assert_eq!(
            seen,
            vec![
                "chat-delta:thinking".to_string(),
                "started".to_string(),
                "iter-start:1".to_string(),
                format!("chat-error:{} — the turn was lost. Send it again.", crash::CRASH_REASON),
                "ended:Agent process crashed — see files/logs/20261206-101000-iter1.jsonl".to_string(),
            ]
        );
        assert_eq!(*killed.lock().unwrap(), vec![987654], "the run's claude process is killed");
        assert!(!dir.join("files/loop.pid").exists(), "the dead sidecar's lock is removed");
        assert_eq!(external_loop_holder(project.clone()), None, "Start/Resume is not held back");

        drop(sup);
        std::fs::remove_dir_all(&dir).ok();
    }

    /// `external_loop_holder` reads a live PID from `files/loop.pid` (a CLI loop)
    /// and ignores a stale one. Uses the current process (always alive) and an
    /// unused high PID (assumed gone) over a temp workspace.
    #[test]
    fn external_loop_holder_reports_a_live_lock_and_ignores_a_stale_one() {
        let dir = std::env::temp_dir().join(format!("specloop-lock-{}", std::process::id()));
        let files = dir.join("files");
        std::fs::create_dir_all(&files).unwrap();
        let pid_file = files.join("loop.pid");
        let path = dir.to_string_lossy().into_owned();

        // No lock file yet → no holder.
        assert_eq!(external_loop_holder(path.clone()), None);

        // A live PID (ours) → reported as the holder.
        let me = std::process::id();
        std::fs::write(&pid_file, me.to_string()).unwrap();
        assert_eq!(external_loop_holder(path.clone()), Some(me));

        // A stale PID (very unlikely to be alive) → ignored.
        std::fs::write(&pid_file, "999999").unwrap();
        assert_eq!(external_loop_holder(path.clone()), None);

        std::fs::remove_dir_all(&dir).ok();
    }
}
