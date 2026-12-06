// Run-side questions (R9, prototype S7c). A loop iteration (`/specloop:run-next`
// or `/specloop:unblock`) may call `AskUserQuestion`; unlike the Plan chat the
// answer must flow back into the *run* and the Q&A must land in the activity
// feed. This wraps the shared `createQuestionController` so the loop:
//   - emits `run_question` (a distinct tag from the Plan `question`, so the host
//     routes it to the Implementation question area, not the chat), and
//   - records the asked question and the chosen answer as feed entries (ADR-004),
//     so they stay visible in the feed after the run continues.
// One controller lives per run; the SDK asks one question at a time, so a single
// pending answer is enough (same invariant as the plan controller).

import type { Message } from "../protocol/codec.js";
import {
  ASK_USER_QUESTION,
  createQuestionController,
  extractQuestions,
  type CanUseToolFn,
  type QuestionController,
} from "../policy/questions.js";
import type { FeedSink } from "./iteration.js";

/** A run's question controller: the SDK `canUseTool` plus answer/abort for the host. */
export interface RunQuestionController {
  canUseTool: CanUseToolFn;
  /** Deliver the host's `answer_run`; resolves the held call so the run continues. */
  provideAnswer(answers: Record<string, string>): void;
  /** Abort a pending question (the run was stopped). */
  abort(): void;
}

/**
 * Build the run's question controller. `emit` sends a protocol message to the
 * host; `feed` is the run's feed sink, so the asked question and the answer are
 * condensed into the activity feed. `currentIteration` is read when a question
 * is asked / answered so the feed entry is grouped under the right iteration.
 */
export function createRunQuestionController(
  emit: (message: Message) => void,
  feed: FeedSink | undefined,
  currentIteration: () => number,
): RunQuestionController {
  // The inner controller emits a plain `question`; we relabel it to `run_question`
  // on the way out and append a feed entry for the asked question.
  const inner: QuestionController = createQuestionController((message) => {
    if (message.type === "question") {
      emit({ type: "run_question", payload: message.payload });
      feedQuestion(message.payload.questions);
    } else {
      emit(message);
    }
  });

  function feedQuestion(questions: { header: string; question: string }[]): void {
    if (!feed) return;
    const first = questions[0];
    const text = first ? `Asked: ${first.header || first.question}` : "Asked a question";
    const detail = questions.map((q) => `${q.header}\n${q.question}`).join("\n\n");
    feed.emit({
      iteration: currentIteration(),
      task: feed.condenser.currentTask(),
      kind: "question",
      text,
      detail,
    });
  }

  const canUseTool: CanUseToolFn = async (toolName, input) => {
    const result = await inner.canUseTool(toolName, input);
    // Only `AskUserQuestion` was held + answered; record the answer in the feed.
    if (toolName === ASK_USER_QUESTION && result.behavior === "allow") {
      const answers = (result.updatedInput?.answers ?? {}) as Record<string, string>;
      feedAnswer(input, answers);
    }
    return result;
  };

  function feedAnswer(input: Record<string, unknown>, answers: Record<string, string>): void {
    if (!feed) return;
    const questions = extractQuestions(input);
    const values = questions
      .map((q) => answers[q.question])
      .filter((v): v is string => typeof v === "string" && v.length > 0);
    const text = values.length > 0 ? `Answered: ${values.join("; ")}` : "Answered";
    feed.emit({
      iteration: currentIteration(),
      task: feed.condenser.currentTask(),
      kind: "answer",
      text,
    });
  }

  return {
    canUseTool,
    provideAnswer: inner.provideAnswer,
    abort: inner.abort,
  };
}
