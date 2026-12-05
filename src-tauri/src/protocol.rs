//! Sidecar protocol (design.md → Agent sidecar → Protocol; ADR-008).
//!
//! The Rust supervisor, the TypeScript sidecar and the fake sidecar all speak
//! one wire protocol: **JSON lines over stdio**, one [`Envelope`] per line. The
//! types are defined once here in Rust and exported to `sidecar/src/protocol/`
//! with ts-rs (`#[ts(export_to = "..")]`), so the three implementations cannot
//! drift; a staleness check (`pnpm gen:types` + `git diff --exit-code`) fails if
//! the committed TS falls behind, exactly as for the IPC types (ADR-005).
//!
//! An envelope is `{ v, id, session?, type, payload }`: `v` is the protocol
//! version, `id` correlates a reply with its request, `session` names the agent
//! session (absent for connection-level messages), and `type` + `payload` are
//! carried by the tagged [`Message`] enum. Host→sidecar messages and sidecar→
//! host messages share one enum: the type tag is unambiguous and one enum keeps
//! the codec (and the fake sidecar) simple. This task wires the envelope,
//! routing and restart — real session/question/proposal payloads are filled in
//! by later tasks; the variants here are the minimum the supervisor and the
//! fake-sidecar scenarios exercise.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// Current protocol version. Bump when the envelope or a payload changes shape.
pub const PROTOCOL_VERSION: u8 = 1;

// The generated TS lands in `sidecar/src/protocol/` (ADR-008): the
// `export_to` paths below are relative to `TS_RS_EXPORT_DIR` (`src/ipc/types/`,
// see `.cargo/config.toml`) — up to the repo root, then into the sidecar
// package, which imports them.

/// One line on the wire: a versioned, correlatable, session-scoped [`Message`].
/// `type` and `payload` come from the flattened `Message` (serde `tag`/
/// `content`), so the JSON matches the design's `{v, id, session?, type,
/// payload}` shape exactly.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../sidecar/src/protocol/")]
pub struct Envelope {
    /// Protocol version (see [`PROTOCOL_VERSION`]).
    pub v: u8,
    /// Correlation id: a reply echoes the request's `id`.
    pub id: String,
    /// The agent session this message belongs to; absent for connection-level
    /// messages (`ready`, a fatal `error` with no session).
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub session: Option<String>,
    /// The message type tag and its payload.
    #[serde(flatten)]
    pub message: Message,
}

impl Envelope {
    /// Build an envelope at the current protocol version.
    pub fn new(id: impl Into<String>, session: Option<String>, message: Message) -> Self {
        Envelope {
            v: PROTOCOL_VERSION,
            id: id.into(),
            session,
            message,
        }
    }

    /// Serialize to a single JSON line (no trailing newline).
    pub fn to_line(&self) -> Result<String, serde_json::Error> {
        serde_json::to_string(self)
    }

    /// Parse one JSON line into an envelope.
    pub fn from_line(line: &str) -> Result<Self, serde_json::Error> {
        serde_json::from_str(line)
    }
}

/// Every protocol message, tagged by `type` with its `payload`. Host→sidecar
/// (`Chat`, `Cancel`) and sidecar→host (`Ready`, `ChatDelta`, `Error`) share
/// one enum; the tag disambiguates direction. Later tasks add `question`,
/// `spec_proposal`, `run_*`, `answer`, … here.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../sidecar/src/protocol/")]
#[serde(tag = "type", content = "payload", rename_all = "snake_case")]
pub enum Message {
    /// Sidecar→host, no session: the sidecar started and is ready for requests.
    Ready(ReadyPayload),
    /// Host→sidecar: send a chat turn to a session. The skeleton echoes it back
    /// as `chat_delta`s so routing is testable before real Claude calls.
    Chat(ChatPayload),
    /// Host→sidecar: cancel the in-flight turn for this session.
    Cancel,
    /// Sidecar→host: a streamed chunk of the assistant's reply for a session.
    ChatDelta(ChatDeltaPayload),
    /// Sidecar→host: an error. With a `session` it is scoped to that session;
    /// without one it is a connection-level failure (e.g. the supervisor could
    /// not start the sidecar — a missing `node`).
    Error(ErrorPayload),
}

/// Payload of [`Message::Ready`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../sidecar/src/protocol/")]
pub struct ReadyPayload {
    /// Protocol version the sidecar speaks; the supervisor checks it matches.
    pub protocol: u8,
}

/// Payload of [`Message::Chat`]: the user's prompt for this session.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../sidecar/src/protocol/")]
pub struct ChatPayload {
    /// The user's message text.
    pub text: String,
}

/// Payload of [`Message::ChatDelta`]: one streamed chunk of the reply.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../sidecar/src/protocol/")]
pub struct ChatDeltaPayload {
    /// The chunk of assistant text.
    pub text: String,
}

/// Payload of [`Message::Error`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../sidecar/src/protocol/")]
pub struct ErrorPayload {
    /// A human-readable error message (shown to the user).
    pub message: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_a_chat_envelope() {
        let env = Envelope::new(
            "req-1",
            Some("plan".to_string()),
            Message::Chat(ChatPayload {
                text: "hello".to_string(),
            }),
        );
        let line = env.to_line().unwrap();
        // The wire shape matches the design: {v, id, session, type, payload}.
        let value: serde_json::Value = serde_json::from_str(&line).unwrap();
        assert_eq!(value["v"], 1);
        assert_eq!(value["id"], "req-1");
        assert_eq!(value["session"], "plan");
        assert_eq!(value["type"], "chat");
        assert_eq!(value["payload"]["text"], "hello");

        let back = Envelope::from_line(&line).unwrap();
        assert_eq!(back, env);
    }

    #[test]
    fn a_sessionless_message_omits_session() {
        let env = Envelope::new("boot", None, Message::Ready(ReadyPayload { protocol: 1 }));
        let value: serde_json::Value = serde_json::from_str(&env.to_line().unwrap()).unwrap();
        assert!(value.get("session").is_none(), "session must be omitted when None");
        assert_eq!(value["type"], "ready");
        assert_eq!(Envelope::from_line(&env.to_line().unwrap()).unwrap(), env);
    }

    #[test]
    fn cancel_has_no_payload() {
        let env = Envelope::new("c1", Some("plan".to_string()), Message::Cancel);
        let line = env.to_line().unwrap();
        assert_eq!(Envelope::from_line(&line).unwrap(), env);
    }
}
