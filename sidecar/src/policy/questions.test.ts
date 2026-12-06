import { describe, expect, test } from "vitest";

import type { Message } from "../protocol/codec.js";
import { ASK_USER_QUESTION, createQuestionController, extractQuestions } from "./questions.js";

// A single-select AskUserQuestion input in the SDK's shape.
const singleSelectInput = {
  questions: [
    {
      question: "Which database?",
      header: "Database",
      multiSelect: false,
      options: [
        { label: "SQLite", description: "Embedded, zero-config" },
        { label: "Postgres", description: "Server, richer" },
      ],
    },
  ],
};

describe("AskUserQuestion policy", () => {
  test("allows every tool other than AskUserQuestion unchanged (no question emitted)", async () => {
    const emitted: Message[] = [];
    const { canUseTool } = createQuestionController((m) => emitted.push(m));

    const input = { file_path: "/ws/docs/spec.md" };
    const result = await canUseTool("Edit", input);

    // Allow echoes the original input so the CLI's updatedInput check passes (033).
    expect(result).toEqual({ behavior: "allow", updatedInput: input });
    expect(emitted).toHaveLength(0);
  });

  test("emits a question for AskUserQuestion and waits for the answer", async () => {
    const emitted: Message[] = [];
    const ctrl = createQuestionController((m) => emitted.push(m));

    const pending = ctrl.canUseTool(ASK_USER_QUESTION, singleSelectInput);

    // A question message is emitted immediately, before any answer.
    expect(emitted).toHaveLength(1);
    expect(emitted[0].type).toBe("question");
    const payload = (emitted[0] as Extract<Message, { type: "question" }>).payload;
    expect(payload.questions[0].question).toBe("Which database?");
    expect(payload.questions[0].header).toBe("Database");
    expect(payload.questions[0].multi_select).toBe(false);
    expect(payload.questions[0].options.map((o) => o.label)).toEqual(["SQLite", "Postgres"]);

    // The call is still pending until the host answers.
    let settled = false;
    void pending.then(() => (settled = true));
    await Promise.resolve();
    expect(settled).toBe(false);

    // The host answers; the call resolves to allow with the answers in updatedInput.
    ctrl.provideAnswer({ "Which database?": "Postgres" });
    const result = await pending;

    expect(result.behavior).toBe("allow");
    expect((result as { behavior: "allow"; updatedInput?: Record<string, unknown> }).updatedInput).toEqual({
      ...singleSelectInput,
      answers: { "Which database?": "Postgres" },
    });
  });

  test("passes a multi-select comma-joined answer straight through", async () => {
    const ctrl = createQuestionController(() => {});
    const multiInput = {
      questions: [
        {
          question: "Which features?",
          header: "Features",
          multiSelect: true,
          options: [
            { label: "Auth", description: "" },
            { label: "Billing", description: "" },
            { label: "Search", description: "" },
          ],
        },
      ],
    };
    const pending = ctrl.canUseTool(ASK_USER_QUESTION, multiInput);
    ctrl.provideAnswer({ "Which features?": "Auth, Search" });
    const result = await pending;
    expect((result as { updatedInput: { answers: Record<string, string> } }).updatedInput.answers).toEqual({
      "Which features?": "Auth, Search",
    });
  });

  test("aborting a pending question rejects the held call as an abort", async () => {
    const ctrl = createQuestionController(() => {});
    const pending = ctrl.canUseTool(ASK_USER_QUESTION, singleSelectInput);
    ctrl.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });

  test("provideAnswer and abort are no-ops when nothing is waiting", () => {
    const ctrl = createQuestionController(() => {});
    expect(() => ctrl.provideAnswer({ q: "a" })).not.toThrow();
    expect(() => ctrl.abort()).not.toThrow();
  });
});

describe("extractQuestions", () => {
  test("reads text, header, multiSelect and options from the tool input", () => {
    const qs = extractQuestions(singleSelectInput);
    expect(qs).toEqual([
      {
        question: "Which database?",
        header: "Database",
        multiSelect: false,
        options: [
          { label: "SQLite", description: "Embedded, zero-config" },
          { label: "Postgres", description: "Server, richer" },
        ],
      },
    ]);
  });

  test("defaults missing fields so the host always gets a renderable shape", () => {
    const qs = extractQuestions({ questions: [{ question: "Q?" }] });
    expect(qs).toEqual([{ question: "Q?", header: "", multiSelect: false, options: [] }]);
  });

  test("yields an empty list when questions is absent or malformed", () => {
    expect(extractQuestions({})).toEqual([]);
    expect(extractQuestions({ questions: "nope" })).toEqual([]);
  });
});
