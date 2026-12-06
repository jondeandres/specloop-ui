// The real [`LoopDeps`] for production: the fs workspace, the system clock, a
// real cancellable sleep, the PID liveness check, and `caffeinate` on macOS.
// Kept apart from `runner.ts` (which is pure over the injected effects) so the
// Vitest suite never imports Node's process/child-process machinery.

import { execFile, spawn } from "node:child_process";
import { platform } from "node:process";

import type { Message } from "../protocol/codec.js";
import type { QueryFn } from "../sessions/plan.js";
import type { CaffeinateHandle, LoopDeps } from "./runner.js";
import { fsWorkspace } from "./workspace.js";

/** Pad a number to two digits for the log timestamp. */
const pad = (n: number): string => String(n).padStart(2, "0");

/** A `YYYYMMDD-HHMMSS` local-time stamp for an epoch instant (log file names). */
export function stampFor(epochMs: number): string {
  const d = new Date(epochMs);
  return (
    `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}` +
    `-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
  );
}

/** Wait `ms`, resolving early (without rejecting) if `signal` aborts. */
function cancellableSleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    const onAbort = () => done();
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      resolve();
    }
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/** Whether `pid` is a live process (signal 0 probes without delivering a signal). */
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM means it exists but we may not signal it — still alive.
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Hold `caffeinate -i -w <pid>` for the run on macOS; `null` elsewhere. */
function startCaffeinate(pid: number): CaffeinateHandle | null {
  if (platform !== "darwin") return null;
  try {
    const child = spawn("caffeinate", ["-i", "-w", String(pid)], { stdio: "ignore" });
    child.on("error", () => {}); // caffeinate missing: ignore, the run still proceeds
    return { stop: () => child.kill() };
  } catch {
    return null;
  }
}

/**
 * This process's live child PIDs whose command line contains `claudePath`
 * (ADR-014): the `claude` sessions the SDK spawned. Empty off unix or on error.
 */
export function listClaudeChildren(claudePath: string): Promise<number[]> {
  if (platform === "win32") return Promise.resolve([]);
  return new Promise((resolve) => {
    execFile("ps", ["-A", "-o", "pid=,ppid=,command="], (err, stdout) => {
      if (err) return resolve([]);
      const pids: number[] = [];
      for (const line of stdout.split("\n")) {
        const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
        if (m && Number(m[2]) === process.pid && m[3].includes(claudePath)) pids.push(Number(m[1]));
      }
      resolve(pids);
    });
  });
}

/** Build the production dependencies for a run rooted at `cwd`. */
export function productionDeps(cwd: string, query: QueryFn, emit: (message: Message) => void): LoopDeps {
  return {
    workspace: fsWorkspace(cwd),
    query,
    emit,
    now: () => Date.now(),
    stamp: stampFor,
    sleep: cancellableSleep,
    pid: process.pid,
    isAlive,
    startCaffeinate,
    listClaudeChildren,
  };
}
