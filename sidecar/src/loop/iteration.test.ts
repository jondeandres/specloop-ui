import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { describe, expect, test } from "vitest";

import type { QueryFn, SdkMessage } from "../sessions/plan.js";
import { runIteration } from "./iteration.js";
import type { LoopWorkspace } from "./workspace.js";

const sdkDir = join(dirname(fileURLToPath(import.meta.url)), "../../../tests/fixtures/sdk");

function recordedStream(file: string): SdkMessage[] {
  return readFileSync(join(sdkDir, file), "utf8")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .map((l) => JSON.parse(l) as SdkMessage);
}

/** A `query()` that replays recorded messages, recording the options it saw. */
function fakeQuery(messages: SdkMessage[]): QueryFn & { calls: Array<{ prompt: string; options: any }> } {
  const fn = (async function* (params: Parameters<QueryFn>[0]) {
    fn.calls.push({ prompt: params.prompt, options: params.options });
    for (const message of messages) yield message;
  }) as QueryFn & { calls: Array<{ prompt: string; options: any }> };
  fn.calls = [];
  return fn;
}

/** A workspace stub that only has to serve `logPath`/`appendLog` for the iteration layer. */
function logOnlyWorkspace(): LoopWorkspace & { lines: Record<string, string[]> } {
  const lines: Record<string, string[]> = {};
  return {
    lines,
    logPath: (stamp, iteration) => `files/logs/${stamp}-iter${iteration}.jsonl`,
    appendLog: (path, line) => {
      (lines[path] ??= []).push(line);
    },
    // Unused by the iteration layer.
    acquireLock: () => true,
    lockHolder: () => null,
    releaseLock: () => {},
    removeSignal: () => {},
    readSignal: () => null,
    stopRequested: () => false,
    clearStop: () => {},
  };
}

describe("one loop iteration", () => {
  test("runs /specloop:run-next with loop settings and records every SDK message", async () => {
    const stream = recordedStream("run-next-iteration.jsonl");
    const query = fakeQuery(stream);
    const ws = logOnlyWorkspace();

    const result = await runIteration(
      query,
      {
        cwd: "/ws",
        claudePath: "/usr/local/bin/claude",
        permissionMode: "auto",
        model: "opus",
        maxBudgetUsd: 2,
        abortController: new AbortController(),
      },
      ws,
      "20261205-120000",
      3,
    );

    // The prompt and the loop's options (ADR-002).
    expect(query.calls[0].prompt).toBe("/specloop:run-next");
    expect(query.calls[0].options.permissionMode).toBe("auto");
    expect(query.calls[0].options.settingSources).toEqual(["user", "project"]);
    expect(query.calls[0].options.model).toBe("opus");
    expect(query.calls[0].options.maxBudgetUsd).toBe(2);

    // Every raw SDK message recorded, in order, to the iteration log (ADR-011).
    expect(result.ok).toBe(true);
    expect(result.logPath).toBe("files/logs/20261205-120000-iter3.jsonl");
    expect(ws.lines[result.logPath]).toHaveLength(stream.length);
    expect(JSON.parse(ws.lines[result.logPath][0]).type).toBe("system");

    // The output carries the result + assistant text for pattern matching.
    expect(result.output).toContain("signal CONTINUE");
    expect(result.output).toContain("Validator PASS");
  });

  test("an SDK failure returns ok:false with the error, recording it in the log", async () => {
    const query: QueryFn = async function* () {
      throw new Error("API Error: Overloaded");
    };
    const ws = logOnlyWorkspace();

    const result = await runIteration(
      query,
      { cwd: "/ws", claudePath: "/c", permissionMode: "auto", abortController: new AbortController() },
      ws,
      "20261205-120000",
      1,
    );

    expect(result.ok).toBe(false);
    expect(result.error).toContain("Overloaded");
    expect(result.output).toContain("Overloaded");
    // The failure line is recorded so the log explains the stop.
    const recorded = ws.lines[result.logPath].map((l) => JSON.parse(l));
    expect(recorded.some((m) => m.type === "error")).toBe(true);
  });
});

describe("reporting the iteration's claude process (ADR-014)", () => {
  const ctx = (extra: object) => ({
    cwd: "/ws",
    claudePath: "/usr/local/bin/claude",
    permissionMode: "auto",
    abortController: new AbortController(),
    ...extra,
  });

  test("reports the claude child that appeared since the session started, with the log", async () => {
    const reports: Array<[number | null, string]> = [];
    const snapshots = [[11, 12], [11, 12, 77]];
    await runIteration(
      fakeQuery(recordedStream("run-next-iteration.jsonl")),
      ctx({
        listClaude: async () => snapshots.shift() ?? [],
        onProcess: (pid: number | null, logPath: string) => reports.push([pid, logPath]),
      }),
      logOnlyWorkspace(),
      "20261206-101000",
      1,
    );
    await new Promise((r) => setTimeout(r, 0));
    expect(reports).toEqual([[77, "files/logs/20261206-101000-iter1.jsonl"]]);
  });

  test("reports a null pid (still with the log) when the process cannot be listed", async () => {
    const reports: Array<[number | null, string]> = [];
    await runIteration(
      fakeQuery(recordedStream("run-next-iteration.jsonl")),
      ctx({ onProcess: (pid: number | null, logPath: string) => reports.push([pid, logPath]) }),
      logOnlyWorkspace(),
      "20261206-101000",
      2,
    );
    await new Promise((r) => setTimeout(r, 0));
    expect(reports).toEqual([[null, "files/logs/20261206-101000-iter2.jsonl"]]);
  });
});
