import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  bashOutcome,
  commitTag,
  createCondenser,
  MAX_DETAIL,
  shortCommand,
  taskFromText,
  taskStatusFromText,
  validatorVerdict,
  type FeedEntry,
} from "./condenser.js";

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "../../../tests/fixtures/sdk");

/** Replay a recorded JSONL iteration through the condenser and collect its entries. */
function condense(file: string): FeedEntry[] {
  const lines = readFileSync(join(fixtures, file), "utf8").trim().split("\n");
  const condenser = createCondenser();
  const out: FeedEntry[] = [];
  for (const line of lines) {
    out.push(...condenser.push(JSON.parse(line), 1));
  }
  return out;
}

describe("condenser — synthetic complete iteration", () => {
  const entries = condense("condenser-iteration.jsonl");

  it("maps each main action to one short line, in order", () => {
    const texts = entries.map((e) => `${e.kind}:${e.text}`);
    expect(texts).toEqual([
      "say:Picking the next task: 010. Resolver first, then the settings panel.",
      "edit:Edited `src-tauri/src/tools.rs`",
      "run:Ran cargo test --manifest-path src-tauri/Cargo.toml tools: 9 passed",
      "tool:Used Read",
      "validator:Validator: PASS",
      "commit:Committed [T010]",
      "status:Task 010: done",
    ]);
  });

  it("groups entries under the announced task once it is known", () => {
    // The first line names task 010; everything from it on is grouped there.
    expect(entries.every((e) => e.task === "010")).toBe(true);
  });

  it("drops thinking and raw output (no `result`/`system`/`thinking` entries)", () => {
    // The fixture has a system init, a thinking block and a final result line;
    // none of them produced a feed entry.
    expect(entries).toHaveLength(7);
    expect(entries.some((e) => /reason about the approach/.test(e.text))).toBe(false);
  });

  it("keeps the validator and commit detail but caps it", () => {
    const validator = entries.find((e) => e.kind === "validator")!;
    expect(validator.detail).toContain("VERDICT: PASS");
    expect((validator.detail ?? "").length).toBeLessThanOrEqual(MAX_DETAIL);
  });
});

describe("condenser — real recorded iteration (ADR-011)", () => {
  // A genuine Agent SDK stream recorded by scripts/record-iteration.mjs, trimmed
  // to the messages the condenser acts on. It proves the rules handle the real
  // message shapes (assistant text/tool_use, user tool_result with is_error).
  const entries = condense("run-next-real.jsonl");

  it("produces grouped entries from the real stream", () => {
    expect(entries.length).toBeGreaterThan(0);
    // The first assistant line names the task ("Starting 001: …").
    expect(entries[0].task).toBe("001");
  });

  it("recognises the real Edit tool_use shape", () => {
    expect(entries.some((e) => e.kind === "edit" && /greet\.js/.test(e.text))).toBe(true);
  });

  it("marks a failed Bash from the real is_error tool_result", () => {
    const ran = entries.find((e) => e.kind === "run");
    expect(ran).toBeDefined();
    // The recorded `node greet.test.js` was blocked (is_error), so it reads "failed".
    expect(ran!.text).toMatch(/failed/);
  });

  it("never surfaces raw tool output as an entry", () => {
    // Read's file contents and Edit's success string must not become feed text.
    expect(entries.some((e) => /export const greet/.test(e.text))).toBe(false);
    expect(entries.some((e) => /updated successfully/.test(e.text))).toBe(false);
  });
});

describe("condenser — the validator rule matches Agent and Task (ADR-011)", () => {
  // A tool_use folds its outcome into the entry returned when the tool_use was
  // seen, so keep that reference and feed the matching tool_result afterwards.
  function validatorEntry(toolName: string): FeedEntry | undefined {
    const condenser = createCondenser();
    const [entry] = condenser.push(
      {
        type: "assistant",
        message: {
          role: "assistant",
          content: [
            { type: "tool_use", id: "v", name: toolName, input: { subagent_type: "specloop:validator" } },
          ],
        },
      },
      1,
    );
    condenser.push(
      {
        type: "user",
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "v", content: "VERDICT: PASS" }],
        },
      },
      1,
    );
    return entry;
  }

  it("matches the Agent tool name", () => {
    expect(validatorEntry("Agent")?.text).toBe("Validator: PASS");
  });

  it("matches the Task tool name", () => {
    expect(validatorEntry("Task")?.text).toBe("Validator: PASS");
  });

  it("reports FAIL on a VERDICT: FAIL result", () => {
    const condenser = createCondenser();
    const [entry] = condenser.push(
      {
        type: "assistant",
        message: {
          role: "assistant",
          content: [
            { type: "tool_use", id: "v", name: "Agent", input: { subagent_type: "specloop:validator" } },
          ],
        },
      },
      1,
    );
    condenser.push(
      {
        type: "user",
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "v", content: "Found a regression.\nVERDICT: FAIL" }],
        },
      },
      1,
    );
    expect(entry.text).toBe("Validator: FAIL");
  });
});

describe("condenser — pure helpers", () => {
  it("commitTag extracts the task tag or flags a git commit without one", () => {
    expect(commitTag('git commit -m "[T010] foo"')).toBe("010");
    expect(commitTag("git add -A && git commit -m bare")).toBe("[untagged]");
    expect(commitTag("git status")).toBeNull();
    expect(commitTag("echo commit")).toBeNull();
  });

  it("taskFromText reads the announced task id, zero-padded", () => {
    expect(taskFromText("Picking the next task: 10")).toBe("010");
    expect(taskFromText("Starting 011: do the thing")).toBe("011");
    expect(taskFromText("working on task 7")).toBe("007");
    expect(taskFromText("no task here")).toBeNull();
  });

  it("taskStatusFromText reads a task status change", () => {
    expect(taskStatusFromText("Task 010: done")).toEqual({ task: "010", status: "done" });
    expect(taskStatusFromText("task 6 is blocked")).toEqual({ task: "006", status: "blocked" });
    expect(taskStatusFromText("Task 010 is in progress")).toEqual({ task: "010", status: "in_progress" });
    expect(taskStatusFromText("Task 010 looks good")).toBeNull();
  });

  it("shortCommand clips long commands", () => {
    expect(shortCommand("cargo  test   tools")).toBe("cargo test tools");
    expect(shortCommand("x".repeat(80)).endsWith("…")).toBe(true);
  });

  it("bashOutcome summarises pass/fail counts", () => {
    expect(bashOutcome("42 passed", false)).toBe("42 passed");
    expect(bashOutcome("40 passed, 2 failed", false)).toBe("40 passed, 2 failed");
    expect(bashOutcome("3 failed", true)).toBe("3 failed");
    expect(bashOutcome("", true)).toBe("failed");
    expect(bashOutcome("some output", false)).toBe("");
  });

  it("validatorVerdict reads the VERDICT line, defaulting to PASS", () => {
    expect(validatorVerdict("VERDICT: PASS")).toBe("PASS");
    expect(validatorVerdict("blah\nVERDICT: FAIL")).toBe("FAIL");
    expect(validatorVerdict("everything looks fine")).toBe("PASS");
  });
});
