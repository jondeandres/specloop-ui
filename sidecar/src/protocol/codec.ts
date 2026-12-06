// Protocol codec (task 015). Encode/decode the JSON-lines wire protocol the
// sidecar shares with the Rust supervisor. The message *types* are generated
// from Rust (ADR-008) — see Envelope.ts et al. in this directory; this
// hand-written module is the TS-side encode/decode and the only place the
// protocol version literal lives on the TS side.

// The generated Envelope.ts/Message.ts import their siblings without an
// extension (ts-rs 10); the sidecar's bundler module resolution (tsconfig)
// resolves both those and the `.js` form below, keeping this file valid if the
// sidecar ever moves to a stricter resolver.
import type { Envelope } from "./Envelope.js";
import type { Message } from "./Message.js";

export type { Envelope } from "./Envelope.js";
export type { Message } from "./Message.js";

/** Current protocol version. Must match Rust `protocol::PROTOCOL_VERSION`. */
export const PROTOCOL_VERSION = 1;

/** Serialize an envelope to a single JSON line (no trailing newline). */
export function encode(env: Envelope): string {
  return JSON.stringify(env);
}

/**
 * Parse one JSON line into an [`Envelope`]. Throws if the line is not valid
 * JSON or is missing the required envelope fields. Returns a typed `Envelope`;
 * callers narrow on `.type`.
 */
export function decode(line: string): Envelope {
  const value: unknown = JSON.parse(line);
  if (!isEnvelope(value)) {
    throw new Error(`not a protocol envelope: ${line}`);
  }
  return value;
}

/** Build an envelope at the current protocol version. */
export function envelope(
  id: string,
  session: string | null,
  message: Message,
): Envelope {
  return { v: PROTOCOL_VERSION, id, session, ...message } as Envelope;
}

/**
 * Structural check that `value` is an [`Envelope`]: the required `v`, `id`,
 * `session` and `type` fields with the right primitive shapes, and a `type`
 * that is one of the known tags. Used by [`decode`] and to validate fixture
 * scenarios against the generated protocol.
 */
export function isEnvelope(value: unknown): value is Envelope {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  if (typeof v.v !== "number") return false;
  if (typeof v.id !== "string") return false;
  if (!(typeof v.session === "string" || v.session === null || v.session === undefined)) {
    return false;
  }
  return isMessageType(v.type);
}

/** The known `type` tags of [`Message`]. Kept in step with the Rust enum. */
const MESSAGE_TYPES = [
  "ready",
  "chat",
  "cancel",
  "chat_delta",
  "chat_done",
  "question",
  "answer",
  "spec_proposal",
  "proposal_decision",
  "run_start",
  "run_stop",
  "run_started",
  "iteration_started",
  "iteration_ended",
  "feed",
  "run_waiting",
  "run_ended",
  "run_question",
  "answer_run",
  "unblock_start",
  "claude_process",
  "error",
] as const;

function isMessageType(value: unknown): value is (typeof MESSAGE_TYPES)[number] {
  return typeof value === "string" && (MESSAGE_TYPES as readonly string[]).includes(value);
}
