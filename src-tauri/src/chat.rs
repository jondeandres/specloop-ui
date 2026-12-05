//! Plan-chat persistence (R2, ADR-001/005).
//!
//! The Plan section's conversation lives in SQLite (schema v3, see
//! `registry.rs`): an ordered `chat_messages` log per project path and a
//! `chat_sessions` row holding the SDK session id to resume. Keeping both keyed
//! by the project path means the history and the agent's context survive
//! switching sections/projects and an app restart; the frontend reloads the log
//! and the backend passes the stored session id to the sidecar as `resume`.
//!
//! `ChatMessage` carries `#[ts(export)]`, so `cargo test` regenerates its
//! TypeScript binding under `src/ipc/types/` (ADR-005).

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::registry::{RegistryError, Store};

/// Who sent a chat message. Serialized lowercase to match the wire/TS form.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "lowercase")]
pub enum ChatRole {
    User,
    Assistant,
}

impl ChatRole {
    fn as_str(self) -> &'static str {
        match self {
            ChatRole::User => "user",
            ChatRole::Assistant => "assistant",
        }
    }

    fn parse(s: &str) -> ChatRole {
        match s {
            "assistant" => ChatRole::Assistant,
            // A user message is the only other value we ever store.
            _ => ChatRole::User,
        }
    }
}

/// One line in a project's plan conversation, as the chat UI renders it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ChatMessage {
    /// Who sent it.
    pub role: ChatRole,
    /// The message text (for an assistant turn, the concatenated reply).
    pub text: String,
    /// ISO-8601 timestamp the backend recorded it at.
    pub at: String,
}

/// Every message in a project's plan conversation, oldest first.
pub fn history(store: &Store, project: &str) -> Result<Vec<ChatMessage>, RegistryError> {
    let mut stmt = store
        .conn()
        .prepare("SELECT role, text, at FROM chat_messages WHERE project = ?1 ORDER BY id")?;
    let rows = stmt
        .query_map([project], |row| {
            Ok(ChatMessage {
                role: ChatRole::parse(&row.get::<_, String>(0)?),
                text: row.get::<_, String>(1)?,
                at: row.get::<_, String>(2)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

/// Append one message to a project's log and return it.
pub fn append_message(
    store: &Store,
    project: &str,
    role: ChatRole,
    text: &str,
    at: &str,
) -> Result<ChatMessage, RegistryError> {
    store.conn().execute(
        "INSERT INTO chat_messages (project, role, text, at) VALUES (?1, ?2, ?3, ?4)",
        (project, role.as_str(), text, at),
    )?;
    Ok(ChatMessage {
        role,
        text: text.to_string(),
        at: at.to_string(),
    })
}

/// The stored SDK session id for a project, or `None` if there is no turn yet.
pub fn get_session(store: &Store, project: &str) -> Result<Option<String>, RegistryError> {
    let value = store
        .conn()
        .query_row(
            "SELECT session_id FROM chat_sessions WHERE project = ?1",
            [project],
            |row| row.get::<_, String>(0),
        )
        .map(Some)
        .or_else(|e| match e {
            rusqlite::Error::QueryReturnedNoRows => Ok(None),
            other => Err(other),
        })?;
    Ok(value)
}

/// Store (or replace) the SDK session id for a project, so the next turn resumes
/// the agent's context.
pub fn set_session(store: &Store, project: &str, session_id: &str) -> Result<(), RegistryError> {
    store.conn().execute(
        "INSERT INTO chat_sessions (project, session_id) VALUES (?1, ?2)
         ON CONFLICT(project) DO UPDATE SET session_id = excluded.session_id",
        (project, session_id),
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn history_is_empty_then_appends_in_order() {
        let store = Store::open_in_memory().unwrap();
        let p = "/ws/proj";
        assert!(history(&store, p).unwrap().is_empty());

        append_message(&store, p, ChatRole::User, "hello", "2026-12-05T10:00").unwrap();
        append_message(&store, p, ChatRole::Assistant, "hi there", "2026-12-05T10:01").unwrap();

        let log = history(&store, p).unwrap();
        assert_eq!(log.len(), 2);
        assert_eq!(log[0].role, ChatRole::User);
        assert_eq!(log[0].text, "hello");
        assert_eq!(log[1].role, ChatRole::Assistant);
        assert_eq!(log[1].text, "hi there");
    }

    #[test]
    fn messages_are_scoped_per_project() {
        let store = Store::open_in_memory().unwrap();
        append_message(&store, "/a", ChatRole::User, "for a", "t").unwrap();
        append_message(&store, "/b", ChatRole::User, "for b", "t").unwrap();
        assert_eq!(history(&store, "/a").unwrap().len(), 1);
        assert_eq!(history(&store, "/b").unwrap()[0].text, "for b");
    }

    #[test]
    fn session_round_trips_and_defaults_to_none() {
        let store = Store::open_in_memory().unwrap();
        let p = "/ws/proj";
        assert_eq!(get_session(&store, p).unwrap(), None);
        set_session(&store, p, "sess-1").unwrap();
        assert_eq!(get_session(&store, p).unwrap(), Some("sess-1".to_string()));
        // A later turn replaces, not duplicates, the id.
        set_session(&store, p, "sess-2").unwrap();
        assert_eq!(get_session(&store, p).unwrap(), Some("sess-2".to_string()));
    }

    #[test]
    fn history_and_session_survive_reopening_the_database() {
        let dir = std::env::temp_dir().join(format!(
            "specloop-chat-test-{}-{}",
            std::process::id(),
            line!()
        ));
        let db = dir.join("app.db");
        let _ = std::fs::remove_dir_all(&dir);

        let p = "/ws/proj";
        {
            let store = Store::open(&db).unwrap();
            append_message(&store, p, ChatRole::User, "remember me", "t1").unwrap();
            set_session(&store, p, "sess-persist").unwrap();
        }
        // Reopen: the history and the session id are still there (R2 restart).
        let store = Store::open(&db).unwrap();
        let log = history(&store, p).unwrap();
        assert_eq!(log.len(), 1);
        assert_eq!(log[0].text, "remember me");
        assert_eq!(get_session(&store, p).unwrap(), Some("sess-persist".to_string()));

        drop(store);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
