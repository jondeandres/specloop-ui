//! Activity-feed persistence (R8, ADR-004/005).
//!
//! The Implementation section's condensed feed lives in SQLite (schema v5, see
//! `registry.rs`): an ordered `feed_entries` log per project path. The sidecar's
//! event condenser (ADR-004) produces each entry from a run iteration's SDK
//! messages; the backend stamps it with a time and the current run's sequence
//! number and appends it here, so the feed survives switching sections/projects
//! and an app restart (R8). The frontend reloads the log on open and appends
//! live `run-feed` events as a run streams.
//!
//! `FeedEntry` carries `#[ts(export)]`, so `cargo test` regenerates its
//! TypeScript binding under `src/ipc/types/` (ADR-005). `id`/`run_seq`/`iteration`
//! are `i32` (→ TS `number`, not `bigint`), matching `comments.rs`.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::registry::{RegistryError, Store};

/// One condensed line in a project's activity feed, as the UI renders it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct FeedEntry {
    /// Row id (feed order).
    pub id: i32,
    /// Which run produced it (incremented each `run-start`), so the UI can
    /// separate runs.
    pub run_seq: i32,
    /// The 1-based iteration within the run.
    pub iteration: i32,
    /// The task id this entry groups under (e.g. "010"); empty before a task is known.
    pub task: String,
    /// The entry category (`edit`/`run`/`validator`/`commit`/`status`/`say`/`tool`).
    pub kind: String,
    /// The short one-line text.
    pub text: String,
    /// Optional expanded detail (capped at 4 KB upstream by the condenser).
    pub detail: Option<String>,
    /// ISO-8601 timestamp the backend recorded it at.
    pub at: String,
}

/// Every feed entry for a project, oldest first.
pub fn list(store: &Store, project: &str) -> Result<Vec<FeedEntry>, RegistryError> {
    let mut stmt = store.conn().prepare(
        "SELECT id, run_seq, iteration, task, kind, text, detail, at
         FROM feed_entries WHERE project = ?1 ORDER BY id",
    )?;
    let rows = stmt
        .query_map([project], |row| {
            Ok(FeedEntry {
                id: row.get(0)?,
                run_seq: row.get(1)?,
                iteration: row.get(2)?,
                task: row.get(3)?,
                kind: row.get(4)?,
                text: row.get(5)?,
                detail: row.get(6)?,
                at: row.get(7)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

/// The next run sequence number for a project (one past its current max, 1 if none).
/// Called once per `run-start` so a new run's entries are distinguishable.
pub fn next_run_seq(store: &Store, project: &str) -> Result<i32, RegistryError> {
    let max: Option<i32> = store.conn().query_row(
        "SELECT MAX(run_seq) FROM feed_entries WHERE project = ?1",
        [project],
        |row| row.get(0),
    )?;
    Ok(max.unwrap_or(0) + 1)
}

/// Append one condensed entry to a project's feed and return it with its id.
#[allow(clippy::too_many_arguments)]
pub fn append(
    store: &Store,
    project: &str,
    run_seq: i32,
    iteration: i32,
    task: &str,
    kind: &str,
    text: &str,
    detail: Option<&str>,
    at: &str,
) -> Result<FeedEntry, RegistryError> {
    store.conn().execute(
        "INSERT INTO feed_entries (project, run_seq, iteration, task, kind, text, detail, at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        rusqlite::params![project, run_seq, iteration, task, kind, text, detail, at],
    )?;
    let id = store.conn().last_insert_rowid() as i32;
    Ok(FeedEntry {
        id,
        run_seq,
        iteration,
        task: task.to_string(),
        kind: kind.to_string(),
        text: text.to_string(),
        detail: detail.map(str::to_string),
        at: at.to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn list_is_empty_then_appends_in_order() {
        let store = Store::open_in_memory().unwrap();
        let p = "/ws/proj";
        assert!(list(&store, p).unwrap().is_empty());

        let seq = next_run_seq(&store, p).unwrap();
        assert_eq!(seq, 1);
        append(&store, p, seq, 1, "010", "edit", "Edited `a.rs`", None, "t1").unwrap();
        append(&store, p, seq, 1, "010", "validator", "Validator: PASS", Some("VERDICT: PASS"), "t2").unwrap();

        let feed = list(&store, p).unwrap();
        assert_eq!(feed.len(), 2);
        assert_eq!(feed[0].kind, "edit");
        assert_eq!(feed[0].task, "010");
        assert_eq!(feed[1].detail.as_deref(), Some("VERDICT: PASS"));
    }

    #[test]
    fn run_seq_increments_per_run() {
        let store = Store::open_in_memory().unwrap();
        let p = "/ws/proj";
        let s1 = next_run_seq(&store, p).unwrap();
        append(&store, p, s1, 1, "010", "say", "hi", None, "t").unwrap();
        let s2 = next_run_seq(&store, p).unwrap();
        assert_eq!(s2, 2);
    }

    #[test]
    fn entries_are_scoped_per_project() {
        let store = Store::open_in_memory().unwrap();
        append(&store, "/a", 1, 1, "001", "say", "for a", None, "t").unwrap();
        append(&store, "/b", 1, 1, "001", "say", "for b", None, "t").unwrap();
        assert_eq!(list(&store, "/a").unwrap().len(), 1);
        assert_eq!(list(&store, "/b").unwrap()[0].text, "for b");
    }

    #[test]
    fn feed_survives_reopening_the_database() {
        let dir = std::env::temp_dir().join(format!(
            "specloop-feed-test-{}-{}",
            std::process::id(),
            line!()
        ));
        let db = dir.join("app.db");
        let _ = std::fs::remove_dir_all(&dir);

        let p = "/ws/proj";
        {
            let store = Store::open(&db).unwrap();
            append(&store, p, 1, 1, "010", "commit", "Committed [T010]", None, "t1").unwrap();
        }
        // Reopen: the entry is still there (R8 restart).
        let store = Store::open(&db).unwrap();
        let feed = list(&store, p).unwrap();
        assert_eq!(feed.len(), 1);
        assert_eq!(feed[0].text, "Committed [T010]");

        drop(store);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
