// Unblock session (R9, prototype S7d). "Resolve" in the Implementation view runs
// `/specloop:unblock` once in a fresh session so the user can answer the open
// questions recorded in `tasks/progress.yaml`. Unlike the build loop it:
//   - does NOT take the `files/loop.pid` lock or read `files/.loop-signal` (it is
//     not an iteration; it just records decisions), and
//   - surfaces its `AskUserQuestion` calls through the same `run_question` path as
//     a run (createRunQuestionController), so the UI reuses the one question area.
// It bookends the session with `run_started`/`run_ended` so the Implementation
// view treats it as a short run (the "Waiting for you" pill, then the banner).

import type { Message } from "../protocol/codec.js";
import type { ChatPayload } from "../protocol/ChatPayload.js";
import type { QueryFn } from "./plan.js";
import { createCondenser } from "../condenser/condenser.js";
import { runIteration, type FeedSink } from "../loop/iteration.js";
import { createRunQuestionController, type RunQuestionController } from "../loop/questions.js";
import { fsWorkspace } from "../loop/workspace.js";

/** The prompt the unblock session runs — the plugin's resolve-blockers skill. */
export const UNBLOCK_PROMPT = "/specloop:unblock";

/** A running unblock session: its question controller + a cooperative stop. */
export interface UnblockSession {
  questions: RunQuestionController;
  /** Stop the session (abort the SDK turn); the session ends with `run_ended`. */
  stop(): void;
  /** Resolves when the session has ended (`run_ended` emitted). */
  done: Promise<void>;
}

/**
 * Start an unblock session for a project. Emits `run_started`, runs
 * `/specloop:unblock` once (recording its actions to the feed and holding any
 * `AskUserQuestion` for the host), then `run_ended`. `query` is injected so the
 * Vitest suite replays a recorded stream; the real sidecar passes the SDK's.
 * Returns the controller so the host routes `answer_run`/`cancel` to it.
 */
export function startUnblock(
  query: QueryFn,
  payload: ChatPayload,
  emit: (message: Message) => void,
  stamp: string,
  /** The sidecar's live `claude` child PIDs (ADR-014); omitted in tests. */
  listClaudeChildren?: (claudePath: string) => Promise<number[]>,
): UnblockSession {
  const workspace = fsWorkspace(payload.cwd);
  const feed: FeedSink = {
    condenser: createCondenser(),
    emit: (entry) =>
      emit({
        type: "feed",
        payload: {
          iteration: entry.iteration,
          task: entry.task,
          kind: entry.kind,
          text: entry.text,
          detail: entry.detail ?? null,
        },
      }),
  };
  const questions = createRunQuestionController(emit, feed, () => 1);
  const abort = new AbortController();

  emit({ type: "run_started" });
  const done = runIteration(
    query,
    {
      cwd: payload.cwd,
      claudePath: payload.claude_path,
      permissionMode: "default",
      abortController: abort,
      canUseTool: questions.canUseTool,
      onProcess: (pid, logPath) => emit({ type: "claude_process", payload: { pid, log_path: logPath } }),
      listClaude: listClaudeChildren ? () => listClaudeChildren(payload.claude_path) : undefined,
    },
    workspace,
    stamp,
    1,
    feed,
    UNBLOCK_PROMPT,
  ).then((result) => {
    questions.abort();
    const reason = result.ok ? "unblock session finished" : "unblock session ended";
    emit({ type: "run_ended", payload: { reason } });
  });

  return {
    questions,
    stop: () => abort.abort(),
    done,
  };
}
