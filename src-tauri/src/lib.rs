pub mod init;
pub mod registry;
pub mod watcher;
pub mod workspace;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;

use tauri::{Emitter, Manager};

use registry::{ProjectEntry, Store};
use watcher::WorkspaceWatcher;

/// App data dir filename for the SQLite store (ADR-005).
const DB_FILENAME: &str = "app.db";

/// Event the backend emits when a watched workspace changes on disk (R11). The
/// frontend listens for this and refetches the affected views. The payload is
/// the workspace path so a listener can match its own project.
const WORKSPACE_CHANGED: &str = "workspace-changed";

/// The store behind a mutex: rusqlite's `Connection` is not `Sync`, and the
/// registry commands are short, serial operations. `watchers` keeps one live FS
/// watcher per watched workspace path; dropping an entry releases its watch.
struct AppState {
    store: Mutex<Store>,
    watchers: Mutex<HashMap<String, WorkspaceWatcher>>,
}

#[tauri::command]
fn list_projects(state: tauri::State<'_, AppState>) -> Result<Vec<ProjectEntry>, String> {
    let store = state.store.lock().map_err(|e| e.to_string())?;
    registry::list_projects(&store).map_err(|e| e.to_string())
}

#[tauri::command]
fn open_project(
    state: tauri::State<'_, AppState>,
    path: String,
    name: String,
) -> Result<ProjectEntry, String> {
    let store = state.store.lock().map_err(|e| e.to_string())?;
    let now = now_iso8601();
    registry::open_project(&store, &path, &name, &now).map_err(|e| e.to_string())
}

#[tauri::command]
fn remove_project(state: tauri::State<'_, AppState>, path: String) -> Result<bool, String> {
    let store = state.store.lock().map_err(|e| e.to_string())?;
    registry::remove_project(&store, &path).map_err(|e| e.to_string())
}

/// Create a new project: scaffold the folder with the plugin's `specloop-init`,
/// then add it to the registry and return its entry. The init binary is the one
/// found newest in the Claude plugin cache, or the path in `SPECLOOP_INIT_BIN`
/// if set (the settings override seam; a full settings UI comes later).
#[tauri::command]
fn new_project(
    state: tauri::State<'_, AppState>,
    path: String,
    name: String,
) -> Result<ProjectEntry, String> {
    let override_path = std::env::var("SPECLOOP_INIT_BIN").ok();
    let init_bin = init::resolve_init(override_path.as_deref(), &plugin_cache_dir())
        .map_err(|e| e.to_string())?;
    init::new_project(&init_bin, &path).map_err(|e| e.to_string())?;

    let store = state.store.lock().map_err(|e| e.to_string())?;
    let now = now_iso8601();
    registry::open_project(&store, &path, &name, &now).map_err(|e| e.to_string())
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

/// Start watching the workspace at `path` for changes (R11). While watching, the
/// backend emits a `workspace-changed` event (payload: the path) at most once per
/// debounce window whenever `docs/`, `tasks/` or `files/.loop-signal` change, so
/// the open views refetch without a reload. Calling it again for the same path
/// replaces the existing watcher. Errors (e.g. the folder is not readable) surface
/// as `Err(String)`.
#[tauri::command]
fn start_watching(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    path: String,
) -> Result<(), String> {
    let app = app.clone();
    let event_path = path.clone();
    let watcher = WorkspaceWatcher::start(std::path::Path::new(&path), move || {
        // A watch change: tell the frontend which workspace moved.
        let _ = app.emit(WORKSPACE_CHANGED, event_path.clone());
    })
    .map_err(|e| e.to_string())?;

    let mut watchers = state.watchers.lock().map_err(|e| e.to_string())?;
    // Replacing drops the previous watcher, releasing its watch.
    watchers.insert(path, watcher);
    Ok(())
}

/// Stop watching the workspace at `path` (R11): called when a project is closed
/// or removed. Dropping the stored watcher releases the underlying FS watch. A
/// no-op if the path was not being watched.
#[tauri::command]
fn stop_watching(state: tauri::State<'_, AppState>, path: String) -> Result<(), String> {
    let mut watchers = state.watchers.lock().map_err(|e| e.to_string())?;
    watchers.remove(&path); // drop releases the watch
    Ok(())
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
            let store = Store::open(&db_path)
                .map_err(|e| Box::new(e) as Box<dyn std::error::Error>)?;
            app.manage(AppState {
                store: Mutex::new(store),
                watchers: Mutex::new(HashMap::new()),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_projects,
            open_project,
            remove_project,
            new_project,
            read_workspace,
            start_watching,
            stop_watching
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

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
}
