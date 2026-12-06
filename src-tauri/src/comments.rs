//! Spec-comment persistence (R3, ADR-005).
//!
//! The Plan › Spec viewer lets the user attach comments to spans of the rendered
//! spec (prototype S3). A comment lives in SQLite (schema v4, see `registry.rs`),
//! keyed by project path, so comments survive switching sections/projects and an
//! app restart. The anchor — the quoted text, the heading it sits under and the
//! character offset in the rendered spec — is stored with the comment body; the
//! frontend re-anchors by text after a spec change and marks a comment detached
//! when its quote is gone (`src/comments/anchor.ts`). The store itself keeps no
//! opinion on anchoring: it stores and returns the anchor fields verbatim.
//!
//! `Comment` carries `#[ts(export)]`, so `cargo test` regenerates its TypeScript
//! binding under `src/ipc/types/` (ADR-005).

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::registry::{RegistryError, Store};

/// One comment on a span of a project's spec, as the margin card renders it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Comment {
    /// Stable id (autoincrement), used to edit, delete and highlight the card.
    pub id: i32,
    /// The exact quoted span the comment is attached to (re-anchored by text).
    pub quote: String,
    /// The heading the span sits under, shown on the card and sent as the section.
    pub heading_path: String,
    /// Start offset of the quote in the rendered spec's plain text when anchored.
    pub offset: i32,
    /// The comment text the user wrote.
    pub body: String,
    /// ISO-8601 timestamp the backend recorded it at.
    pub at: String,
}

/// Every comment on a project's spec, oldest first (the margin keeps that order;
/// the frontend floats detached ones to the top).
pub fn list(store: &Store, project: &str) -> Result<Vec<Comment>, RegistryError> {
    let mut stmt = store.conn().prepare(
        "SELECT id, quote, heading_path, offset, body, at
         FROM comments WHERE project = ?1 ORDER BY id",
    )?;
    let rows = stmt
        .query_map([project], |row| {
            Ok(Comment {
                id: row.get(0)?,
                quote: row.get(1)?,
                heading_path: row.get(2)?,
                offset: row.get(3)?,
                body: row.get(4)?,
                at: row.get(5)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

/// Add a comment to a project's spec and return it (with its assigned id).
#[allow(clippy::too_many_arguments)]
pub fn add(
    store: &Store,
    project: &str,
    quote: &str,
    heading_path: &str,
    offset: i32,
    body: &str,
    at: &str,
) -> Result<Comment, RegistryError> {
    let conn = store.conn();
    conn.execute(
        "INSERT INTO comments (project, quote, heading_path, offset, body, at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        (project, quote, heading_path, offset, body, at),
    )?;
    // Row ids start at 1 and never approach i32::MAX for a per-user comment log.
    let id = conn.last_insert_rowid() as i32;
    Ok(Comment {
        id,
        quote: quote.to_string(),
        heading_path: heading_path.to_string(),
        offset,
        body: body.to_string(),
        at: at.to_string(),
    })
}

/// Edit a comment's body. Returns the updated comment, or `None` if the id is
/// unknown (e.g. already deleted).
pub fn update_body(store: &Store, id: i32, body: &str) -> Result<Option<Comment>, RegistryError> {
    let changed = store
        .conn()
        .execute("UPDATE comments SET body = ?2 WHERE id = ?1", (id, body))?;
    if changed == 0 {
        return Ok(None);
    }
    let comment = store.conn().query_row(
        "SELECT id, quote, heading_path, offset, body, at FROM comments WHERE id = ?1",
        [id],
        |row| {
            Ok(Comment {
                id: row.get(0)?,
                quote: row.get(1)?,
                heading_path: row.get(2)?,
                offset: row.get(3)?,
                body: row.get(4)?,
                at: row.get(5)?,
            })
        },
    )?;
    Ok(Some(comment))
}

/// Delete a comment. Returns whether a row was removed.
pub fn delete(store: &Store, id: i32) -> Result<bool, RegistryError> {
    let changed = store
        .conn()
        .execute("DELETE FROM comments WHERE id = ?1", [id])?;
    Ok(changed > 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn add_one(store: &Store, project: &str, body: &str) -> Comment {
        add(store, project, "quoted span", "R3 — Spec", 42, body, "t").unwrap()
    }

    #[test]
    fn list_is_empty_then_adds_in_order_with_the_anchor() {
        let store = Store::open_in_memory().unwrap();
        let p = "/ws/proj";
        assert!(list(&store, p).unwrap().is_empty());

        let first = add_one(&store, p, "first comment");
        let second = add_one(&store, p, "second comment");
        assert!(second.id > first.id);

        let all = list(&store, p).unwrap();
        assert_eq!(all.len(), 2);
        assert_eq!(all[0].body, "first comment");
        assert_eq!(all[0].quote, "quoted span");
        assert_eq!(all[0].heading_path, "R3 — Spec");
        assert_eq!(all[0].offset, 42);
        assert_eq!(all[1].body, "second comment");
    }

    #[test]
    fn comments_are_scoped_per_project() {
        let store = Store::open_in_memory().unwrap();
        add_one(&store, "/a", "for a");
        add_one(&store, "/b", "for b");
        assert_eq!(list(&store, "/a").unwrap().len(), 1);
        assert_eq!(list(&store, "/b").unwrap()[0].body, "for b");
    }

    #[test]
    fn update_edits_the_body_and_reports_unknown_ids() {
        let store = Store::open_in_memory().unwrap();
        let c = add_one(&store, "/ws", "before");
        let updated = update_body(&store, c.id, "after").unwrap().unwrap();
        assert_eq!(updated.body, "after");
        assert_eq!(updated.quote, c.quote); // the anchor is untouched
        assert_eq!(list(&store, "/ws").unwrap()[0].body, "after");
        // Editing a missing id is a clean None, not an error.
        assert!(update_body(&store, 9999, "x").unwrap().is_none());
    }

    #[test]
    fn delete_removes_and_reports_whether_it_did() {
        let store = Store::open_in_memory().unwrap();
        let c = add_one(&store, "/ws", "doomed");
        assert!(delete(&store, c.id).unwrap());
        assert!(list(&store, "/ws").unwrap().is_empty());
        // Deleting again removes nothing.
        assert!(!delete(&store, c.id).unwrap());
    }

    #[test]
    fn comments_survive_reopening_the_database() {
        let dir = std::env::temp_dir().join(format!(
            "specloop-comments-test-{}-{}",
            std::process::id(),
            line!()
        ));
        let db = dir.join("app.db");
        let _ = std::fs::remove_dir_all(&dir);

        let p = "/ws/proj";
        let id = {
            let store = Store::open(&db).unwrap();
            add(&store, p, "the quote", "R1", 7, "remember me", "t1").unwrap().id
        };
        // Reopen: the comment and its anchor are still there (R3 restart).
        let store = Store::open(&db).unwrap();
        let all = list(&store, p).unwrap();
        assert_eq!(all.len(), 1);
        assert_eq!(all[0].id, id);
        assert_eq!(all[0].body, "remember me");
        assert_eq!(all[0].quote, "the quote");
        assert_eq!(all[0].offset, 7);

        drop(store);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
