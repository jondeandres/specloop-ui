// The activity-feed event condenser (R8, ADR-004/011). A run iteration's raw SDK
// messages are verbose: tool calls, tool results, thinking, partial streams. The
// feed shows only the agent's main actions as short lines, grouped by task. This
// module turns the message stream into those short `FeedEntry` lines with a
// rule-based mapping — deterministic and unit-tested against recorded fixtures,
// so no LLM summarisation is needed (ADR-004).
//
// It is PURE over the messages: `createCondenser().push(message)` returns the
// entries that message produced (zero, one, or more). The host stamps each entry
// with a time and persists it; the condenser owns no clock. Thinking blocks and
// raw tool output never become entries — at most a tool's outcome is folded into
// a one-line `detail` (capped at `MAX_DETAIL`).

/** The kind of a feed entry, picked so the UI can choose an icon (prototype S7b). */
export type FeedKind =
  | "edit" // Edit/Write/MultiEdit → "Edited <path>"
  | "run" // Bash → "Ran <command>" + outcome
  | "validator" // Agent/Task specloop:validator → "Validator: PASS/FAIL"
  | "commit" // a git commit → "Committed [Tnnn]"
  | "status" // a task status change → "Task nnn: <status>"
  | "say" // assistant text → one-line summary
  | "question" // a run-side AskUserQuestion → "Asked: …" (R9, run questions)
  | "answer" // the user's answer to a run question → "Answered: …" (R9)
  | "tool"; // any other tool → "Used <tool>"

/** One condensed line in the activity feed. `at` is assigned by the host. */
export interface FeedEntry {
  /** Which iteration (1-based) produced it, so the host can key entries. */
  iteration: number;
  /** The task id this entry groups under (e.g. "010"); "" before a task is known. */
  task: string;
  /** The icon/category. */
  kind: FeedKind;
  /** The short one-line text (may contain inline `code` markers, no HTML). */
  text: string;
  /** Optional detail shown when the entry is expanded; capped at `MAX_DETAIL`. */
  detail?: string;
}

/** Expanded detail is capped so the feed never stores raw output (ADR-004: ≤ 4 KB). */
export const MAX_DETAIL = 4096;

// --- SDK message shapes we read (only the documented fields we act on) --------

interface ContentBlock {
  type?: string;
  text?: string;
  // tool_use
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  // tool_result
  tool_use_id?: string;
  content?: unknown;
  is_error?: boolean;
}

interface SdkMessage {
  type?: string;
  result?: string;
  message?: { role?: string; content?: ContentBlock[] };
}

/** A tool_use we have emitted an entry for, awaiting its tool_result to add outcome. */
interface PendingTool {
  /** Index of the entry in the just-returned batch is not kept; we keep the entry. */
  entry: FeedEntry;
  /** How to fold the result's text into the entry (returns the updated text/detail). */
  fold: (entry: FeedEntry, resultText: string, isError: boolean) => void;
}

/** Create a stateful condenser for one run (tracks the current task across iterations). */
export function createCondenser() {
  let currentTask = "";
  // tool_use id → how to finish that entry when its tool_result arrives.
  const pending = new Map<string, PendingTool>();

  function push(message: SdkMessage, iteration: number): FeedEntry[] {
    const type = message.type;
    if (type === "assistant") return handleAssistant(message, iteration);
    if (type === "user") return handleUser(message);
    // `result`, `system`, `stream_event` and anything else contribute nothing:
    // thinking and raw output are not shown (ADR-004). The final `result` text
    // is a summary of the whole turn, already covered by the per-action lines.
    return [];
  }

  function handleAssistant(message: SdkMessage, iteration: number): FeedEntry[] {
    const content = message.message?.content;
    if (!Array.isArray(content)) return [];
    const out: FeedEntry[] = [];
    for (const block of content) {
      if (block.type === "text" && typeof block.text === "string") {
        const entry = textEntry(block.text, iteration, currentTask);
        if (entry) {
          // Assistant text can announce the task it is about to work on.
          const named = taskFromText(block.text);
          if (named) {
            currentTask = named;
            entry.task = named;
          }
          out.push(entry);
        }
      } else if (block.type === "tool_use") {
        const entry = toolEntry(block, iteration);
        if (entry) out.push(entry);
      }
      // `thinking` / `redacted_thinking` blocks are dropped (ADR-004).
    }
    return out;
  }

  function handleUser(message: SdkMessage): FeedEntry[] {
    const content = message.message?.content;
    if (!Array.isArray(content)) return [];
    for (const block of content) {
      if (block.type === "tool_result" && typeof block.tool_use_id === "string") {
        const p = pending.get(block.tool_use_id);
        if (p) {
          pending.delete(block.tool_use_id);
          p.fold(p.entry, resultText(block.content), block.is_error === true);
        }
      }
    }
    // Folding mutates an entry already returned; no new entries here.
    return [];
  }

  /** Map one assistant text block to a `say`/`status` entry, or nothing. */
  function textEntry(text: string, iteration: number, task: string): FeedEntry | null {
    const trimmed = text.trim();
    if (!trimmed) return null;
    const status = taskStatusFromText(trimmed);
    if (status) {
      return { iteration, task: status.task, kind: "status", text: `Task ${status.task}: ${status.status}` };
    }
    const summary = firstLine(trimmed);
    const entry: FeedEntry = { iteration, task, kind: "say", text: summary };
    // Keep the full text as detail only if it adds something past the one-liner.
    if (trimmed.length > summary.length) entry.detail = cap(trimmed);
    return entry;
  }

  /** Map a tool_use block to an entry, registering how its result folds in. */
  function toolEntry(block: ContentBlock, iteration: number): FeedEntry | null {
    const name = block.name ?? "";
    const input = block.input ?? {};
    const id = typeof block.id === "string" ? block.id : null;

    if (name === "Edit" || name === "Write" || name === "MultiEdit") {
      const path = stringField(input, "file_path") || stringField(input, "path");
      return { iteration, task: currentTask, kind: "edit", text: `Edited \`${path || "a file"}\`` };
    }

    if (name === "Bash") {
      const command = stringField(input, "command");
      const commit = commitTag(command);
      if (commit) {
        const label = commit === "[untagged]" ? "[untagged]" : `[T${commit}]`;
        const entry: FeedEntry = {
          iteration,
          task: currentTask,
          kind: "commit",
          text: `Committed ${label}`,
          detail: cap(command),
        };
        return registerFold(id, entry, (e, _r, err) => {
          if (err) e.text = `${e.text} (failed)`;
        });
      }
      const entry: FeedEntry = {
        iteration,
        task: currentTask,
        kind: "run",
        text: `Ran ${shortCommand(command)}`,
        detail: cap(command),
      };
      return registerFold(id, entry, (e, resultTextValue, err) => {
        const outcome = bashOutcome(resultTextValue, err);
        if (outcome) e.text = `${e.text}: ${outcome}`;
      });
    }

    // The validator subagent: Claude Code renamed `Task` → `Agent`, so match both
    // when `subagent_type` is the validator (ADR-011).
    if ((name === "Agent" || name === "Task") && isValidator(input)) {
      const entry: FeedEntry = { iteration, task: currentTask, kind: "validator", text: "Validator: running…" };
      return registerFold(id, entry, (e, resultTextValue, err) => {
        const verdict = validatorVerdict(resultTextValue);
        e.text = `Validator: ${err ? "FAIL" : verdict}`;
        e.detail = cap(resultTextValue);
      });
    }

    // Anything else is named plainly; its output is never surfaced (ADR-004).
    if (!name) return null;
    return { iteration, task: currentTask, kind: "tool", text: `Used ${name}` };
  }

  function registerFold(
    id: string | null,
    entry: FeedEntry,
    fold: PendingTool["fold"],
  ): FeedEntry {
    if (id) pending.set(id, { entry, fold });
    return entry;
  }

  return { push, currentTask: () => currentTask };
}

// --- Pure helpers (also unit-tested directly) --------------------------------

/** A task id a commit tag names, e.g. `[T010]` → "010"; else null. */
export function commitTag(command: string): string | null {
  if (!/\bgit\b[\s\S]*\bcommit\b/.test(command)) return null;
  const m = command.match(/\[T(\d+)\]/);
  return m ? m[1] : "[untagged]";
}

/** The task id an assistant line announces it will work on, or null. */
export function taskFromText(text: string): string | null {
  // "Picking the next task: 010", "Starting 011:", "task 010".
  const m =
    text.match(/\b(?:next task|picking task|starting task)[:\s]+0*(\d{1,4})\b/i) ||
    text.match(/\bstarting\s+0*(\d{1,4})\b/i) ||
    text.match(/\btask\s+0*(\d{1,4})\b/i);
  return m ? pad(m[1]) : null;
}

/** A task status change an assistant line reports, e.g. "Task 010: done". */
export function taskStatusFromText(text: string): { task: string; status: string } | null {
  const m = text.match(
    /\btask\s+0*(\d{1,4})\s*(?:is|:)\s*(done|blocked|in[_ ]progress|obsolete|todo)\b/i,
  );
  if (!m) return null;
  return { task: pad(m[1]), status: m[2].toLowerCase().replace(" ", "_") };
}

/** Normalise a numeric id to the 3-digit task form ("10" → "010", "1234" stays). */
function pad(n: string): string {
  return n.length >= 3 ? n : n.padStart(3, "0");
}

/** The first line of a block, trimmed to a reasonable feed width. */
function firstLine(text: string): string {
  const line = text.split("\n", 1)[0].trim();
  return line.length > 200 ? `${line.slice(0, 199)}…` : line;
}

/** Shorten a shell command to its leading words for the feed line. */
export function shortCommand(command: string): string {
  const oneLine = command.replace(/\s+/g, " ").trim();
  if (oneLine.length <= 60) return oneLine;
  return `${oneLine.slice(0, 59)}…`;
}

/** A short outcome for a Bash run from its result text, e.g. "42 passed". */
export function bashOutcome(resultTextValue: string, isError: boolean): string {
  const text = resultTextValue || "";
  const passFail = text.match(/(\d+)\s+passed(?:[,\s]+(\d+)\s+failed)?/i);
  if (passFail) {
    const passed = passFail[1];
    const failed = passFail[2];
    return failed && failed !== "0" ? `${passed} passed, ${failed} failed` : `${passed} passed`;
  }
  const failed = text.match(/(\d+)\s+failed/i);
  if (failed) return `${failed[1]} failed`;
  return isError ? "failed" : "";
}

/** Whether a (Agent|Task) tool call targets the specloop validator subagent. */
function isValidator(input: Record<string, unknown>): boolean {
  return stringField(input, "subagent_type") === "specloop:validator";
}

/** PASS / FAIL from the validator's result text ("VERDICT: PASS"); default PASS. */
export function validatorVerdict(resultTextValue: string): "PASS" | "FAIL" {
  // The subagent reports "VERDICT: PASS" or "VERDICT: FAIL". A bare FAIL anywhere
  // (with no explicit PASS verdict) is treated as a failure.
  if (/VERDICT:\s*FAIL/i.test(resultTextValue)) return "FAIL";
  if (/VERDICT:\s*PASS/i.test(resultTextValue)) return "PASS";
  return /\bFAIL\b/i.test(resultTextValue) ? "FAIL" : "PASS";
}

/** A string field of a tool input, or "" if absent/not a string. */
function stringField(input: Record<string, unknown>, key: string): string {
  const v = input[key];
  return typeof v === "string" ? v : "";
}

/** Flatten a tool_result's `content` (string or array of text blocks) to text. */
function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((b) => (b && typeof b === "object" && typeof (b as ContentBlock).text === "string" ? (b as ContentBlock).text : ""))
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

/** Cap a detail string so the feed never stores large raw output (ADR-004). */
function cap(text: string): string {
  return text.length > MAX_DETAIL ? `${text.slice(0, MAX_DETAIL - 1)}…` : text;
}
