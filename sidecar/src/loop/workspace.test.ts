import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { fsWorkspace } from "./workspace.js";
import { stampFor } from "./deps.js";

let cwd: string;

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "specloop-loop-"));
  mkdirSync(join(cwd, "files"), { recursive: true });
});
afterEach(() => {
  rmSync(cwd, { recursive: true, force: true });
});

describe("fsWorkspace lock (ADR-010)", () => {
  test("acquires a free lock, writing the pid and creating files/logs", () => {
    const ws = fsWorkspace(cwd);
    expect(ws.acquireLock(1234, () => true)).toBe(true);
    expect(readFileSync(join(cwd, "files", "loop.pid"), "utf8")).toBe("1234");
    expect(existsSync(join(cwd, "files", "logs"))).toBe(true);
    expect(ws.lockHolder()).toBe(1234);
  });

  test("refuses when a live PID already holds the lock", () => {
    writeFileSync(join(cwd, "files", "loop.pid"), "999");
    const ws = fsWorkspace(cwd);
    expect(ws.acquireLock(1234, (pid) => pid === 999)).toBe(false);
    // The holder's pid is left untouched.
    expect(ws.lockHolder()).toBe(999);
  });

  test("replaces a stale lock (its PID is gone)", () => {
    writeFileSync(join(cwd, "files", "loop.pid"), "999");
    const ws = fsWorkspace(cwd);
    expect(ws.acquireLock(1234, () => false)).toBe(true);
    expect(ws.lockHolder()).toBe(1234);
  });

  test("releaseLock removes the pid and writes files/loop.exit", () => {
    const ws = fsWorkspace(cwd);
    ws.acquireLock(1234, () => true);
    ws.releaseLock(11);
    expect(existsSync(join(cwd, "files", "loop.pid"))).toBe(false);
    expect(readFileSync(join(cwd, "files", "loop.exit"), "utf8")).toBe("11");
  });
});

describe("fsWorkspace signal / stop / logs", () => {
  test("reads a two-line signal and removes it", () => {
    writeFileSync(join(cwd, "files", ".loop-signal"), "CONTINUE\ntask 009 done\n");
    const ws = fsWorkspace(cwd);
    expect(ws.readSignal()).toEqual({ signal: "CONTINUE", reason: "task 009 done" });
    ws.removeSignal();
    expect(ws.readSignal()).toBeNull();
  });

  test("detects and clears files/STOP", () => {
    const ws = fsWorkspace(cwd);
    expect(ws.stopRequested()).toBe(false);
    writeFileSync(join(cwd, "files", "STOP"), "");
    expect(ws.stopRequested()).toBe(true);
    ws.clearStop();
    expect(ws.stopRequested()).toBe(false);
  });

  test("appends iteration SDK messages to files/logs/<stamp>-iterN.jsonl (ADR-011)", () => {
    const ws = fsWorkspace(cwd);
    const path = ws.logPath("20261205-120000", 3);
    expect(path).toBe(join("files", "logs", "20261205-120000-iter3.jsonl"));
    ws.appendLog(path, '{"type":"system"}');
    ws.appendLog(path, '{"type":"result"}');
    expect(readFileSync(join(cwd, path), "utf8")).toBe('{"type":"system"}\n{"type":"result"}\n');
  });
});

describe("stampFor", () => {
  test("formats an instant as YYYYMMDD-HHMMSS", () => {
    // Build a local-time instant so the stamp is deterministic regardless of TZ.
    const local = new Date(2026, 11, 5, 9, 8, 7);
    expect(stampFor(local.getTime())).toBe("20261205-090807");
  });
});
