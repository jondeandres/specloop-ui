pub mod chat;
pub mod comments;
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
use protocol::{AnswerPayload, ChatPayload, Envelope, Message, ProposalDecisionPayload};
use registry::{ProjectEntry, Store};
use supervisor::{SpawnConfig, Supervisor, SupervisorEvent};
use theme::{Theme, THEME_SETTING};
use tools::{ShellQuery, ToolOverrides, ToolSettings, CLAUDE_SETTING, NODE_SETTING};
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
    /// The one agent sidecar (ADR-008), started lazily on the first plan turn.
    supervisor: Mutex<Option<Supervisor>>,
    /// Per-session accumulator of the assistant's streamed text, so the full
    /// reply is persisted once on `chat_done`. Keyed by session id (= project
    /// path). Shared with the supervisor callback.
    pending: Arc<Mutex<HashMap<String, String>>>,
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
    let result = tools::resolve(&overrides, &state.shell_query);
    Ok(ToolSettings::from_resolution(overrides, result))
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

/// The sidecar entry script. `SPECLOOP_SIDECAR_ENTRY` wins (the smoke test / a
/// bundled layout); otherwise the built `sidecar/dist/index.js` beside the repo
/// (dev layout, relative to this crate).
fn sidecar_entry() -> PathBuf {
    if let Ok(path) = std::env::var(SIDECAR_ENTRY_ENV) {
        return PathBuf::from(path);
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
    let config = SpawnConfig::new(node, vec![sidecar_entry().to_string_lossy().into_owned()]);

    let app = app.clone();
    let store = Arc::clone(&state.store);
    let pending = Arc::clone(&state.pending);
    let supervisor = Supervisor::start(config, move |event| {
        on_sidecar_event(&app, &store, &pending, event);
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
}

/// Apply one decoded sidecar message to the store and accumulator and return the
/// frontend event to emit (if any). Pure wrt Tauri: the caller emits. A
/// message's `session` is the project path; a sessionless message (connection
/// `ready`/`error`) yields nothing. Runs on the supervisor's reader thread.
fn apply_sidecar_message(
    store: &Arc<Mutex<Store>>,
    pending: &Arc<Mutex<HashMap<String, String>>>,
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
            Some(FrontendEvent::Error(PlanChatEnd {
                project,
                message: Some(p.message),
            }))
        }
        // Host→sidecar messages never arrive here; `ready` needs no action.
        // The loop runner's events (`run_*`, `iteration_*`) are produced by the
        // sidecar (task 026) and wired to the frontend by run control (task 027);
        // this chat-side handler ignores them.
        Message::Ready(_)
        | Message::Chat(_)
        | Message::Cancel
        | Message::Answer(_)
        | Message::ProposalDecision(_)
        | Message::RunStart(_)
        | Message::RunStop
        | Message::RunStarted
        | Message::IterationStarted(_)
        | Message::IterationEnded(_)
        | Message::RunWaiting(_)
        | Message::RunEnded(_) => None,
    }
}

/// Forward one supervisor event to the frontend and persist finished turns. Runs
/// on the supervisor's reader thread.
fn on_sidecar_event(
    app: &tauri::AppHandle,
    store: &Arc<Mutex<Store>>,
    pending: &Arc<Mutex<HashMap<String, String>>>,
    event: SupervisorEvent,
) {
    let env = match event {
        SupervisorEvent::Message(env) => env,
        // A restart is internal; the UI learns of trouble from an error turn.
        SupervisorEvent::Exited { .. } => return,
    };
    match apply_sidecar_message(store, pending, env) {
        Some(FrontendEvent::Delta(p)) => {
            let _ = app.emit(PLAN_CHAT_DELTA, p);
        }
        Some(FrontendEvent::Done(p)) => {
            let _ = app.emit(PLAN_CHAT_DONE, p);
        }
        Some(FrontendEvent::Question(p)) => {
            let _ = app.emit(PLAN_CHAT_QUESTION, p);
        }
        Some(FrontendEvent::Proposal(p)) => {
            let _ = app.emit(PLAN_CHAT_PROPOSAL, p);
        }
        Some(FrontendEvent::Error(p)) => {
            let _ = app.emit(PLAN_CHAT_ERROR, p);
        }
        None => {}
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
        let claude_path = tools::resolve(&overrides, &state.shell_query)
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
            cwd: project,
            claude_path,
            resume,
        }),
    );
    let guard = state.supervisor.lock().map_err(|e| e.to_string())?;
    guard
        .as_ref()
        .ok_or("the agent sidecar is not running")?
        .send(&env)
        .map_err(|e| e.to_string())?;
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
                supervisor: Mutex::new(None),
                pending: Arc::new(Mutex::new(HashMap::new())),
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
            send_plan_chat,
            cancel_plan_chat,
            answer_plan_chat,
            decide_plan_proposal,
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

    fn fake_sidecar() -> String {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("sidecar")
            .join("fake")
            .join("index.js")
            .to_string_lossy()
            .into_owned()
    }

    fn scenario(name: &str) -> String {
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
    fn node_path() -> String {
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
        let done = Arc::new(Mutex::new(false));
        let done_cb = Arc::clone(&done);
        let config = SpawnConfig::new(node_path(), vec![fake_sidecar(), scenario("plan-chat.jsonl")]);
        let sup = Supervisor::start(config, move |event| {
            if let SupervisorEvent::Message(env) = event {
                if let Some(ev) = apply_sidecar_message(&store_cb, &pending_cb, env) {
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
        let project = "/ws/err".to_string();
        // A stray delta then an error for the same session.
        apply_sidecar_message(
            &store,
            &pending,
            Envelope::new(
                "r1",
                Some(project.clone()),
                Message::ChatDelta(protocol::ChatDeltaPayload { text: "partial".into() }),
            ),
        );
        let ev = apply_sidecar_message(
            &store,
            &pending,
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
        let project = "/ws/q".to_string();
        let ev = apply_sidecar_message(
            &store,
            &pending,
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
