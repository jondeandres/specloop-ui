// One loop iteration: a fresh headless session running `/specloop:run-next`
// (ADR-002), with its raw SDK messages recorded to `files/logs/…-iterN.jsonl`
// (ADR-011). `query` is injected (as for the plan session) so Vitest replays a
// recorded `run-next` stream and no real `claude` is touched.
//
// The runner decides what happens next from the loop signal the session writes;
// this layer only runs the session, records it, and reports whether it ended
// cleanly and what it printed (so the caller can grep for transient/usage-limit
// patterns, exactly as the plugin greps the text log).

import type { QueryFn, QueryOptions, SdkMessage } from "../sessions/plan.js";
import type { CanUseToolFn } from "../policy/questions.js";
import type { LoopWorkspace } from "./workspace.js";
import type { createCondenser } from "../condenser/condenser.js";

/** The run's condenser (tracks the current task across iterations) + a feed sink. */
export interface FeedSink {
  condenser: ReturnType<typeof createCondenser>;
  /** Emit one condensed feed entry to the host (R8, ADR-004). */
  emit: (entry: { iteration: number; task: string; kind: string; text: string; detail?: string }) => void;
}

/** What one iteration produced, for the runner to act on. */
export interface IterationResult {
  /** `true` if the session finished without throwing; `false` on an SDK error. */
  ok: boolean;
  /** Assistant text + any error text seen this iteration (for pattern matching). */
  output: string;
  /** The error message if the session threw (`ok === false`). */
  error?: string;
  /** Workspace-relative path the raw SDK messages were recorded to. */
  logPath: string;
}

/** Inputs for one iteration run. */
export interface IterationContext {
  cwd: string;
  claudePath: string;
  permissionMode: string;
  model?: string;
  maxBudgetUsd?: number;
  abortController: AbortController;
  /**
   * The run's `canUseTool` policy (R9): holds `AskUserQuestion` so the host can
   * answer it mid-run, allows everything else. Omitted in tests that don't need it.
   */
  canUseTool?: CanUseToolFn;
  /**
   * Report the iteration's `claude` process and log (ADR-014), once its first
   * message arrives, so the host can kill the orphan and name the log if the
   * sidecar crashes. `pid` is `null` when it could not be found.
   */
  onProcess?: (pid: number | null, logPath: string) => void;
  /**
   * The sidecar's live `claude` child PIDs (real: a `ps` scan). Listed before
   * the session starts and after its first message; the new one is this
   * iteration's process. Omitted in tests → `pid` is reported as `null`.
   */
  listClaude?: () => Promise<number[]>;
}

/**
 * Run `/specloop:run-next` once, recording every SDK message to the iteration
 * log. `iteration` is 1-based and `stamp` is the log timestamp (so the runner
 * owns naming and the clock). Returns the outcome; never throws — an SDK failure
 * becomes `{ ok: false, error }`, which the runner treats like the plugin treats
 * a non-zero `claude` exit (retry transient, else stop).
 */
export async function runIteration(
  query: QueryFn,
  ctx: IterationContext,
  workspace: LoopWorkspace,
  stamp: string,
  iteration: number,
  feed?: FeedSink,
  /** The slash command to run (default `/specloop:run-next`; unblock overrides it). */
  prompt: string = "/specloop:run-next",
): Promise<IterationResult> {
  const logPath = workspace.logPath(stamp, iteration);
  const options: QueryOptions & { maxBudgetUsd?: number; model?: string } = {
    cwd: ctx.cwd,
    settingSources: ["user", "project"],
    pathToClaudeCodeExecutable: ctx.claudePath,
    includePartialMessages: true,
    // The SDK's permission mode is wider than the plan session's "default"; the
    // loop defaults to "auto" (ADR-002), relying on the workspace allowlist.
    permissionMode: ctx.permissionMode as QueryOptions["permissionMode"],
    abortController: ctx.abortController,
  };
  if (ctx.model) options.model = ctx.model;
  if (ctx.maxBudgetUsd !== undefined) options.maxBudgetUsd = ctx.maxBudgetUsd;
  if (ctx.canUseTool) options.canUseTool = ctx.canUseTool;

  const chunks: string[] = [];
  const before = ctx.listClaude ? await ctx.listClaude().catch(() => []) : [];
  let reported = false;
  try {
    for await (const message of query({ prompt, options })) {
      if (!reported && ctx.onProcess) {
        reported = true;
        void reportProcess(ctx, before, logPath);
      }
      // Record the raw message first, so a crash mid-iteration still leaves the
      // stream up to that point on disk (ADR-011: the log path is reported on error).
      workspace.appendLog(logPath, JSON.stringify(message));
      // Condense the message into feed entries (R8, ADR-004) and emit each. The
      // condenser is pure; emitting is the only side effect.
      if (feed) {
        for (const entry of feed.condenser.push(message, iteration)) feed.emit(entry);
      }
      const text = assistantText(message);
      if (text) chunks.push(text);
    }
  } catch (err) {
    const error = errorMessage(err);
    // Record the failure line too, so the log explains why the iteration stopped.
    workspace.appendLog(logPath, JSON.stringify({ type: "error", error }));
    return { ok: false, output: [...chunks, error].join("\n"), error, logPath };
  }
  return { ok: true, output: chunks.join("\n"), logPath };
}

/** Find the `claude` child that appeared since `before` and report it (ADR-014). */
async function reportProcess(ctx: IterationContext, before: number[], logPath: string): Promise<void> {
  let pid: number | null = null;
  if (ctx.listClaude) {
    const after = await ctx.listClaude().catch(() => []);
    pid = after.find((p) => !before.includes(p)) ?? null;
  }
  ctx.onProcess?.(pid, logPath);
}

/**
 * The human-visible text of an SDK message, for pattern matching. We read the
 * `result` text (the final message) and assistant `text` blocks; everything else
 * contributes nothing. This mirrors what the plugin greps out of the text log.
 */
function assistantText(message: SdkMessage): string {
  const m = message as SdkMessage & {
    result?: string;
    message?: { content?: Array<{ type?: string; text?: string }> };
  };
  if (typeof m.result === "string") return m.result;
  const content = m.message?.content;
  if (Array.isArray(content)) {
    return content
      .filter((b) => b.type === "text" && typeof b.text === "string")
      .map((b) => b.text as string)
      .join("");
  }
  return "";
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
