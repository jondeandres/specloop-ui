import { expect, test, type Page } from "@playwright/test";

import { expectNoSeriousA11yIssues } from "./axe";
import { fixturePath, type FixtureWorkspace } from "./fixture-paths";
import type { ChatMessage } from "../../src/ipc/types/ChatMessage";

// R2 + R12 (task 016) — the Plan chat (prototype S2), driven against the fake
// backend (ADR-005). The fake persists the conversation and streams a scripted
// reply as `plan-chat-*` events, so these exercise streaming, the busy state +
// Cancel, history reload (restart), resume, and the a11y check.

type FakeControls = {
  resetFakeBackend: () => void;
  setNextFolderPick: (path: string | null) => void;
  setNextChatReply: (reply: { deltas: string[]; session_id: string }) => void;
  seedChat: (project: string, messages: ChatMessage[], sessionId?: string) => void;
  lastChatResume: () => string | null;
};

function fake(page: Page) {
  return {
    async reset() {
      await page.evaluate(() => {
        (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend.resetFakeBackend();
      });
    },
    async setNextFolderPick(path: string) {
      await page.evaluate((p) => {
        (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend.setNextFolderPick(p);
      }, path);
    },
    async setNextChatReply(reply: { deltas: string[]; session_id: string }) {
      await page.evaluate((r) => {
        (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend.setNextChatReply(r);
      }, reply);
    },
    async seedChat(project: string, messages: ChatMessage[], sessionId?: string) {
      await page.evaluate(
        ([p, m, s]) => {
          (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend.seedChat(
            p as string,
            m as ChatMessage[],
            s as string | undefined,
          );
        },
        [project, messages, sessionId] as const,
      );
    },
    lastChatResume() {
      return page.evaluate(() =>
        (window as unknown as { __fakeBackend: FakeControls }).__fakeBackend.lastChatResume(),
      );
    },
  };
}

async function waitForFakeBackend(page: Page): Promise<void> {
  await page.waitForFunction(() => Boolean((window as unknown as { __fakeBackend?: unknown }).__fakeBackend));
}

/** Open a fixture workspace (enters its shell) and land on Plan › Chat. */
async function openPlanChat(page: Page, fixture: FixtureWorkspace): Promise<void> {
  await fake(page).setNextFolderPick(fixturePath(fixture));
  await page.getByRole("button", { name: "Open project" }).first().click();
  // Plan is the default section; the chat sub-tab is the default sub-tab.
  await expect(page.getByTestId("plan-chat")).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await waitForFakeBackend(page);
  await fake(page).reset();
});

test("[T016] Plan has the Chat/Spec/Architecture sub-tabs and shows the chat panel", async ({ page }) => {
  await openPlanChat(page, "spec-only");
  await expect(page.getByTestId("plan-tab-chat")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("plan-tab-spec")).toBeVisible();
  await expect(page.getByTestId("plan-tab-arch")).toBeVisible();
  await expect(page.getByTestId("plan-chat")).toBeVisible();
});

test("[T016] a message streams the agent's reply in, with a busy state and Cancel while it works", async ({
  page,
}) => {
  await openPlanChat(page, "spec-only");
  // A multi-chunk reply so streaming is observable.
  await fake(page).setNextChatReply({ deltas: ["Drafting ", "R12", "…"], session_id: "sdk-1" });

  await page.getByLabel("Message").fill("Add an R12 UI section");
  await page.getByTestId("chat-send").click();

  // The user message appears immediately.
  await expect(page.getByTestId("chat-user")).toContainText("Add an R12 UI section");
  // Busy: Cancel (Esc) is shown while the agent works.
  await expect(page.getByTestId("chat-cancel")).toBeVisible();

  // The assistant reply streams to completion.
  await expect(page.getByTestId("chat-assistant")).toContainText("Drafting R12…");
  // Turn finished: back to the Send button, no Cancel.
  await expect(page.getByTestId("chat-send")).toBeVisible();
  await expect(page.getByTestId("chat-cancel")).toHaveCount(0);
});

test("[T016] history and the agent's context survive a reload; the next turn resumes the stored session", async ({
  page,
}) => {
  const project = fixturePath("spec-only");
  // Seed a prior conversation + stored SDK session (as a restart would restore).
  await fake(page).seedChat(
    project,
    [
      { role: "user", text: "first message", at: "t" },
      { role: "assistant", text: "first reply", at: "t" },
    ],
    "sdk-prev",
  );

  await openPlanChat(page, "spec-only");
  // The stored history reloaded.
  await expect(page.getByTestId("chat-user")).toContainText("first message");
  await expect(page.getByTestId("chat-assistant")).toContainText("first reply");

  // A new turn passes the stored session id back as the resume (prior context).
  await fake(page).setNextChatReply({ deltas: ["ok"], session_id: "sdk-next" });
  await page.getByLabel("Message").fill("continue");
  await page.getByTestId("chat-send").click();
  await expect(page.getByTestId("chat-assistant").last()).toContainText("ok");
  expect(await fake(page).lastChatResume()).toBe("sdk-prev");
});

test("[T016] Cancel aborts the turn: no reply is committed and the input returns", async ({ page }) => {
  await openPlanChat(page, "spec-only");
  // A long reply so there is time to cancel before `done`.
  await fake(page).setNextChatReply({
    deltas: ["a", "b", "c", "d", "e", "f", "g", "h"],
    session_id: "sdk-x",
  });

  await page.getByLabel("Message").fill("do something");
  await page.getByTestId("chat-send").click();
  await expect(page.getByTestId("chat-cancel")).toBeVisible();
  await page.getByTestId("chat-cancel").click();

  // Back to idle, and no assistant message was committed.
  await expect(page.getByTestId("chat-send")).toBeVisible();
  await expect(page.getByTestId("chat-assistant")).toHaveCount(0);
});

test("[T016] a new project lands on an inviting empty chat (S2 empty)", async ({ page }) => {
  await openPlanChat(page, "spec-only");
  await expect(page.getByTestId("plan-chat-empty")).toBeVisible();
  await expect(page.getByTestId("plan-chat-empty")).toContainText("Start with the spec");
});

test("[T016] S2 has no serious accessibility issues in light and dark", async ({ page }) => {
  await openPlanChat(page, "spec-only");
  await expectNoSeriousA11yIssues(page, "S2 light");

  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
  await expectNoSeriousA11yIssues(page, "S2 dark");
});
