// Fake-backend tool-resolver contract (task 011, ADR-007).
//
// The e2e settings spec drives the UI against these same `handleCommand`
// responses; this unit-level test pins the resolution behaviour so a regression
// shows up without a browser. It must mirror the Rust `tools::resolve`
// (src-tauri/src/tools.rs): an override wins; else the login-shell path; a
// missing tool and node < 20 are typed errors naming the setting.

import { afterEach, expect, test } from "vitest";

import {
  handleCommand,
  resetFakeBackend,
  setFakeShellQuery,
} from "../e2e/fake-backend";
import type { ToolSettings } from "../../src/ipc/types/ToolSettings";

afterEach(() => resetFakeBackend());

function get(): ToolSettings {
  return handleCommand("get_tool_settings") as ToolSettings;
}

function set(node: string, claude: string): ToolSettings {
  return handleCommand("set_tool_settings", { node, claude }) as ToolSettings;
}

test("resolves the login-shell paths by default", () => {
  setFakeShellQuery({
    node: "/home/u/.nvm/node/bin/node",
    claude: "/home/u/.nvm/node/bin/claude",
    nodeVersion: "v20.18.1",
  });
  const s = get();
  expect(s.error).toBeNull();
  expect(s.paths).toEqual({
    node: "/home/u/.nvm/node/bin/node",
    claude: "/home/u/.nvm/node/bin/claude",
  });
});

test("an override wins over the login shell and is not version-checked", () => {
  // The shell's node is too old, but an explicit override is trusted.
  setFakeShellQuery({ node: "/usr/bin/node", claude: "/usr/bin/claude", nodeVersion: "v18.0.0" });
  const s = set("/opt/node", "/opt/claude");
  expect(s.error).toBeNull();
  expect(s.paths).toEqual({ node: "/opt/node", claude: "/opt/claude" });
  expect(s.overrides).toEqual({ node: "/opt/node", claude: "/opt/claude" });
});

test("a missing tool is a typed error naming the setting", () => {
  setFakeShellQuery({ node: "/usr/bin/node", claude: null, nodeVersion: "v20.0.0" });
  const s = get();
  expect(s.paths).toBeNull();
  expect(s.error).toEqual({ kind: "missing_tool", tool: "claude", setting: "claude" });
});

test("node below 20 is a typed error", () => {
  setFakeShellQuery({ node: "/usr/bin/node", claude: "/usr/bin/claude", nodeVersion: "v18.19.0" });
  const s = get();
  expect(s.paths).toBeNull();
  expect(s.error).toEqual({
    kind: "node_too_old",
    found: "v18.19.0",
    minimum: 20,
    setting: "node",
  });
});

test("clearing an override falls back to the login shell", () => {
  set("/opt/node", "/opt/claude");
  const s = set("", "");
  expect(s.overrides).toEqual({ node: "", claude: "" });
  // Back to the default shell query's resolved paths.
  expect(s.paths).toEqual({ node: "/usr/local/bin/node", claude: "/usr/local/bin/claude" });
});
