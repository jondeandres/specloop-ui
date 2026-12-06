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

use std::collections::HashMap;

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
/// (`Chat`, `Cancel`, `Answer`) and sidecar→host (`Ready`, `ChatDelta`,
/// `ChatDone`, `Question`, `Error`) share one enum; the tag disambiguates
/// direction. Later tasks add `spec_proposal`, `run_*`, … here.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../sidecar/src/protocol/")]
#[serde(tag = "type", content = "payload", rename_all = "snake_case")]
pub enum Message {
    /// Sidecar→host, no session: the sidecar started and is ready for requests.
    Ready(ReadyPayload),
    /// Host→sidecar: run a chat turn in a session (R2). Carries the prompt plus
    /// the workspace `cwd`, the resolved `claude` path and the stored SDK
    /// `resume` id, so the sidecar can run `query()` with the agent's prior
    /// context (ADR-001).
    Chat(ChatPayload),
    /// Host→sidecar: cancel the in-flight turn for this session.
    Cancel,
    /// Sidecar→host: a streamed chunk of the assistant's reply for a session.
    ChatDelta(ChatDeltaPayload),
    /// Sidecar→host: the turn finished. Carries the SDK `session_id` to persist
    /// as the session's `resume` id (R2: context survives a restart). The full
    /// assistant text is the concatenation of the turn's `chat_delta`s, so this
    /// does not repeat it.
    ChatDone(ChatDonePayload),
    /// Sidecar→host: the agent called `AskUserQuestion` (R2/R9, ADR-001). The
    /// sidecar's `canUseTool` policy holds the tool call, emits this, and waits
    /// for the host's matching [`Message::Answer`] (correlated by envelope `id`).
    Question(QuestionPayload),
    /// Host→sidecar: the user's answer to the pending question (R9). The sidecar
    /// returns it to the SDK as the tool's `updatedInput` so the agent continues.
    Answer(AnswerPayload),
    /// Sidecar→host: the agent proposes a change to `docs/spec.md` (R4, ADR-003).
    /// The sidecar's `canUseTool` policy holds the `Edit`/`Write` on the spec,
    /// computes the resulting file, emits this with the current and proposed text,
    /// and waits for the host's matching [`Message::ProposalDecision`] (correlated
    /// by envelope `id`). The host shows a diff with Accept / Reject.
    SpecProposal(SpecProposalPayload),
    /// Host→sidecar: the user accepted or rejected the pending spec proposal (R4).
    /// Accept lets the edit through (`allow`) so the spec-edit skill logs `C00N`
    /// and commits; Reject denies it with a message the agent receives.
    ProposalDecision(ProposalDecisionPayload),
    /// Host→sidecar: start the build loop for a project (R7, ADR-002/010). The
    /// sidecar runs `/specloop:run-next` in a fresh session per iteration until a
    /// non-`CONTINUE` signal, an error, `files/STOP`, or a limit stops it.
    RunStart(RunStartPayload),
    /// Host→sidecar: stop the running loop after the current iteration (R7). The
    /// sidecar also honours `files/STOP` written directly in the workspace.
    RunStop,
    /// Sidecar→host: the loop started (held the `files/loop.pid` lock) (R7).
    RunStarted,
    /// Sidecar→host: an iteration began. `iteration` is 1-based.
    IterationStarted(IterationStartedPayload),
    /// Sidecar→host: an iteration finished. Carries the loop `signal` and its
    /// one-line `reason` from `files/.loop-signal`, plus the recorded SDK log path.
    IterationEnded(IterationEndedPayload),
    /// Sidecar→host: a condensed activity-feed entry for the running iteration
    /// (R8, ADR-004). The condenser maps each main SDK action (an edit, a test
    /// run, the validator verdict, a commit, a task status change, a one-line
    /// assistant summary) to one of these; raw output and thinking never appear.
    Feed(FeedPayload),
    /// Sidecar→host: the loop is waiting before (re)running an iteration — a
    /// transient-error retry or a usage-limit reset (ADR-010). `until` is the wall
    /// clock the wait ends at (epoch milliseconds).
    RunWaiting(RunWaitingPayload),
    /// Sidecar→host: the loop ended (lock released, `files/loop.exit` written).
    /// `reason` is the human-readable cause (the stopping signal, a limit, an
    /// error, STOP, or "done").
    RunEnded(RunEndedPayload),
    /// Sidecar→host: a `/specloop:run-next` (or `/specloop:unblock`) iteration
    /// called `AskUserQuestion` (R9). Same payload as [`Message::Question`] but a
    /// distinct tag so the host routes it to the Implementation question area
    /// (prototype S7c), not the Plan chat. The host replies with [`Message::AnswerRun`].
    RunQuestion(QuestionPayload),
    /// Sidecar→host: the `claude` process of the running iteration (run or
    /// unblock session) and the log it records to (ADR-014). If the sidecar
    /// crashes, the host kills that orphaned process tree and names the log in
    /// the run's error. `pid` is `None` when the sidecar could not find it.
    ClaudeProcess(ClaudeProcessPayload),
    /// Host→sidecar: the user's answer to a pending run question (R9). The sidecar
    /// hands it back to the SDK so the iteration continues.
    AnswerRun(AnswerPayload),
    /// Host→sidecar: start an *unblock* session for a project (R9, prototype S7d).
    /// The sidecar runs `/specloop:unblock` once in a fresh session; its
    /// `AskUserQuestion` calls are emitted as [`Message::RunQuestion`] (same bottom
    /// area as a run) and resolving them lets the skill record the decisions. It
    /// bookends the session with `run_started`/`run_ended` so the Implementation
    /// view treats it like a short run. Does not touch the `files/loop.pid` lock.
    UnblockStart(ChatPayload),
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

/// Payload of [`Message::Chat`]: everything the sidecar needs to run one turn.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../sidecar/src/protocol/")]
pub struct ChatPayload {
    /// The user's message text.
    pub text: String,
    /// The workspace folder: the agent's `cwd`, so it reads/writes this
    /// project's files and loads its project settings (ADR-001).
    #[serde(default)]
    pub cwd: String,
    /// Absolute path to the installed `claude` (tool resolver, task 011) passed
    /// to the SDK as `pathToClaudeCodeExecutable`.
    #[serde(default)]
    pub claude_path: String,
    /// The stored SDK session id to resume, if this session has one already
    /// (so the agent continues with its prior context). `None` on the first turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resume: Option<String>,
}

/// Payload of [`Message::ChatDelta`]: one streamed chunk of the reply.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../sidecar/src/protocol/")]
pub struct ChatDeltaPayload {
    /// The chunk of assistant text.
    pub text: String,
}

/// Payload of [`Message::ChatDone`]: the turn finished successfully.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../sidecar/src/protocol/")]
pub struct ChatDonePayload {
    /// The SDK session id for this turn. The host stores it as the session's
    /// `resume` id so the next turn (even after a restart) keeps the agent's
    /// context (R2).
    pub session_id: String,
}

/// Payload of [`Message::Question`]: the `AskUserQuestion` call to present
/// (R9). The 1–4 `questions` mirror the SDK tool's input; the host renders them
/// and sends back a [`Message::Answer`] keyed by question text.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../sidecar/src/protocol/")]
pub struct QuestionPayload {
    /// One entry per question the agent is asking (the SDK allows 1–4).
    pub questions: Vec<QuestionItem>,
}

/// One question in a [`QuestionPayload`]: its text, a short chip `header`, its
/// selectable `options` and whether several may be chosen.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../sidecar/src/protocol/")]
pub struct QuestionItem {
    /// The full question text (also the key the answer is returned under).
    pub question: String,
    /// A short label shown as a chip/tag (the SDK's `header`).
    pub header: String,
    /// The selectable options (2–4); the host also offers a free-text "Other".
    pub options: Vec<QuestionOption>,
    /// Whether the user may pick several options (multi-select).
    pub multi_select: bool,
}

/// One selectable option in a [`QuestionItem`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../sidecar/src/protocol/")]
pub struct QuestionOption {
    /// The option's display text (the SDK's `label`).
    pub label: String,
    /// What choosing it means (the SDK's `description`); may be empty.
    pub description: String,
}

/// Payload of [`Message::Answer`]: the user's answers (R9). Keyed by question
/// text; a multi-select answer is the chosen labels joined by `", "`, matching
/// the `AskUserQuestion` tool's `answers` shape so it can be handed back as the
/// tool's `updatedInput`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../sidecar/src/protocol/")]
pub struct AnswerPayload {
    /// Question text → the user's answer string.
    pub answers: HashMap<String, String>,
}

/// Payload of [`Message::SpecProposal`]: the agent's proposed spec edit (R4).
/// The host renders a unified diff of `before` → `after` with Accept / Reject.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../sidecar/src/protocol/")]
pub struct SpecProposalPayload {
    /// The file being edited, relative to the workspace (always `docs/spec.md`).
    pub path: String,
    /// The current file contents (empty for a `Write` that creates the file).
    pub before: String,
    /// The file contents after applying the proposed edit.
    pub after: String,
}

/// Payload of [`Message::ProposalDecision`]: accept or reject the pending spec
/// proposal (R4). On reject, `message` is the reason handed back to the agent.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../sidecar/src/protocol/")]
pub struct ProposalDecisionPayload {
    /// `true` = accept (allow the edit); `false` = reject (deny it).
    pub accept: bool,
    /// The rejection reason the agent receives; empty on accept.
    #[serde(default)]
    pub message: String,
}

/// Payload of [`Message::RunStart`]: everything the loop runner needs (R7,
/// ADR-002/010). The limits mirror `bin/specloop-loop`'s env config; omitted
/// numeric limits fall back to the runner's defaults (50 iterations, 8 hours).
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../sidecar/src/protocol/")]
pub struct RunStartPayload {
    /// The workspace folder: each iteration runs `/specloop:run-next` here.
    pub cwd: String,
    /// Absolute path to the installed `claude` (passed to the SDK).
    pub claude_path: String,
    /// Max iterations before the run stops (default 50 when `None`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_iterations: Option<u32>,
    /// Wall-clock limit in hours for the whole run (default 8 when `None`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_hours: Option<f64>,
    /// Optional per-iteration spend cap in USD (the SDK's budget).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_budget_usd: Option<f64>,
    /// Permission mode for each iteration's session (default `auto`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permission_mode: Option<String>,
    /// Optional model override (e.g. `opus`, `sonnet`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
}

/// Payload of [`Message::IterationStarted`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../sidecar/src/protocol/")]
pub struct IterationStartedPayload {
    /// 1-based iteration number within this run.
    pub iteration: u32,
}

/// Payload of [`Message::IterationEnded`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../sidecar/src/protocol/")]
pub struct IterationEndedPayload {
    /// 1-based iteration number within this run.
    pub iteration: u32,
    /// The loop signal from `files/.loop-signal` line 1 (`CONTINUE`, `DONE`, …).
    pub signal: String,
    /// The signal's one-line reason (line 2); empty if none was written.
    pub reason: String,
    /// Path to the iteration's recorded SDK messages (`files/logs/…-iterN.jsonl`).
    pub log_path: String,
}

/// Payload of [`Message::Feed`]: one condensed activity-feed entry (R8, ADR-004).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../sidecar/src/protocol/")]
pub struct FeedPayload {
    /// The 1-based iteration this entry belongs to.
    pub iteration: u32,
    /// The task id it groups under (e.g. "010"); empty before a task is known.
    pub task: String,
    /// The entry category, picking its icon (`edit`/`run`/`validator`/`commit`/
    /// `status`/`say`/`tool`).
    pub kind: String,
    /// The short one-line text.
    pub text: String,
    /// Optional expanded detail (capped at 4 KB by the condenser).
    #[serde(default)]
    pub detail: Option<String>,
}

/// Payload of [`Message::RunWaiting`]: the loop is pausing before (re)running an
/// iteration (ADR-010).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../sidecar/src/protocol/")]
pub struct RunWaitingPayload {
    /// Why the loop is waiting: `retry` (transient error) or `usage_limit`.
    pub reason: String,
    /// Wall clock the wait ends at, in epoch milliseconds.
    pub until: f64,
}

/// Payload of [`Message::ClaudeProcess`] (ADR-014).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../sidecar/src/protocol/")]
pub struct ClaudeProcessPayload {
    /// The iteration's `claude` process id, if the sidecar found it.
    #[serde(default)]
    pub pid: Option<u32>,
    /// Workspace-relative path of the iteration's SDK log.
    pub log_path: String,
}

/// Payload of [`Message::RunEnded`]: the run finished for any reason.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../sidecar/src/protocol/")]
pub struct RunEndedPayload {
    /// Human-readable cause (the stopping signal, a limit, an error, STOP, done).
    pub reason: String,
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
                cwd: "/ws".to_string(),
                claude_path: "/usr/bin/claude".to_string(),
                resume: Some("sess-9".to_string()),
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
        assert_eq!(value["payload"]["cwd"], "/ws");
        assert_eq!(value["payload"]["resume"], "sess-9");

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

    #[test]
    fn round_trips_a_question_envelope() {
        let env = Envelope::new(
            "q-1",
            Some("plan".to_string()),
            Message::Question(QuestionPayload {
                questions: vec![QuestionItem {
                    question: "Which database?".to_string(),
                    header: "Database".to_string(),
                    multi_select: false,
                    options: vec![
                        QuestionOption {
                            label: "SQLite".to_string(),
                            description: "Embedded".to_string(),
                        },
                        QuestionOption {
                            label: "Postgres".to_string(),
                            description: "Server".to_string(),
                        },
                    ],
                }],
            }),
        );
        let line = env.to_line().unwrap();
        let value: serde_json::Value = serde_json::from_str(&line).unwrap();
        assert_eq!(value["type"], "question");
        assert_eq!(value["payload"]["questions"][0]["question"], "Which database?");
        assert_eq!(value["payload"]["questions"][0]["multi_select"], false);
        assert_eq!(value["payload"]["questions"][0]["options"][0]["label"], "SQLite");
        assert_eq!(Envelope::from_line(&line).unwrap(), env);
    }

    #[test]
    fn round_trips_a_spec_proposal_envelope() {
        let env = Envelope::new(
            "p-1",
            Some("plan".to_string()),
            Message::SpecProposal(SpecProposalPayload {
                path: "docs/spec.md".to_string(),
                before: "old line\n".to_string(),
                after: "new line\n".to_string(),
            }),
        );
        let line = env.to_line().unwrap();
        let value: serde_json::Value = serde_json::from_str(&line).unwrap();
        assert_eq!(value["type"], "spec_proposal");
        assert_eq!(value["payload"]["path"], "docs/spec.md");
        assert_eq!(value["payload"]["before"], "old line\n");
        assert_eq!(value["payload"]["after"], "new line\n");
        assert_eq!(Envelope::from_line(&line).unwrap(), env);
    }

    #[test]
    fn round_trips_a_proposal_decision_envelope() {
        let env = Envelope::new(
            "p-1",
            Some("plan".to_string()),
            Message::ProposalDecision(ProposalDecisionPayload {
                accept: false,
                message: "The user rejected this spec edit.".to_string(),
            }),
        );
        let line = env.to_line().unwrap();
        let value: serde_json::Value = serde_json::from_str(&line).unwrap();
        assert_eq!(value["type"], "proposal_decision");
        assert_eq!(value["payload"]["accept"], false);
        assert_eq!(value["payload"]["message"], "The user rejected this spec edit.");
        assert_eq!(Envelope::from_line(&line).unwrap(), env);
    }

    #[test]
    fn round_trips_a_run_start_envelope() {
        let env = Envelope::new(
            "run-1",
            Some("/ws".to_string()),
            Message::RunStart(RunStartPayload {
                cwd: "/ws".to_string(),
                claude_path: "/usr/bin/claude".to_string(),
                max_iterations: Some(3),
                max_hours: None,
                max_budget_usd: None,
                permission_mode: Some("auto".to_string()),
                model: None,
            }),
        );
        let line = env.to_line().unwrap();
        let value: serde_json::Value = serde_json::from_str(&line).unwrap();
        assert_eq!(value["type"], "run_start");
        assert_eq!(value["payload"]["cwd"], "/ws");
        assert_eq!(value["payload"]["max_iterations"], 3);
        assert_eq!(value["payload"]["permission_mode"], "auto");
        assert!(value["payload"].get("max_hours").is_none(), "omitted limits stay absent");
        assert_eq!(Envelope::from_line(&line).unwrap(), env);
    }

    #[test]
    fn run_stop_and_run_started_have_no_payload() {
        for message in [Message::RunStop, Message::RunStarted] {
            let env = Envelope::new("r", Some("/ws".to_string()), message);
            let line = env.to_line().unwrap();
            assert_eq!(Envelope::from_line(&line).unwrap(), env);
        }
    }

    #[test]
    fn round_trips_an_iteration_ended_envelope() {
        let env = Envelope::new(
            "run-1",
            Some("/ws".to_string()),
            Message::IterationEnded(IterationEndedPayload {
                iteration: 2,
                signal: "CONTINUE".to_string(),
                reason: "task 010 done".to_string(),
                log_path: "files/logs/20261205-120000-iter2.jsonl".to_string(),
            }),
        );
        let line = env.to_line().unwrap();
        let value: serde_json::Value = serde_json::from_str(&line).unwrap();
        assert_eq!(value["type"], "iteration_ended");
        assert_eq!(value["payload"]["iteration"], 2);
        assert_eq!(value["payload"]["signal"], "CONTINUE");
        assert_eq!(value["payload"]["log_path"], "files/logs/20261205-120000-iter2.jsonl");
        assert_eq!(Envelope::from_line(&line).unwrap(), env);
    }

    #[test]
    fn round_trips_a_run_waiting_envelope() {
        let env = Envelope::new(
            "run-1",
            Some("/ws".to_string()),
            Message::RunWaiting(RunWaitingPayload {
                reason: "usage_limit".to_string(),
                until: 1_765_000_000_000.0,
            }),
        );
        let line = env.to_line().unwrap();
        let value: serde_json::Value = serde_json::from_str(&line).unwrap();
        assert_eq!(value["type"], "run_waiting");
        assert_eq!(value["payload"]["reason"], "usage_limit");
        assert_eq!(Envelope::from_line(&line).unwrap(), env);
    }

    #[test]
    fn round_trips_a_feed_envelope() {
        let env = Envelope::new(
            "run-1",
            Some("/ws".to_string()),
            Message::Feed(FeedPayload {
                iteration: 2,
                task: "010".to_string(),
                kind: "validator".to_string(),
                text: "Validator: PASS".to_string(),
                detail: Some("VERDICT: PASS".to_string()),
            }),
        );
        let line = env.to_line().unwrap();
        let value: serde_json::Value = serde_json::from_str(&line).unwrap();
        assert_eq!(value["type"], "feed");
        assert_eq!(value["payload"]["task"], "010");
        assert_eq!(value["payload"]["kind"], "validator");
        assert_eq!(value["payload"]["detail"], "VERDICT: PASS");
        assert_eq!(Envelope::from_line(&line).unwrap(), env);
    }

    #[test]
    fn round_trips_a_claude_process_envelope() {
        let env = Envelope::new(
            "run-1",
            Some("/ws/p".to_string()),
            Message::ClaudeProcess(ClaudeProcessPayload {
                pid: Some(4242),
                log_path: "files/logs/x-iter1.jsonl".to_string(),
            }),
        );
        let line = env.to_line().unwrap();
        let value: serde_json::Value = serde_json::from_str(&line).unwrap();
        assert_eq!(value["type"], "claude_process");
        assert_eq!(value["payload"]["pid"], 4242);
        assert_eq!(Envelope::from_line(&line).unwrap(), env);
        // A missing pid decodes as None.
        let no_pid = r#"{"v":1,"id":"r","session":"/ws/p","type":"claude_process","payload":{"log_path":"l"}}"#;
        match Envelope::from_line(no_pid).unwrap().message {
            Message::ClaudeProcess(p) => assert_eq!(p.pid, None),
            other => panic!("expected claude_process, got {other:?}"),
        }
    }

    #[test]
    fn round_trips_an_answer_envelope() {
        let mut answers = HashMap::new();
        answers.insert("Which database?".to_string(), "SQLite".to_string());
        let env = Envelope::new("q-1", Some("plan".to_string()), Message::Answer(AnswerPayload { answers }));
        let line = env.to_line().unwrap();
        let value: serde_json::Value = serde_json::from_str(&line).unwrap();
        assert_eq!(value["type"], "answer");
        assert_eq!(value["payload"]["answers"]["Which database?"], "SQLite");
        assert_eq!(Envelope::from_line(&line).unwrap(), env);
    }
}
