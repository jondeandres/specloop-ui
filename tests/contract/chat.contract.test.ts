// Rust ↔ TS contract for the plan-chat fake backend (R2, task 016).
//
// The real `read_plan_chat`/`send_plan_chat` return `ChatMessage`/`ChatMessage[]`
// (generated from Rust). This checks the fake backend serves the same shapes and
// that its scripted-reply control (`setNextChatReply`) drives the resume id the
// next send passes back — the seam the e2e relies on.

import { afterEach, expect, test } from "vitest";

import { handleCommand, lastChatResume, resetFakeBackend, seedChat } from "../e2e/fake-backend";
import type { ChatMessage } from "../../src/ipc/types/ChatMessage";

afterEach(() => resetFakeBackend());

function isChatMessage(value: unknown): value is ChatMessage {
  if (typeof value !== "object" || value === null) return false;
  const m = value as Record<string, unknown>;
  return (m.role === "user" || m.role === "assistant") && typeof m.text === "string" && typeof m.at === "string";
}

test("read_plan_chat is an empty array for a project with no history", () => {
  const log = handleCommand("read_plan_chat", { project: "/p" });
  expect(Array.isArray(log)).toBe(true);
  expect(log).toEqual([]);
});

test("send_plan_chat persists and returns the user message as a ChatMessage", () => {
  const msg = handleCommand("send_plan_chat", { project: "/p", text: "hi" });
  expect(isChatMessage(msg)).toBe(true);
  expect(msg).toMatchObject({ role: "user", text: "hi" });

  const log = handleCommand("read_plan_chat", { project: "/p" }) as ChatMessage[];
  expect(log[0]).toMatchObject({ role: "user", text: "hi" });
  expect(log.every(isChatMessage)).toBe(true);
});

test("a stored session id is passed back as the resume on the next send", () => {
  seedChat("/p", [], "sdk-prev");
  handleCommand("send_plan_chat", { project: "/p", text: "again" });
  expect(lastChatResume()).toBe("sdk-prev");
});
