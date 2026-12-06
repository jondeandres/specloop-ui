// AskUserQuestion policy (R2/R9, ADR-001). The Agent SDK calls `canUseTool`
// before each tool runs; for `AskUserQuestion` we hold the call, emit a
// `question` protocol message to the host, and wait for the user's answer. When
// it arrives we return `{ behavior: "allow", updatedInput: { questions,
// answers } }` so the SDK resolves the tool to that answer and the agent
// continues the turn (the SDK's documented way to answer the tool). Every other
// tool is allowed unchanged — the workspace's own settings and permission mode
// still apply (ADR-001).
//
// One plan turn runs one `query()`, so one `QuestionController` lives per turn.
// A question is emitted with the turn's envelope id and session; the host sends
// the answer back on the same id, and the controller resolves the held promise.
// Multiple questions in a turn are sequential (the SDK awaits each `canUseTool`
// before the next), so a single pending answer at a time is enough.

import type { Message } from "../protocol/codec.js";

/** The name of the built-in tool the agent uses to ask the user. */
export const ASK_USER_QUESTION = "AskUserQuestion";

/**
 * The `canUseTool` signature the plan session passes to the SDK. Typed
 * structurally (not against the SDK's `CanUseTool`) so the tests need only the
 * fields we read and a minor SDK bump that only adds fields cannot break us.
 * Returning `{ behavior: "allow", updatedInput? }` lets the tool run (with the
 * substituted input); `{ behavior: "deny", message }` blocks it.
 */
export type CanUseToolFn = (
  toolName: string,
  input: Record<string, unknown>,
) => Promise<PermissionResult>;

/**
 * What `canUseTool` returns: allow or deny. `updatedInput` is REQUIRED on allow —
 * the installed `claude` validates the host's reply against the tool's own input
 * schema whenever `behavior === "allow"`, so a bare allow with no `updatedInput`
 * makes the tool call fail with a schema error (task 033). Echo the original input when
 * the policy is not rewriting it; a bare allow is deliberately a type error here.
 * (The SDK's own `PermissionResult` marks this optional; we tighten it.)
 */
export type PermissionResult =
  | { behavior: "allow"; updatedInput: Record<string, unknown> }
  | { behavior: "deny"; message: string };

/** One option in a question, as the host renders it. */
export interface PolicyOption {
  label: string;
  description: string;
}

/** One question extracted from the `AskUserQuestion` input. */
export interface PolicyQuestion {
  question: string;
  header: string;
  options: PolicyOption[];
  multiSelect: boolean;
}

/**
 * A turn's question policy: its `canUseTool` for the SDK and `provideAnswer` for
 * the host's `answer` message.
 */
export interface QuestionController {
  /** Pass to the SDK as `canUseTool`. */
  canUseTool: CanUseToolFn;
  /**
   * Deliver the host's answer (question text → answer string) for the pending
   * question. Resolves the held `canUseTool`; a no-op if nothing is waiting.
   */
  provideAnswer(answers: Record<string, string>): void;
  /**
   * Abort a pending question (the turn was cancelled). The held `canUseTool`
   * rejects so the SDK tears the turn down as an abort; a no-op if idle.
   */
  abort(): void;
}

/**
 * Build a question controller. `emitQuestion` sends a `question` protocol
 * message to the host (the caller stamps the turn's envelope id + session).
 */
export function createQuestionController(emitQuestion: (message: Message) => void): QuestionController {
  // The resolver/rejecter of the currently-held `AskUserQuestion` call, if any.
  let pending: { resolve: (answers: Record<string, string>) => void; reject: (err: Error) => void } | null = null;

  const canUseTool: CanUseToolFn = async (toolName, input) => {
    if (toolName !== ASK_USER_QUESTION) {
      // Everything else runs under the workspace's own settings (ADR-001). Echo
      // the original input unchanged so the CLI's updatedInput check passes (033).
      return { behavior: "allow", updatedInput: input };
    }
    const questions = extractQuestions(input);
    emitQuestion({ type: "question", payload: { questions: toProtocol(questions) } });
    const answers = await new Promise<Record<string, string>>((resolve, reject) => {
      pending = { resolve, reject };
    });
    // Hand the SDK the question's own shape with the answers filled in, the
    // documented `AskUserQuestion` result.
    return { behavior: "allow", updatedInput: { ...input, answers } };
  };

  function provideAnswer(answers: Record<string, string>): void {
    const waiting = pending;
    pending = null;
    waiting?.resolve(answers);
  }

  function abort(): void {
    const waiting = pending;
    pending = null;
    waiting?.reject(makeAbortError());
  }

  return { canUseTool, provideAnswer, abort };
}

/**
 * Pull the questions out of the `AskUserQuestion` tool input. The SDK types them
 * as a large discriminated union (1–4 questions × 2–4 options); we read the
 * common fields structurally and default the ones a malformed call might omit,
 * so the host always gets a renderable shape.
 */
export function extractQuestions(input: Record<string, unknown>): PolicyQuestion[] {
  const raw = Array.isArray(input.questions) ? input.questions : [];
  return raw.map((q) => {
    const item = (q ?? {}) as Record<string, unknown>;
    const options = Array.isArray(item.options) ? item.options : [];
    return {
      question: typeof item.question === "string" ? item.question : "",
      header: typeof item.header === "string" ? item.header : "",
      multiSelect: item.multiSelect === true,
      options: options.map((o) => {
        const opt = (o ?? {}) as Record<string, unknown>;
        return {
          label: typeof opt.label === "string" ? opt.label : "",
          description: typeof opt.description === "string" ? opt.description : "",
        };
      }),
    };
  });
}

/** Convert to the protocol's `QuestionItem[]` (snake_case `multi_select`). */
function toProtocol(questions: PolicyQuestion[]) {
  return questions.map((q) => ({
    question: q.question,
    header: q.header,
    multi_select: q.multiSelect,
    options: q.options.map((o) => ({ label: o.label, description: o.description })),
  }));
}

/** An `AbortError` matching what the SDK iterator throws, so the turn ends as a cancel. */
function makeAbortError(): Error {
  const err = new Error("Operation aborted");
  err.name = "AbortError";
  return err;
}
