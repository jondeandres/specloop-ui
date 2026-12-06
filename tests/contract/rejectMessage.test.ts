// Shared reject-message contract (R4, ADR-012, task 025).
//
// When the user rejects a proposed spec edit, both the sidecar's canUseTool
// default (REJECT_MESSAGE) and the frontend's reject call (PROPOSAL_REJECT_MESSAGE)
// hand the agent the same text, and that text tells the agent to stop editing the
// spec and ask the user how to proceed. This pins them together so the two copies
// can never drift.

import { expect, test } from "vitest";

import { REJECT_MESSAGE } from "../../sidecar/src/policy/specProposal";
import { PROPOSAL_REJECT_MESSAGE } from "../../src/proposals/reject";

test("the sidecar and frontend reject messages are identical", () => {
  expect(PROPOSAL_REJECT_MESSAGE).toBe(REJECT_MESSAGE);
});

test("the reject message tells the agent to stop and ask the user", () => {
  expect(REJECT_MESSAGE).toContain("rejected");
  // Stop editing the spec…
  expect(REJECT_MESSAGE).toMatch(/do not make further changes to docs\/spec\.md/i);
  // …and ask the user how to proceed.
  expect(REJECT_MESSAGE).toMatch(/ask the user/i);
});
