// Smoke test (R2, design.md §Validation): start the REAL agent sidecar with the
// REAL `claude` for one short Plan exchange in a throwaway workspace. Not part of
// `pnpm test:all` (it needs a working `claude` and network); run with
// `pnpm test:smoke`.
//
// It talks the real wire protocol to the built sidecar (`sidecar/dist/index.js`)
// over stdio: waits for `ready`, sends one `chat`, and asserts it streams back at
// least one `chat_delta` and a final `chat_done` carrying an SDK session id.

import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execSync } from "node:child_process";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const sidecarEntry = join(repoRoot, "sidecar", "dist", "index.js");
const PROTOCOL_VERSION = 1;
const TIMEOUT_MS = 120_000;

function resolveClaude() {
  try {
    return execSync("command -v claude", { shell: "/bin/bash", encoding: "utf8" }).trim();
  } catch {
    return "";
  }
}

function makeWorkspace() {
  const dir = mkdtempSync(join(tmpdir(), "specloop-smoke-"));
  mkdirSync(join(dir, "docs"), { recursive: true });
  // A minimal workspace so the agent has a cwd and a file to look at.
  writeFileSync(join(dir, "CLAUDE.md"), "# Smoke test workspace\n");
  writeFileSync(join(dir, "docs", "spec.md"), "# Spec\n\n(empty)\n");
  return dir;
}

function fail(message) {
  console.error(`smoke: FAIL — ${message}`);
  process.exit(1);
}

async function main() {
  const claude = resolveClaude();
  if (!claude) fail("`claude` is not on PATH; install it to run the smoke test");

  const cwd = makeWorkspace();
  console.log(`smoke: workspace ${cwd}`);
  console.log(`smoke: claude ${claude}`);

  const child = spawn(process.execPath, [sidecarEntry], {
    stdio: ["pipe", "pipe", "inherit"],
  });

  let deltas = 0;
  let doneSessionId = null;
  let errored = null;

  const rl = createInterface({ input: child.stdout });
  const finished = new Promise((resolve) => {
    rl.on("line", (line) => {
      const trimmed = line.trim();
      if (trimmed.length === 0) return;
      let env;
      try {
        env = JSON.parse(trimmed);
      } catch {
        return;
      }
      if (env.type === "ready") {
        // Send one chat turn to the real agent.
        const chat = {
          v: PROTOCOL_VERSION,
          id: "smoke-1",
          session: cwd,
          type: "chat",
          payload: {
            text: "Reply with exactly the word: pong. Do not use any tools.",
            cwd,
            claude_path: claude,
            resume: null,
          },
        };
        child.stdin.write(JSON.stringify(chat) + "\n");
      } else if (env.type === "chat_delta") {
        deltas += 1;
      } else if (env.type === "chat_done") {
        doneSessionId = env.payload.session_id;
        resolve();
      } else if (env.type === "error") {
        errored = env.payload.message;
        resolve();
      }
    });
  });

  const timer = setTimeout(() => fail(`no chat_done within ${TIMEOUT_MS / 1000}s`), TIMEOUT_MS);
  await finished;
  clearTimeout(timer);

  child.kill();
  rmSync(cwd, { recursive: true, force: true });

  if (errored) fail(`sidecar error: ${errored}`);
  if (deltas === 0) fail("no assistant text streamed (expected at least one chat_delta)");
  if (!doneSessionId) fail("chat_done carried no SDK session id (needed for resume)");

  console.log(`smoke: PASS — ${deltas} delta(s), session ${doneSessionId}`);
  process.exit(0);
}

main().catch((e) => fail(String(e)));
