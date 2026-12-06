import { describe, expect, it } from "vitest";

import { endState, isStopSignal, runBanner, runControl, waitingPillText } from "./control";

describe("runControl (R7, prototype S7a)", () => {
  const base = { done: 2, total: 10, unsyncedChanges: 0, lastSignal: null, externalLockHolder: null };

  it("labels Start before any work and Resume once a task is done", () => {
    expect(runControl({ ...base, done: 0 }).kind).toBe("start");
    expect(runControl({ ...base, done: 0 }).label).toBe("Start");
    expect(runControl({ ...base, done: 2 }).kind).toBe("resume");
    expect(runControl({ ...base, done: 2 }).label).toBe("Resume");
  });

  it("labels Resume when a run left a signal even with nothing done yet", () => {
    expect(runControl({ ...base, done: 0, lastSignal: "CHECKPOINT" }).kind).toBe("resume");
  });

  it("enables Start when tasks exist, are in sync, no external loop, work remains", () => {
    const c = runControl(base);
    expect(c.enabled).toBe(true);
    expect(c.reason).toBeNull();
  });

  it("disables with a reason when there are no tasks", () => {
    const c = runControl({ ...base, total: 0, done: 0 });
    expect(c.enabled).toBe(false);
    expect(c.reason).toMatch(/no tasks/i);
  });

  it("disables with a reason when tasks are out of sync", () => {
    const c = runControl({ ...base, unsyncedChanges: 1 });
    expect(c.enabled).toBe(false);
    expect(c.reason).toMatch(/out of sync/i);
  });

  it("disables with the PID when an external loop holds the lock", () => {
    const c = runControl({ ...base, externalLockHolder: 4321 });
    expect(c.enabled).toBe(false);
    expect(c.reason).toMatch(/already running .*4321/i);
  });

  it("disables Resume while open questions remain (R9, S7d)", () => {
    const c = runControl({ ...base, lastSignal: "BLOCKED", openQuestions: 1 });
    expect(c.kind).toBe("resume");
    expect(c.enabled).toBe(false);
    expect(c.reason).toMatch(/resolve the 1 open question/i);
  });

  it("re-enables Resume once the open questions are resolved (R9)", () => {
    const c = runControl({ ...base, lastSignal: "BLOCKED", openQuestions: 0 });
    expect(c.enabled).toBe(true);
    expect(c.reason).toBeNull();
  });

  it("disables when all tasks are done", () => {
    const c = runControl({ ...base, done: 10, total: 10 });
    expect(c.enabled).toBe(false);
    expect(c.reason).toMatch(/all tasks are done/i);
  });

  it("reports no tasks before out of sync when both hold", () => {
    const c = runControl({ ...base, total: 0, done: 0, unsyncedChanges: 3 });
    expect(c.reason).toMatch(/no tasks/i);
  });
});

describe("waitingPillText (ADR-010)", () => {
  const at = () => "14:05";
  it("reads a transient retry without a time", () => {
    expect(waitingPillText("retry", 0, at)).toBe("Retrying…");
  });
  it("reads a usage-limit reset until HH:MM", () => {
    expect(waitingPillText("usage_limit", 1, at)).toBe("Waiting for usage limit until 14:05");
  });
});

describe("runBanner (prototype S7d/e)", () => {
  it("colours and titles each signal distinctly", () => {
    expect(runBanner({ signal: "BLOCKED", reason: "task 6 blocked", error: false })).toEqual({
      key: "blocked",
      title: "Loop stopped: BLOCKED.",
      detail: "task 6 blocked",
    });
    expect(runBanner({ signal: "DONE", reason: "all done", error: false })).toEqual({
      key: "done",
      title: "Loop finished: DONE.",
      detail: "all done",
    });
    expect(runBanner({ signal: "CHECKPOINT", reason: "review", error: false }).key).toBe("checkpoint");
    expect(runBanner({ signal: "NEEDS_HUMAN", reason: "pick one", error: false }).key).toBe("waiting");
  });

  it("reads a plain stop as neutral", () => {
    const b = runBanner({ signal: null, reason: "stopped", error: false });
    expect(b.title).toMatch(/stopped/i);
    expect(b.key).toBe("todo");
  });

  it("reads an error as a red error banner", () => {
    const b = runBanner({ signal: null, reason: "claude exited — see files/logs/x.jsonl", error: true });
    expect(b.key).toBe("blocked");
    expect(b.title).toMatch(/error/i);
    expect(b.detail).toMatch(/files\/logs/);
  });
});

describe("endState (T037, prototype S7d/S7e)", () => {
  it("prefers this session's finished run", () => {
    const ended = { signal: null, reason: "stopped", error: false };
    expect(endState(ended, "BLOCKED", "x")).toBe(ended);
  });

  it("falls back to a persisted stop signal with its reason", () => {
    expect(endState(null, "BLOCKED", "task 002 is blocked")).toEqual({
      signal: "BLOCKED",
      reason: "task 002 is blocked",
      error: false,
    });
    expect(endState(null, "DONE", null)?.signal).toBe("DONE");
  });

  it("shows nothing for CONTINUE or no signal", () => {
    expect(endState(null, "CONTINUE", "next")).toBeNull();
    expect(endState(null, null, null)).toBeNull();
  });

  it("treats BLOCKED, NEEDS_HUMAN, CHECKPOINT and DONE as stop signals", () => {
    expect(["BLOCKED", "NEEDS_HUMAN", "CHECKPOINT", "DONE"].every((s) => isStopSignal(s as never))).toBe(true);
    expect(isStopSignal("CONTINUE")).toBe(false);
    expect(isStopSignal(null)).toBe(false);
  });
});
