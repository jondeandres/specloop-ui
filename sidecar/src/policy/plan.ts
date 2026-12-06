// The plan session's combined tool policy (ADR-001/003/013). A plan turn has two
// things to hold for the user: `AskUserQuestion` (R9) and `Edit`/`Write` on
// `docs/spec.md` (R4). The question hold stays in `canUseTool`. The spec hold
// moved to a `PreToolUse` hook (ADR-013): claude applies the workspace's allow
// rules (`Edit(docs/**)`) before `canUseTool`, so a hook — which runs first — is
// the only place the hold cannot be bypassed. This composes both: `canUseTool`
// holds `AskUserQuestion` and allows everything else (echoing the input, 033),
// and `specHold` is the hook the plan session registers. Keeping the composition
// here lets `index.ts` wire one object per turn and route `answer`/
// `proposal_decision` envelopes to the right controller.

import type { Message } from "../protocol/codec.js";
import { createQuestionController, type QuestionController } from "./questions.js";
import { createSpecHoldController, type SpecHoldController } from "./specHold.js";
import type { ReadFileFn } from "./specProposal.js";

/** A plan turn's full tool policy: the SDK `canUseTool`, the spec-hold hook, and their seams. */
export interface PlanPolicy {
  /** Pass to the SDK as the turn's `canUseTool` (holds `AskUserQuestion`, R9). */
  questions: QuestionController;
  /** Holds spec `Edit`/`Write`; resolved by a host `proposal_decision` (R4, ADR-013). */
  proposals: SpecHoldController;
}

/**
 * Build the plan policy for one turn. `emit` sends a protocol message to the
 * host (the caller stamps the turn's id/session); `readFile` reads a workspace
 * file relative to the turn's `cwd` (for the proposal diff's `before`/`after`).
 */
export function createPlanPolicy(emit: (message: Message) => void, readFile: ReadFileFn): PlanPolicy {
  const questions = createQuestionController(emit);
  const proposals = createSpecHoldController(emit, readFile);
  return { questions, proposals };
}
