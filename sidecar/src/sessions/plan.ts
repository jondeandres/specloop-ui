// Plan session (R2, ADR-001). Runs one chat turn against the installed `claude`
// through `@anthropic-ai/claude-agent-sdk`'s `query()`: cwd = the workspace,
// `settingSources: ["user","project"]` (CLAUDE.md, skills, the Specloop
// plugin), `pathToClaudeCodeExecutable` = the resolved `claude`, and `resume` =
// the session's stored SDK id so the agent keeps its prior context across turns
// and restarts.
//
// The turn streams: assistant `text_delta`s become `chat_delta` protocol
// messages as they arrive; when the turn's `result` lands we emit `chat_done`
// carrying the SDK `session_id` for the host to persist. Cancel aborts the
// turn's `AbortController`, which throws an `AbortError` out of the SDK's async
// iterator — a cancel, not an error.
//
// `query` is injected so the Vitest suite drives the session with a recorded
// SDK stream (design.md → Validation layer 2: the SDK is the faked boundary,
// not the logic under test). The real sidecar passes the SDK's `query`.

import type { Message } from "../protocol/codec.js";
import type { ChatPayload } from "../protocol/ChatPayload.js";
import type { CanUseToolFn } from "../policy/questions.js";
import type { PreToolUseInput, SpecHoldOutput } from "../policy/specHold.js";

/**
 * The slice of the SDK's `query()` the plan session relies on: called with a
 * single-turn prompt and options, returning an async iterable of SDK messages.
 * Typed structurally (not against the SDK's full `Options`) so the recorded-
 * stream tests need only the fields we read, and so a minor SDK version bump
 * that only adds fields cannot break the build.
 */
export type QueryFn = (params: { prompt: string; options: QueryOptions }) => AsyncIterable<SdkMessage>;

/**
 * The spec-hold `PreToolUse` hook callback, in the SDK's `HookCallback` shape
 * (ADR-013). Typed structurally so a minor SDK bump cannot break the build. The
 * host holds the decision; the callback may wait a long time, so the matcher's
 * timeout is generous (see {@link SPEC_HOLD_TIMEOUT_SECONDS}).
 */
export type SpecHoldHookFn = (
  input: PreToolUseInput,
  toolUseId: string | undefined,
  options: { signal: AbortSignal },
) => Promise<SpecHoldOutput>;

/** A `PreToolUse` hook matcher the plan session registers (SDK `HookCallbackMatcher`). */
export interface HookMatcher {
  matcher: string;
  hooks: SpecHoldHookFn[];
  timeout: number;
  /** "block": a hook that throws or times out blocks the tool, never allows it. */
  onFailure: "block";
}

/**
 * How long (seconds) the spec-hold hook may wait for the user's accept/reject
 * before the matcher times out. A day: approval is a human decision and a
 * timed-out hook blocks the edit (`onFailure: "block"`), so a long window is
 * safe and just avoids falsely failing a slow-to-answer user.
 */
export const SPEC_HOLD_TIMEOUT_SECONDS = 24 * 60 * 60;

/** The `query()` options the plan session sets (ADR-001). */
export interface QueryOptions {
  cwd: string;
  settingSources: Array<"user" | "project" | "local">;
  pathToClaudeCodeExecutable: string;
  includePartialMessages: true;
  // The plan session uses "default"; the loop runner (task 026) reuses these
  // options with "auto" (ADR-002), so the type covers both.
  permissionMode: "default" | "auto";
  /** Holds `AskUserQuestion` for the user (R9); allows every other tool. */
  canUseTool?: CanUseToolFn;
  /**
   * Programmatic hooks. The plan session registers the spec-hold `PreToolUse`
   * hook here (ADR-013) so the hold runs before the workspace's allow rules.
   */
  hooks?: { PreToolUse: HookMatcher[] };
  resume?: string;
  abortController: AbortController;
}

/**
 * The SDK messages the plan session reads. We depend only on the two documented
 * shapes we act on — a partial-message `stream_event` with a text delta, and the
 * turn's `result` (which carries `session_id`) — and ignore everything else, so
 * tool-use, system and other messages pass through without being surfaced
 * (S2: "tool use is not shown"). `session_id` is on every message, so we read it
 * from the result.
 */
export interface SdkMessage {
  /** Message kind: we act on `"stream_event"` (text deltas) and `"result"`. */
  type: string;
  /** Present on every SDK message; we read it off the `result`. */
  session_id?: string;
  /** On a `stream_event`: the Anthropic streaming event carrying text deltas. */
  event?: { type: string; delta?: { type: string; text?: string } };
}

/** Build the `query()` options for one plan turn from the chat payload. */
export function planOptions(
  payload: ChatPayload,
  abortController: AbortController,
  canUseTool?: CanUseToolFn,
  specHold?: SpecHoldHookFn,
): QueryOptions {
  const options: QueryOptions = {
    cwd: payload.cwd,
    settingSources: ["user", "project"],
    pathToClaudeCodeExecutable: payload.claude_path,
    includePartialMessages: true,
    permissionMode: "default",
    abortController,
  };
  if (canUseTool) options.canUseTool = canUseTool;
  if (specHold) {
    // Register the spec hold before the workspace's allow rules (ADR-013).
    // onFailure "block" so a failed/timed-out hook never lets a spec edit through.
    options.hooks = {
      PreToolUse: [
        {
          matcher: "Edit|Write|MultiEdit|Bash",
          hooks: [specHold],
          timeout: SPEC_HOLD_TIMEOUT_SECONDS,
          onFailure: "block",
        },
      ],
    };
  }
  if (payload.resume) options.resume = payload.resume;
  return options;
}

/**
 * Run one plan turn. Streams `chat_delta` messages for each assistant text
 * chunk and finishes with a single `chat_done` carrying the SDK session id.
 *
 * - `query` is the SDK's `query()` (or a fake over a recorded stream).
 * - `emit` sends a protocol [`Message`] back to the host; the caller wraps it
 *   in an envelope with the session id. `chat_delta`/`chat_done`/`error` only.
 * - `signal.abortController` cancels the turn: on abort we stop silently (no
 *   `error`), because the user asked for it.
 *
 * A genuine failure (the SDK threw for any reason other than an abort) is
 * surfaced as one `error` message; the turn ends either way.
 */
export async function runPlanTurn(
  query: QueryFn,
  payload: ChatPayload,
  emit: (message: Message) => void,
  abortController: AbortController = new AbortController(),
  canUseTool?: CanUseToolFn,
  specHold?: SpecHoldHookFn,
): Promise<void> {
  const options = planOptions(payload, abortController, canUseTool, specHold);
  let sessionId: string | undefined;
  try {
    for await (const message of query({ prompt: payload.text, options })) {
      if (message.session_id) sessionId = message.session_id;
      const event = message.event;
      if (message.type === "stream_event" && event) {
        if (event.type === "content_block_delta" && event.delta?.type === "text_delta") {
          const text = event.delta.text ?? "";
          if (text.length > 0) emit({ type: "chat_delta", payload: { text } });
        }
      }
    }
  } catch (err) {
    // An abort (the user hit Cancel) is not an error: end the turn quietly.
    if (abortController.signal.aborted || isAbortError(err)) return;
    emit({ type: "error", payload: { message: errorMessage(err) } });
    return;
  }
  // The turn completed: hand the host the session id so it can resume next time.
  emit({ type: "chat_done", payload: { session_id: sessionId ?? "" } });
}

/** Whether a thrown value is the SDK's abort error (see its troubleshooting). */
function isAbortError(err: unknown): boolean {
  if (err instanceof Error) {
    if (err.name === "AbortError") return true;
    return /aborted/i.test(err.message);
  }
  return false;
}

/** A human-readable message for an unknown thrown value. */
function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}
