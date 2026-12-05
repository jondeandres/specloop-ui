//! Project registry and SQLite store (design.md → Rust backend → Project
//! registry, Store; ADR-005).
//!
//! The store is a single SQLite database (`projects` table) in the app data dir.
//! The registry adds/opens/removes/lists projects; each listed project carries a
//! one-line status computed from the workspace reader (done/total + loop state).
//! "New project" (plugin init) is a later task; this module only tracks folders
//! that are already Specloop workspaces.
//!
//! `ProjectEntry` carries `#[ts(export)]` so `cargo test` regenerates the
//! TypeScript binding under `src/ipc/types/`.

use std::path::Path;

use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::workspace::{read_workspace, LoopSignal};

/// Current schema version. Bump and add a migration step when the schema changes.
/// v2 adds the `settings` key/value table (tool-path overrides, ADR-007).
/// v3 adds the plan-chat tables (`chat_messages`, `chat_sessions`), R2.
/// v4 adds the `comments` table (spec comments), R3.
const SCHEMA_VERSION: i64 = 5;

/// One project in the registry, with the one-line status the list screen shows.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ProjectEntry {
    /// Absolute path to the workspace folder. Unique; identifies the project.
    pub path: String,
    /// Display name chosen when the project was added.
    pub name: String,
    /// Tasks done.
    pub done: u32,
    /// Total tasks (excluding `obsolete`).
    pub total: u32,
    /// Loop state from `tasks/progress.yaml`, if any.
    pub loop_signal: Option<LoopSignal>,
    /// Ready-to-render one-line status, e.g. `"3/24 done · CONTINUE"`.
    pub status_line: String,
}

/// Errors the registry surfaces to the UI. `NotAWorkspace` is the one the "open"
/// flow shows as a clear message.
#[derive(Debug)]
pub enum RegistryError {
    /// The chosen folder is not a Specloop workspace (no `docs/` or `tasks/`).
    NotAWorkspace(String),
    /// A filesystem error while reading the workspace.
    Io(std::io::Error),
    /// A store (SQLite) error.
    Db(rusqlite::Error),
}

impl std::fmt::Display for RegistryError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            RegistryError::NotAWorkspace(path) => write!(
                f,
                "\"{path}\" is not a Specloop workspace: it has no docs/ or tasks/ folder"
            ),
            RegistryError::Io(e) => write!(f, "could not read the folder: {e}"),
            RegistryError::Db(e) => write!(f, "project store error: {e}"),
        }
    }
}

impl std::error::Error for RegistryError {}

impl From<std::io::Error> for RegistryError {
    fn from(e: std::io::Error) -> Self {
        RegistryError::Io(e)
    }
}

impl From<rusqlite::Error> for RegistryError {
    fn from(e: rusqlite::Error) -> Self {
        RegistryError::Db(e)
    }
}

/// The SQLite-backed project store. Holds nothing but the open connection; all
/// state lives in the database so the registry survives restarts.
pub struct Store {
    conn: Connection,
}

impl Store {
    /// Open (creating if needed) the store at `db_path` and run migrations.
    pub fn open(db_path: &Path) -> Result<Self, RegistryError> {
        if let Some(parent) = db_path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let conn = Connection::open(db_path)?;
        let store = Store { conn };
        store.migrate()?;
        Ok(store)
    }

    /// Open an in-memory store (tests).
    #[cfg(test)]
    pub fn open_in_memory() -> Result<Self, RegistryError> {
        let conn = Connection::open_in_memory()?;
        let store = Store { conn };
        store.migrate()?;
        Ok(store)
    }

    /// Apply schema migrations using SQLite's `user_version`. Idempotent: a store
    /// already at `SCHEMA_VERSION` is left untouched, so reopening is cheap.
    fn migrate(&self) -> Result<(), RegistryError> {
        let version: i64 =
            self.conn
                .query_row("PRAGMA user_version", [], |row| row.get(0))?;
        if version < 1 {
            self.conn.execute(
                "CREATE TABLE projects (
                    path     TEXT PRIMARY KEY NOT NULL,
                    name     TEXT NOT NULL,
                    added_at TEXT NOT NULL
                )",
                [],
            )?;
        }
        if version < 2 {
            // Settings key/value store (tool-path overrides, ADR-007). Added
            // without touching `projects`, so upgrading a v1 DB keeps its rows.
            self.conn.execute(
                "CREATE TABLE settings (
                    key   TEXT PRIMARY KEY NOT NULL,
                    value TEXT NOT NULL
                )",
                [],
            )?;
        }
        if version < 3 {
            // Plan chat (R2): one ordered message log per project and the stored
            // SDK session id used to resume the agent. Keyed by project path, so
            // the history and the agent's context survive a restart. Added
            // without touching earlier tables, so an upgrade keeps its rows.
            self.conn.execute(
                "CREATE TABLE chat_messages (
                    id      INTEGER PRIMARY KEY AUTOINCREMENT,
                    project TEXT NOT NULL,
                    role    TEXT NOT NULL,
                    text    TEXT NOT NULL,
                    at      TEXT NOT NULL
                )",
                [],
            )?;
            self.conn.execute(
                "CREATE TABLE chat_sessions (
                    project    TEXT PRIMARY KEY NOT NULL,
                    session_id TEXT NOT NULL
                )",
                [],
            )?;
        }
        if version < 4 {
            // Spec comments (R3): one row per comment, keyed by project path, with
            // its anchor (quote + heading + offset) and body. Added without
            // touching earlier tables, so an upgrade keeps its rows.
            self.conn.execute(
                "CREATE TABLE comments (
                    id           INTEGER PRIMARY KEY AUTOINCREMENT,
                    project      TEXT NOT NULL,
                    quote        TEXT NOT NULL,
                    heading_path TEXT NOT NULL,
                    offset       INTEGER NOT NULL,
                    body         TEXT NOT NULL,
                    at           TEXT NOT NULL
                )",
                [],
            )?;
        }
        if version < 5 {
            // Activity feed (R8, ADR-004): one row per condensed feed entry,
            // keyed by project path, in insertion order. `run_seq` separates
            // runs so the feed can show runs distinctly; `iteration` and `task`
            // group entries. Added without touching earlier tables, so an
            // upgrade keeps its rows (the feed survives an app restart).
            self.conn.execute(
                "CREATE TABLE feed_entries (
                    id        INTEGER PRIMARY KEY AUTOINCREMENT,
                    project   TEXT NOT NULL,
                    run_seq   INTEGER NOT NULL,
                    iteration INTEGER NOT NULL,
                    task      TEXT NOT NULL,
                    kind      TEXT NOT NULL,
                    text      TEXT NOT NULL,
                    detail    TEXT,
                    at        TEXT NOT NULL
                )",
                [],
            )?;
        }
        // `user_version` only takes a literal, not a bound parameter.
        self.conn
            .execute_batch(&format!("PRAGMA user_version = {SCHEMA_VERSION}"))?;
        Ok(())
    }

    /// The underlying connection, for sibling modules that own their own tables
    /// (e.g. the plan-chat store in `chat.rs`). Short, serial operations behind
    /// the same `AppState` mutex as the registry commands.
    pub(crate) fn conn(&self) -> &Connection {
        &self.conn
    }

    /// Read a setting, or `None` if unset. Used for the tool-path overrides.
    pub fn get_setting(&self, key: &str) -> Result<Option<String>, RegistryError> {
        let value = self
            .conn
            .query_row("SELECT value FROM settings WHERE key = ?1", [key], |row| {
                row.get::<_, String>(0)
            })
            .map(Some)
            .or_else(|e| match e {
                rusqlite::Error::QueryReturnedNoRows => Ok(None),
                other => Err(other),
            })?;
        Ok(value)
    }

    /// Set (or clear, with an empty value) a setting.
    pub fn set_setting(&self, key: &str, value: &str) -> Result<(), RegistryError> {
        self.conn.execute(
            "INSERT INTO settings (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (key, value),
        )?;
        Ok(())
    }

    /// Insert or replace a project row. `added_at` is only set on first insert.
    fn upsert(&self, path: &str, name: &str, added_at: &str) -> Result<(), RegistryError> {
        self.conn.execute(
            "INSERT INTO projects (path, name, added_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(path) DO UPDATE SET name = excluded.name",
            (path, name, added_at),
        )?;
        Ok(())
    }

    /// Delete a project row. Removes only the registry entry — never any files.
    /// Returns true if a row was removed.
    fn delete(&self, path: &str) -> Result<bool, RegistryError> {
        let n = self
            .conn
            .execute("DELETE FROM projects WHERE path = ?1", [path])?;
        Ok(n > 0)
    }

    /// All project rows as (path, name), newest-added last.
    fn rows(&self) -> Result<Vec<(String, String)>, RegistryError> {
        let mut stmt = self
            .conn
            .prepare("SELECT path, name FROM projects ORDER BY added_at, path")?;
        let rows = stmt
            .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }
}

/// Build the one-line status for a project at `path` by reading its workspace.
/// A folder that is no longer a workspace (e.g. deleted after being added) still
/// lists, with an explanatory status rather than failing the whole list.
fn status_for(path: &str) -> (u32, u32, Option<LoopSignal>, String) {
    match read_workspace(Path::new(path)) {
        Ok(ws) if ws.is_workspace => {
            let done = ws.summary.done;
            let total = ws.summary.total;
            let signal = ws.summary.last_signal.clone();
            let line = match &signal {
                Some(s) => format!("{done}/{total} done · {}", signal_label(s)),
                None => format!("{done}/{total} done"),
            };
            (done, total, signal, line)
        }
        Ok(_) => (0, 0, None, "folder is no longer a workspace".to_string()),
        Err(_) => (0, 0, None, "could not read folder".to_string()),
    }
}

/// Screaming-snake label for a loop signal, matching what the signal file uses.
fn signal_label(signal: &LoopSignal) -> &'static str {
    match signal {
        LoopSignal::Continue => "CONTINUE",
        LoopSignal::Checkpoint => "CHECKPOINT",
        LoopSignal::Blocked => "BLOCKED",
        LoopSignal::NeedsHuman => "NEEDS_HUMAN",
        LoopSignal::Done => "DONE",
        LoopSignal::Other => "UNKNOWN",
    }
}

/// Turn a stored (path, name) into a `ProjectEntry` with a fresh status line.
fn entry_for(path: String, name: String) -> ProjectEntry {
    let (done, total, loop_signal, status_line) = status_for(&path);
    ProjectEntry {
        path,
        name,
        done,
        total,
        loop_signal,
        status_line,
    }
}

/// List every project in the store, each with a freshly computed status line.
pub fn list_projects(store: &Store) -> Result<Vec<ProjectEntry>, RegistryError> {
    Ok(store
        .rows()?
        .into_iter()
        .map(|(path, name)| entry_for(path, name))
        .collect())
}

/// Open (add) a project: validate it is a Specloop workspace, then record it and
/// return its entry. A non-workspace folder is rejected and nothing is stored.
/// `now` is the ISO-8601 timestamp to record as `added_at` (the caller supplies
/// it so this stays pure and testable).
pub fn open_project(
    store: &Store,
    path: &str,
    name: &str,
    now: &str,
) -> Result<ProjectEntry, RegistryError> {
    let ws = read_workspace(Path::new(path))?;
    if !ws.is_workspace {
        return Err(RegistryError::NotAWorkspace(path.to_string()));
    }
    store.upsert(path, name, now)?;
    Ok(entry_for(path.to_string(), name.to_string()))
}

/// Remove a project from the registry. Deletes only the row; leaves all files in
/// place. Returns true if the project was present.
pub fn remove_project(store: &Store, path: &str) -> Result<bool, RegistryError> {
    store.delete(path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn fixtures_dir() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("tests")
            .join("fixtures")
            .join("workspaces")
    }

    fn fixture(name: &str) -> String {
        fixtures_dir().join(name).to_string_lossy().into_owned()
    }

    #[test]
    fn open_adds_a_workspace_with_name_path_and_status() {
        let store = Store::open_in_memory().unwrap();
        let entry = open_project(
            &store,
            &fixture("in-progress"),
            "In Progress",
            "2026-12-05T10:00",
        )
        .unwrap();

        assert_eq!(entry.name, "In Progress");
        assert_eq!(entry.path, fixture("in-progress"));
        assert_eq!(entry.done, 1);
        assert_eq!(entry.total, 2);
        assert_eq!(entry.loop_signal, Some(LoopSignal::Continue));
        assert_eq!(entry.status_line, "1/2 done · CONTINUE");
    }

    #[test]
    fn opening_a_non_workspace_is_rejected_and_adds_nothing() {
        let store = Store::open_in_memory().unwrap();
        // The repo root fixtures dir itself is not a workspace folder.
        let dir = std::env::temp_dir();
        let err = open_project(&store, &dir.to_string_lossy(), "Nope", "2026-12-05T10:00")
            .expect_err("a non-workspace must be rejected");
        match &err {
            RegistryError::NotAWorkspace(p) => assert_eq!(p, &dir.to_string_lossy().to_string()),
            other => panic!("expected NotAWorkspace, got {other:?}"),
        }
        // A clear message mentioning the missing folders.
        assert!(err.to_string().contains("not a Specloop workspace"));
        assert!(list_projects(&store).unwrap().is_empty(), "nothing stored");
    }

    #[test]
    fn remove_deletes_only_the_registry_entry() {
        let store = Store::open_in_memory().unwrap();
        let path = fixture("done");
        open_project(&store, &path, "Done", "2026-12-05T10:00").unwrap();
        assert_eq!(list_projects(&store).unwrap().len(), 1);

        let removed = remove_project(&store, &path).unwrap();
        assert!(removed);
        assert!(list_projects(&store).unwrap().is_empty());

        // The workspace files are untouched: the reader still finds it.
        let ws = read_workspace(Path::new(&path)).unwrap();
        assert!(ws.is_workspace);

        // Removing again is a no-op (false), not an error.
        assert!(!remove_project(&store, &path).unwrap());
    }

    #[test]
    fn list_survives_reopening_the_database() {
        let dir = std::env::temp_dir().join(format!(
            "specloop-registry-test-{}-{}",
            std::process::id(),
            line!()
        ));
        let db = dir.join("app.db");
        let _ = std::fs::remove_dir_all(&dir);

        {
            let store = Store::open(&db).unwrap();
            open_project(&store, &fixture("empty"), "Empty", "2026-12-05T10:00").unwrap();
            open_project(&store, &fixture("done"), "Done", "2026-12-05T11:00").unwrap();
        } // store dropped: connection closed.

        // Reopen the same file: both projects are still there, in added order.
        let store = Store::open(&db).unwrap();
        let projects = list_projects(&store).unwrap();
        assert_eq!(projects.len(), 2);
        assert_eq!(projects[0].name, "Empty");
        assert_eq!(projects[1].name, "Done");
        assert_eq!(projects[1].status_line, "2/2 done · DONE");

        drop(store);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn reopening_the_same_path_updates_the_name_not_duplicates() {
        let store = Store::open_in_memory().unwrap();
        let path = fixture("spec-only");
        open_project(&store, &path, "First", "2026-12-05T10:00").unwrap();
        open_project(&store, &path, "Renamed", "2026-12-05T11:00").unwrap();

        let projects = list_projects(&store).unwrap();
        assert_eq!(projects.len(), 1, "same path is one entry");
        assert_eq!(projects[0].name, "Renamed");
    }

    #[test]
    fn settings_round_trip_and_default_to_none() {
        let store = Store::open_in_memory().unwrap();
        assert_eq!(store.get_setting("node").unwrap(), None);
        store.set_setting("node", "/opt/node").unwrap();
        assert_eq!(store.get_setting("node").unwrap(), Some("/opt/node".to_string()));
        // Overwriting replaces, not duplicates.
        store.set_setting("node", "/usr/bin/node").unwrap();
        assert_eq!(
            store.get_setting("node").unwrap(),
            Some("/usr/bin/node".to_string())
        );
        // An empty value clears the override (resolver treats it as unset).
        store.set_setting("node", "").unwrap();
        assert_eq!(store.get_setting("node").unwrap(), Some(String::new()));
    }

    #[test]
    fn migrating_a_v1_database_to_v2_keeps_projects_and_adds_settings() {
        let dir = std::env::temp_dir().join(format!(
            "specloop-migrate-test-{}-{}",
            std::process::id(),
            line!()
        ));
        let db = dir.join("app.db");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        // Lay down a v1 database by hand: the original v1 schema, a project row,
        // and user_version = 1 (what the previous app version left behind).
        {
            let conn = rusqlite::Connection::open(&db).unwrap();
            conn.execute(
                "CREATE TABLE projects (
                    path     TEXT PRIMARY KEY NOT NULL,
                    name     TEXT NOT NULL,
                    added_at TEXT NOT NULL
                )",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO projects (path, name, added_at) VALUES (?1, ?2, ?3)",
                (&fixture("done"), "Done", "2026-12-05T10:00"),
            )
            .unwrap();
            conn.execute_batch("PRAGMA user_version = 1").unwrap();
        }

        // Opening with the current Store runs the v1 -> v2 migration.
        let store = Store::open(&db).unwrap();

        // The project survived the upgrade.
        let projects = list_projects(&store).unwrap();
        assert_eq!(projects.len(), 1);
        assert_eq!(projects[0].name, "Done");

        // The settings table now exists and is usable.
        assert_eq!(store.get_setting("node").unwrap(), None);
        store.set_setting("node", "/opt/node").unwrap();
        assert_eq!(store.get_setting("node").unwrap(), Some("/opt/node".to_string()));

        // user_version was bumped to the current schema (v1 → latest in one open).
        let version: i64 = store
            .conn
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap();
        assert_eq!(version, SCHEMA_VERSION);

        drop(store);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn empty_workspace_status_line_has_no_signal() {
        let store = Store::open_in_memory().unwrap();
        let entry = open_project(&store, &fixture("empty"), "Empty", "2026-12-05T10:00").unwrap();
        assert_eq!(entry.done, 0);
        assert_eq!(entry.total, 0);
        assert_eq!(entry.loop_signal, None);
        assert_eq!(entry.status_line, "0/0 done");
    }
}
