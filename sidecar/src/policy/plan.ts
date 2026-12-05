// The plan session's combined `canUseTool` policy (ADR-001/003). A plan turn
// has two things to hold for the user: `AskUserQuestion` (R9) and `Edit`/`Write`
// on `docs/spec.md` (R4). This composes the two controllers into the single
// `canUseTool` the SDK takes, dispatching each tool call to the controller that
// owns it and allowing everything else. Keeping the composition here lets
// `index.ts` wire one object per turn and route `answer`/`proposal_decision`
// envelopes to the right controller.

import type { Message } from "../protocol/codec.js";
import type { CanUseToolFn } from "./questions.js";
import { ASK_USER_QUESTION, createQuestionController, type QuestionController } from "./questions.js";
import { createProposalController, type ProposalController, type ReadFileFn } from "./specProposal.js";

/** A plan turn's full tool policy: the SDK `canUseTool` plus the two seams. */
export interface PlanPolicy {
  /** Pass to the SDK as the turn's `canUseTool`. */
  canUseTool: CanUseToolFn;
  /** Holds `AskUserQuestion`; resolved by a host `answer` (R9). */
  questions: QuestionController;
  /** Holds spec `Edit`/`Write`; resolved by a host `proposal_decision` (R4). */
  proposals: ProposalController;
}

/**
 * Build the plan policy for one turn. `emit` sends a protocol message to the
 * host (the caller stamps the turn's id/session); `readFile` reads a workspace
 * file relative to the turn's `cwd` (for the proposal diff's `before`/`after`).
 */
export function createPlanPolicy(emit: (message: Message) => void, readFile: ReadFileFn): PlanPolicy {
  const questions = createQuestionController(emit);
  const proposals = createProposalController(emit, readFile);

  const canUseTool: CanUseToolFn = (toolName, input) => {
    if (toolName === ASK_USER_QUESTION) return questions.canUseTool(toolName, input);
    // Edit/Write/Bash go to the spec policy; it allows the ones that do not
    // touch docs/spec.md, so everything else falls through to allow too.
    return proposals.canUseTool(toolName, input);
  };

  return { canUseTool, questions, proposals };
}
