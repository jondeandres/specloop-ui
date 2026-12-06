// Smoke test (R2/R4/R9, design.md §Validation, ADR-012/013): start the REAL
// agent sidecar with the REAL `claude` and drive short exchanges in a throwaway
// workspace over the real wire protocol (JSON-line Envelopes over stdio). The
// workspace's `.claude/settings.json` allows `Edit(docs/**)` like the plugin's,
// so exchange C proves the spec hold survives an allow rule (ADR-013). Not part
// of `pnpm test:all` (it needs a working `claude` and network); run it with
// `pnpm test:smoke`.
//
// The sidecar's agent paths (plan turn, AskUserQuestion, spec-edit approval) were
// otherwise only exercised against recorded/fake streams; this is the one check
// that they behave against the real SDK. The exchanges:
//   A. plan       — one chat; expect ≥1 chat_delta and a chat_done with a session id.
//   B. question   — a prompt that makes the agent call AskUserQuestion; expect a
//                   `question`, answer it, and the turn ends with chat_done.
//   C. proposal   — a prompt that makes the agent Edit docs/spec.md; the PreToolUse
//                   hook must hold it despite the Edit(docs/**) allow: expect a
//                   `spec_proposal` with the right path/before/after; reject it and
//                   assert docs/spec.md is byte-for-byte unchanged.
//
// Every envelope the sidecar emits during an exchange is appended to
// `<workspace>/files/<name>.jsonl`; on failure the path is printed so the raw
// stream can be inspected.

import { spawn, execSync } from "node:child_process";
import { createInterface } from "node:readline";
import { mkdtempSync, writeFileSync, appendFileSync, readFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
// SPECLOOP_SIDECAR_ENTRY runs the smoke against another entry, e.g. the release bundle.
const sidecarEntry = process.env.SPECLOOP_SIDECAR_ENTRY ?? join(repoRoot, "sidecar", "dist", "index.js");
const PROTOCOL_VERSION = 1;
const TIMEOUT_MS = 120_000; // per exchange

const SPEC_BEFORE = "# Spec\n\n## R1\n\nThe app greets the user.\n";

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
  mkdirSync(join(dir, "files"), { recursive: true });
  mkdirSync(join(dir, ".claude"), { recursive: true });
  // A minimal workspace so the agent has a cwd and a spec to look at / edit.
  writeFileSync(join(dir, "CLAUDE.md"), "# Smoke test workspace\n");
  writeFileSync(join(dir, "docs", "spec.md"), SPEC_BEFORE);
  // The plugin's settings allow Edit(docs/**). claude applies allow rules before
  // canUseTool, so this is the bypass ADR-013's PreToolUse hook must close: the
  // spec edit must still be held for approval even though the edit is allowed.
  writeFileSync(
    join(dir, ".claude", "settings.json"),
    JSON.stringify({ permissions: { allow: ["Edit(docs/**)", "Write(docs/**)"] } }) + "\n",
  );
  return dir;
}

function fail(message, recordPath) {
  console.error(`smoke: FAIL — ${message}`);
  if (recordPath) console.error(`smoke: raw stream at ${recordPath}`);
  process.exit(1);
}

async function main() {
  const claude = resolveClaude();
  if (!claude) fail("`claude` is not on PATH; install it to run the smoke test");

  const cwd = makeWorkspace();
  const session = cwd; // one session (project path) for the whole run
  console.log(`smoke: workspace ${cwd}`);
  console.log(`smoke: claude ${claude}`);

  const child = spawn(process.execPath, [sidecarEntry], { stdio: ["pipe", "pipe", "inherit"] });
  const send = (env) => child.stdin.write(JSON.stringify(env) + "\n");

  // Route every inbound envelope to the active exchange's line handler. One
  // exchange runs at a time, sequenced by awaiting each runExchange() below.
  let onLine = () => {};
  const rl = createInterface({ input: child.stdout });
  let ready;
  const readyPromise = new Promise((resolve) => (ready = resolve));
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
      ready();
      return;
    }
    onLine(env);
  });

  await readyPromise;

  /**
   * Run one exchange: send `chatText`, record every emitted envelope to
   * files/<name>.jsonl, and let `onEnvelope(env, ctx)` react (answer a question,
   * decide a proposal, …). Resolves with the recorded envelopes on `chat_done`
   * or `error`. `id` correlates the chat with its question/answer/decision.
   */
  function runExchange(name, chatText, onEnvelope) {
    const recordPath = join(cwd, "files", `${name}.jsonl`);
    writeFileSync(recordPath, ""); // truncate
    const envelopes = [];
    const id = `smoke-${name}`;
    return new Promise((resolve) => {
      const timer = setTimeout(
        () => fail(`${name}: no chat_done within ${TIMEOUT_MS / 1000}s`, recordPath),
        TIMEOUT_MS,
      );
      onLine = (env) => {
        if (env.session && env.session !== session) return;
        appendFileSync(recordPath, JSON.stringify(env) + "\n");
        envelopes.push(env);
        onEnvelope?.(env, { id, send, session });
        if (env.type === "chat_done" || env.type === "error") {
          clearTimeout(timer);
          onLine = () => {};
          resolve({ envelopes, recordPath });
        }
      };
      send({
        v: PROTOCOL_VERSION,
        id,
        session,
        type: "chat",
        payload: { text: chatText, cwd, claude_path: claude, resume: null },
      });
    });
  }

  // ── Exchange A: a plain plan turn ──────────────────────────────────────────
  const a = await runExchange("plan", "Reply with exactly the word: pong. Do not use any tools.");
  const aErr = a.envelopes.find((e) => e.type === "error");
  if (aErr) fail(`plan turn errored: ${aErr.payload.message}`, a.recordPath);
  const aDeltas = a.envelopes.filter((e) => e.type === "chat_delta").length;
  const aDone = a.envelopes.find((e) => e.type === "chat_done");
  if (aDeltas === 0) fail("plan: no assistant text streamed (expected ≥1 chat_delta)", a.recordPath);
  if (!aDone?.payload.session_id) fail("plan: chat_done carried no SDK session id", a.recordPath);
  console.log(`smoke: A plan — ${aDeltas} delta(s), session ${aDone.payload.session_id}`);

  // ── Exchange B: an answered AskUserQuestion ────────────────────────────────
  let questionSeen = null;
  const b = await runExchange(
    "question",
    "Use the AskUserQuestion tool to ask me whether to use TypeScript or JavaScript " +
      "for a new project. Offer both as options. After I answer, reply with one short sentence.",
    (env, ctx) => {
      if (env.type !== "question") return;
      questionSeen = env;
      // Answer each question with its first option's label (SDK contract:
      // answers keyed by the question text → selected label).
      const answers = {};
      for (const q of env.payload.questions) {
        answers[q.question] = q.options[0]?.label ?? "yes";
      }
      ctx.send({ v: PROTOCOL_VERSION, id: ctx.id, session: ctx.session, type: "answer", payload: { answers } });
    },
  );
  const bErr = b.envelopes.find((e) => e.type === "error");
  if (bErr) fail(`question turn errored: ${bErr.payload.message}`, b.recordPath);
  if (!questionSeen) fail("question: the agent never emitted an AskUserQuestion", b.recordPath);
  if (!Array.isArray(questionSeen.payload.questions) || questionSeen.payload.questions.length === 0) {
    fail("question: the `question` message carried no questions", b.recordPath);
  }
  if (!b.envelopes.find((e) => e.type === "chat_done")) {
    fail("question: the turn did not end with chat_done after answering", b.recordPath);
  }
  console.log(`smoke: B question — answered ${questionSeen.payload.questions.length} question(s), chat_done`);

  // ── Exchange C: a rejected spec edit ───────────────────────────────────────
  let proposalSeen = null;
  const c = await runExchange(
    "proposal",
    "Edit the file docs/spec.md: add a new section '## R2' with the line " +
      "'The app says goodbye on exit.' Use the Edit tool on docs/spec.md.",
    (env, ctx) => {
      if (env.type !== "spec_proposal") return;
      proposalSeen = env;
      // Reject the edit (no message → the sidecar uses its REJECT_MESSAGE).
      ctx.send({
        v: PROTOCOL_VERSION,
        id: ctx.id,
        session: ctx.session,
        type: "proposal_decision",
        payload: { accept: false },
      });
    },
  );
  const cErr = c.envelopes.find((e) => e.type === "error");
  if (cErr) fail(`proposal turn errored: ${cErr.payload.message}`, c.recordPath);
  if (!proposalSeen) fail("proposal: the agent never proposed a spec edit", c.recordPath);
  if (proposalSeen.payload.path !== "docs/spec.md") {
    fail(`proposal: wrong path ${proposalSeen.payload.path} (expected docs/spec.md)`, c.recordPath);
  }
  if (proposalSeen.payload.before !== SPEC_BEFORE) {
    fail("proposal: `before` did not match the spec on disk", c.recordPath);
  }
  if (typeof proposalSeen.payload.after !== "string" || proposalSeen.payload.after === proposalSeen.payload.before) {
    fail("proposal: `after` was missing or identical to `before`", c.recordPath);
  }
  // The rejection must leave the file untouched.
  const specNow = readFileSync(join(cwd, "docs", "spec.md"), "utf8");
  if (specNow !== SPEC_BEFORE) fail("proposal: docs/spec.md changed despite the rejection", c.recordPath);
  console.log("smoke: C proposal — rejected; docs/spec.md unchanged");

  // ── Exchange D: ACCEPT a spec edit that CREATES docs/spec.md (task 033) ──────
  // A fresh workspace with no docs/spec.md. Accepting the proposal must leave the
  // file written with the proposed content — the regression C005/033 targets: a
  // bare `allow` made the Write fail the CLI's updatedInput schema check.
  rmSync(join(cwd, "docs", "spec.md"), { force: true });
  let createSeen = null;
  const d = await runExchange(
    "accept-create",
    "There is no docs/spec.md yet. Create docs/spec.md with exactly this content and nothing else:\n" +
      "# Spec\n\n## R1\n\nThe app greets the user.\nUse the Write tool on docs/spec.md.",
    (env, ctx) => {
      if (env.type !== "spec_proposal") return;
      createSeen = env;
      ctx.send({
        v: PROTOCOL_VERSION,
        id: ctx.id,
        session: ctx.session,
        type: "proposal_decision",
        payload: { accept: true },
      });
    },
  );
  const dErr = d.envelopes.find((e) => e.type === "error");
  if (dErr) fail(`accept-create turn errored: ${dErr.payload.message}`, d.recordPath);
  if (!createSeen) fail("accept-create: the agent never proposed creating the spec", d.recordPath);
  if (createSeen.payload.before !== "") {
    fail("accept-create: `before` was not empty for a spec that does not exist", d.recordPath);
  }
  let specCreated;
  try {
    specCreated = readFileSync(join(cwd, "docs", "spec.md"), "utf8");
  } catch {
    fail("accept-create: docs/spec.md was not written after accepting (updatedInput regression)", d.recordPath);
  }
  if (specCreated !== createSeen.payload.after) {
    fail("accept-create: docs/spec.md content does not match the accepted proposal", d.recordPath);
  }
  console.log("smoke: D accept-create — docs/spec.md written with the accepted content");

  // ── Exchange E: a plain Write of a NEW non-spec file (task 033) ─────────────
  // The non-spec Write goes through the fall-through allow; with a bare allow the
  // CLI rejected it, so the agent could never Write any new file. It must succeed.
  const e = await runExchange(
    "write-nonspec",
    "Create the file docs/design.md with exactly this content and nothing else:\n" +
      "# Design\n\nArchitecture notes.\nUse the Write tool on docs/design.md.",
  );
  const eErr = e.envelopes.find((ev) => ev.type === "error");
  if (eErr) fail(`write-nonspec turn errored: ${eErr.payload.message}`, e.recordPath);
  let designCreated;
  try {
    designCreated = readFileSync(join(cwd, "docs", "design.md"), "utf8");
  } catch {
    fail("write-nonspec: docs/design.md was not written (updatedInput regression)", e.recordPath);
  }
  if (!designCreated.includes("Architecture notes.")) {
    fail("write-nonspec: docs/design.md did not contain the written content", e.recordPath);
  }
  console.log("smoke: E write-nonspec — docs/design.md written by a plain Write");

  child.kill();
  rmSync(cwd, { recursive: true, force: true });
  console.log("smoke: PASS — plan, answered question, rejected spec edit, accepted spec creation, non-spec Write");
  process.exit(0);
}

main().catch((e) => fail(String(e)));
