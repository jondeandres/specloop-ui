// Record a REAL iteration SDK stream for the condenser fixtures (ADR-011).
//
// The condenser (R8, ADR-004) maps run-next SDK messages to feed entries; its
// rules must be grounded in a real recorded stream, not hand-written shapes.
// This script drives the real Agent SDK `query()` with the real `claude` in a
// throwaway git workspace and prompts it to perform exactly the actions a
// run-next iteration performs — edit a file, run a test command, invoke a
// subagent, and git-commit with a `[Tnnn]` tag — then writes every raw SDK
// message as one JSON line to the given output path.
//
// Run once to (re)generate the fixture; it is not part of any test run:
//   node scripts/record-iteration.mjs tests/fixtures/sdk/run-next-real.jsonl
//
// The committed fixture is then trimmed by hand to the messages the condenser
// acts on (assistant tool_use/text, user tool_result) — raw thinking/system
// noise is dropped — and checked into the repo. Needs a working, logged-in
// `claude` and network, like the smoke test.

import { query } from "@anthropic-ai/claude-agent-sdk";
import { execSync } from "node:child_process";
import { mkdtempSync, writeFileSync, appendFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

function resolveClaude() {
  return execSync("command -v claude", { shell: "/bin/bash", encoding: "utf8" }).trim();
}

function makeWorkspace() {
  const dir = mkdtempSync(join(tmpdir(), "specloop-record-"));
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "greet.js"), "export const greet = () => 'hi';\n");
  writeFileSync(
    join(dir, "greet.test.js"),
    "import { greet } from './greet.js';\nif (greet() !== 'hello') { console.error('1 failed'); process.exit(1); }\nconsole.log('1 passed');\n",
  );
  execSync("git init -q && git add -A && git commit -q -m init", { cwd: dir });
  return dir;
}

const PROMPT = `You are running one build-loop iteration (task T001: "make greet return hello").
Do exactly these steps and nothing else, narrating each in one short sentence first:
1. Say: "Starting 001: fix greet".
2. Edit greet.js so greet() returns 'hello'.
3. Run the test with Bash: node greet.test.js
4. Commit with Bash: git add -A && git commit -m "[T001] make greet return hello"
5. Say: "Task 001: done".
Keep replies terse. Do not ask questions.`;

async function main() {
  const out = resolve(process.cwd(), process.argv[2] || "tests/fixtures/sdk/run-next-real.jsonl");
  const claude = resolveClaude();
  const cwd = makeWorkspace();
  writeFileSync(out, "");
  console.log(`record: workspace ${cwd}`);
  console.log(`record: writing ${out}`);

  const abortController = new AbortController();
  for await (const message of query({
    prompt: PROMPT,
    options: {
      cwd,
      pathToClaudeCodeExecutable: claude,
      permissionMode: "acceptEdits",
      abortController,
    },
  })) {
    appendFileSync(out, JSON.stringify(message) + "\n");
    if (message.type === "result") break;
  }
  console.log("record: done");
}

main().catch((err) => {
  console.error(`record: ${err?.message || err}`);
  process.exit(1);
});
