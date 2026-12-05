pub mod registry;
pub mod workspace;

use std::sync::Mutex;

use tauri::Manager;

use registry::{ProjectEntry, Store};

/// App data dir filename for the SQLite store (ADR-005).
const DB_FILENAME: &str = "app.db";

/// The store behind a mutex: rusqlite's `Connection` is not `Sync`, and the
/// registry commands are short, serial operations.
struct AppState {
    store: Mutex<Store>,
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
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_projects,
            open_project,
            remove_project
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
        for name in ["empty", "spec-only", "in-progress", "blocked", "done"] {
            assert!(
                base.join(name).join("tasks").join("progress.yaml").is_file(),
                "missing fixture workspace: {name}"
            );
        }
    }
}
