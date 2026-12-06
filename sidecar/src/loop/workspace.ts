// The loop runner's view of the workspace filesystem (R7, ADR-010/011): the
// `files/loop.pid` lock shared with CLI loops, `files/.loop-signal`, the
// `files/STOP` flag, `files/loop.exit`, and the per-iteration SDK logs under
// `files/logs/`. The runner takes this as an interface so Vitest can drive it
// over a temp dir or an in-memory fake; `fsWorkspace()` is the real one.

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The loop signal read from `files/.loop-signal` (line 1 = signal, line 2 = reason). */
export interface LoopSignal {
  signal: string;
  reason: string;
}

/** The filesystem operations the loop runner needs; see `fsWorkspace()`. */
export interface LoopWorkspace {
  /**
   * Take the `files/loop.pid` lock for `pid`. Returns `true` on success; `false`
   * if a *live* PID already holds it (a CLI loop or another app run) — the caller
   * refuses to start. A stale lock (its PID is gone) is replaced. `isAlive` tests
   * whether a PID is running; injected so tests need no real processes.
   */
  acquireLock(pid: number, isAlive: (pid: number) => boolean): boolean;
  /** The PID currently in the lock file, or `null` if none/unreadable. */
  lockHolder(): number | null;
  /** Release the lock and write `files/loop.exit` with `code` (every exit path). */
  releaseLock(code: number): void;

  /** Delete `files/.loop-signal` (done before each iteration). */
  removeSignal(): void;
  /** Read `files/.loop-signal`; `null` if it is absent (a missing signal). */
  readSignal(): LoopSignal | null;

  /** Whether `files/STOP` exists (a stop was requested). */
  stopRequested(): boolean;
  /** Delete `files/STOP` (after honouring it). */
  clearStop(): void;

  /**
   * The path an iteration's raw SDK messages are written to, under `files/logs/`,
   * named from the timestamp `stamp` (YYYYMMDD-HHMMSS) and 1-based `iteration`.
   * Workspace-relative (e.g. `files/logs/20261205-120000-iter3.jsonl`).
   */
  logPath(stamp: string, iteration: number): string;
  /** Append one already-serialized JSONL line to the iteration log at `relativePath`. */
  appendLog(relativePath: string, line: string): void;
}

/** The real filesystem workspace rooted at the project folder `cwd`. */
export function fsWorkspace(cwd: string): LoopWorkspace {
  const files = join(cwd, "files");
  const logs = join(files, "logs");
  const pidFile = join(files, "loop.pid");
  const exitFile = join(files, "loop.exit");
  const signalFile = join(files, ".loop-signal");
  const stopFile = join(files, "STOP");

  const read = (path: string): string | null => {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return null;
    }
  };

  return {
    acquireLock(pid, isAlive) {
      mkdirSync(logs, { recursive: true });
      const holder = this.lockHolder();
      if (holder !== null && holder !== pid && isAlive(holder)) return false;
      // No live holder (none, stale, or ours): take it. A stale file is overwritten.
      writeFileSync(pidFile, String(pid));
      rmSync(exitFile, { force: true });
      return true;
    },
    lockHolder() {
      const raw = read(pidFile);
      if (raw === null) return null;
      const pid = Number(raw.trim());
      return Number.isInteger(pid) && pid > 0 ? pid : null;
    },
    releaseLock(code) {
      writeFileSync(exitFile, String(code));
      rmSync(pidFile, { force: true });
    },
    removeSignal() {
      rmSync(signalFile, { force: true });
    },
    readSignal() {
      const raw = read(signalFile);
      if (raw === null) return null;
      const lines = raw.split("\n");
      return { signal: (lines[0] ?? "").trim(), reason: (lines[1] ?? "").trim() };
    },
    stopRequested() {
      return existsSync(stopFile);
    },
    clearStop() {
      rmSync(stopFile, { force: true });
    },
    logPath(stamp, iteration) {
      return join("files", "logs", `${stamp}-iter${iteration}.jsonl`);
    },
    appendLog(relativePath, line) {
      const abs = join(cwd, relativePath);
      mkdirSync(join(cwd, "files", "logs"), { recursive: true });
      // Append so a long iteration's messages accumulate as they stream.
      writeFileSync(abs, line + "\n", { flag: "a" });
    },
  };
}
