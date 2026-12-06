// Fake-backend contract for every IPC command (task 038).
//
// The real command list is the `generate_handler![…]` in src-tauri/src/lib.rs.
// Each one must have a fake-backend handler (an unhandled command throws "no
// handler"), so an e2e can never pass against a command the fake does not serve.
// The commands not pinned by a domain contract test (plan chat answer/cancel/
// proposal, run control, unblock) are checked here: they return `()` in Rust,
// which Tauri serialises as `null`, except `external_loop_holder` (`Option<u32>`),
// and they record the same argument names `src/ipc/client.ts` sends.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, expect, test } from "vitest";

import {
  getLastAnswer,
  getLastDecision,
  getLastRunAnswer,
  handleCommand,
  resetFakeBackend,
  setExternalLock,
} from "../e2e/fake-backend";

afterEach(() => resetFakeBackend());

function registeredCommands(): string[] {
  const lib = readFileSync(resolve(__dirname, "../../src-tauri/src/lib.rs"), "utf8");
  const block = lib.match(/generate_handler!\[([\s\S]*?)\]/);
  if (!block) throw new Error("generate_handler! not found in lib.rs");
  return block[1]
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

test("lib.rs registers the IPC commands", () => {
  expect(registeredCommands().length).toBeGreaterThanOrEqual(24);
});

test("every registered command has a fake-backend handler", () => {
  const unhandled = registeredCommands().filter((cmd) => {
    try {
      handleCommand(cmd, { project: "/p", path: "/p", id: "x", answers: {}, text: "t", theme: "system" });
      return false;
    } catch (e) {
      return String(e).includes("no handler");
    } finally {
      resetFakeBackend();
    }
  });
  expect(unhandled).toEqual([]);
});

test("unit commands resolve to null like Rust's ()", () => {
  for (const cmd of ["cancel_plan_chat", "start_run", "stop_run", "start_unblock"]) {
    expect(handleCommand(cmd, { project: "/p" })).toBeNull();
  }
});

test("answer_plan_chat records {id, answers} and resolves to null", () => {
  expect(handleCommand("answer_plan_chat", { project: "/p", id: "q1", answers: { Q: "A" } })).toBeNull();
  expect(getLastAnswer()).toEqual({ id: "q1", answers: { Q: "A" } });
});

test("decide_plan_proposal records {id, accept, message} and resolves to null", () => {
  expect(
    handleCommand("decide_plan_proposal", { project: "/p", id: "p1", accept: false, message: "no" }),
  ).toBeNull();
  expect(getLastDecision()).toEqual({ id: "p1", accept: false, message: "no" });
});

test("answer_run records {id, answers} and resolves to null", () => {
  expect(handleCommand("answer_run", { project: "/p", id: "r1", answers: { Q: "B" } })).toBeNull();
  expect(getLastRunAnswer()).toEqual({ id: "r1", answers: { Q: "B" } });
});

test("external_loop_holder is a pid or null (Option<u32>)", () => {
  expect(handleCommand("external_loop_holder", { path: "/p" })).toBeNull();
  setExternalLock(4242);
  expect(handleCommand("external_loop_holder", { path: "/p" })).toBe(4242);
});
