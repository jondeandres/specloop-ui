// Fake backend for the e2e suite.
//
// Playwright drives the Vite build in Chromium with Tauri IPC mocked
// (docs/design.md, ADR-005). This module is the single place that answers the
// `invoke(cmd, args)` calls the real Rust backend will answer. Later tasks extend
// `handleCommand` as they add commands; the contract test (tests/contract) checks
// its responses against the IPC types generated from Rust.
//
// It is a stub in task 002: it only knows the fixture workspaces and a health check.

import { mockIPC, clearMocks } from "@tauri-apps/api/mocks";

/** The fixture workspaces every layer shares, keyed by name. */
export const FIXTURE_WORKSPACES = [
  "empty",
  "spec-only",
  "in-progress",
  "blocked",
  "done",
] as const;

export type FixtureWorkspace = (typeof FIXTURE_WORKSPACES)[number];

/**
 * Pure command router. Returns the value `invoke(cmd, args)` resolves to, or
 * throws for an unknown command (which surfaces as a rejected promise).
 */
export function handleCommand(cmd: string, _args?: Record<string, unknown>): unknown {
  switch (cmd) {
    case "ping":
      return "pong";
    case "list_fixture_workspaces":
      return [...FIXTURE_WORKSPACES];
    default:
      throw new Error(`fake-backend: no handler for command "${cmd}"`);
  }
}

/** Install the fake backend on `window` so Tauri's `invoke` resolves through it. */
export function installFakeBackend(): void {
  mockIPC((cmd, args) => handleCommand(cmd, args as Record<string, unknown>));
}

/** Tear the fake backend down. */
export function uninstallFakeBackend(): void {
  clearMocks();
}
