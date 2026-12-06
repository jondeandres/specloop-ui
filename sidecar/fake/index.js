// Fake agent sidecar (design.md → Fake agent; task 015). Plain JS so the Rust
// supervisor integration tests can spawn it directly (`node fake/index.js
// <scenario>`) with no build step. It makes no Claude calls — it replays a
// scripted scenario and speaks the real wire protocol: JSON lines over stdio,
// one Envelope per line (see ../src/protocol, generated from Rust — ADR-008).
//
// Scenario directives (one JSON object per line in the scenario file):
//   { "emit":    <Envelope> }              write this line to stdout on startup
//   { "on_chat": { "text": "<reply>", "session_id"?: "<id>" } }
//                                          per host `chat`, reply with a
//                                          `chat_delta` echoing the request's
//                                          id + session (so the supervisor can
//                                          route it back). When `session_id` is
//                                          set, finish the turn with a
//                                          `chat_done` carrying it (R2: the host
//                                          persists it as the resume id).
//   { "exit":    { "code": <number> } }    flush, then exit (to test crash +
//                                          restart)
//   { "on_run":  { "events": [ { "type": "...", "payload"?: {...} }, ... ] } }
//                                          per host `run_start`, emit each event
//                                          in order echoing the request's
//                                          id + session (R7 run control: the
//                                          host routes run-* events back by
//                                          session = project path).
//                                          Optional `"lock": true` first writes
//                                          the fake's own PID to
//                                          `<cwd>/files/loop.pid` (as the real
//                                          runner does); optional `"exit": <code>`
//                                          exits after the events — a sidecar
//                                          crash mid-run (ADR-014).
//
// Startup directives (`emit`, `exit`) run in order before stdin is read;
// `on_chat`/`on_run` directives register a per-chat / per-run reply.

import { createInterface } from "node:readline";
import { readFileSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";

const PROTOCOL_VERSION = 1;

// Write a line to stdout *synchronously* (fd 1) so a following process.exit()
// cannot truncate it — the crash scenario relies on `ready` arriving first.
function send(env) {
  writeSync(1, JSON.stringify(env) + "\n");
}

function loadScenario(path) {
  return readFileSync(path, "utf8")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .map((l) => JSON.parse(l));
}

function run(scenarioPath) {
  const directives = loadScenario(scenarioPath);
  const chatReplies = [];
  const runReplies = [];

  for (const d of directives) {
    if ("emit" in d) {
      send(d.emit);
    } else if ("exit" in d) {
      process.exit(d.exit.code);
    } else if ("on_chat" in d) {
      chatReplies.push(d.on_chat);
    } else if ("on_run" in d) {
      runReplies.push(d.on_run);
    }
  }

  // Nothing left to react to: exit cleanly so the pipe closes.
  if (chatReplies.length === 0 && runReplies.length === 0) {
    process.exit(0);
  }

  const rl = createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (trimmed.length === 0) return;
    let env;
    try {
      env = JSON.parse(trimmed);
    } catch {
      return;
    }
    if (env.type === "chat") {
      for (const reply of chatReplies) {
        send({
          v: PROTOCOL_VERSION,
          id: env.id,
          session: env.session,
          type: "chat_delta",
          payload: { text: reply.text },
        });
        if (reply.session_id) {
          send({
            v: PROTOCOL_VERSION,
            id: env.id,
            session: env.session,
            type: "chat_done",
            payload: { session_id: reply.session_id },
          });
        }
      }
    } else if (env.type === "run_start") {
      // Emit each scripted run event in order, echoing the request's id/session
      // so the host routes them back to this project (R7).
      for (const reply of runReplies) {
        if (reply.lock) writeFileSync(join(env.payload.cwd, "files", "loop.pid"), String(process.pid));
        for (const ev of reply.events) {
          send({ v: PROTOCOL_VERSION, id: env.id, session: env.session, type: ev.type, payload: ev.payload });
        }
        if (reply.exit !== undefined) process.exit(reply.exit);
      }
    }
  });
}

const scenario = process.argv[2];
if (!scenario) {
  process.stderr.write("fake sidecar: missing scenario path (argv[2])\n");
  process.exit(2);
}
run(scenario);
