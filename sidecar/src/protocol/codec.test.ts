import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { describe, expect, test } from "vitest";

import type { Envelope } from "./Envelope.js";
import { PROTOCOL_VERSION, decode, encode, envelope, isEnvelope } from "./codec.js";

describe("protocol codec", () => {
  test("round-trips an envelope through encode/decode", () => {
    const env = envelope("req-1", "plan", { type: "chat", payload: { text: "hi" } });
    const line = encode(env);
    expect(JSON.parse(line)).toMatchObject({
      v: PROTOCOL_VERSION,
      id: "req-1",
      session: "plan",
      type: "chat",
      payload: { text: "hi" },
    });
    expect(decode(line)).toEqual(env);
  });

  test("decode rejects a non-envelope line", () => {
    expect(() => decode(JSON.stringify({ hello: "world" }))).toThrow();
    expect(() => decode("not json")).toThrow();
  });

  test("a sessionless message carries session null", () => {
    const env = envelope("boot", null, { type: "ready", payload: { protocol: PROTOCOL_VERSION } });
    expect(env.session).toBeNull();
    expect(isEnvelope(JSON.parse(encode(env)))).toBe(true);
  });

  test("cancel has no payload", () => {
    const env = envelope("c1", "plan", { type: "cancel" });
    const back = decode(encode(env));
    expect(back.type).toBe("cancel");
    expect("payload" in back).toBe(false);
  });
});

// Every Envelope embedded in a fake-sidecar scenario must be a valid protocol
// envelope (AC: "fake scenarios validate against them"). We parse each `emit`
// directive and run it through the generated-type guard.
describe("fake-sidecar scenarios validate against the protocol", () => {
  const dir = join(dirname(fileURLToPath(import.meta.url)), "../../../tests/fixtures/sidecar");
  const scenarios = readdirSync(dir).filter((f) => f.endsWith(".jsonl"));

  test("there is at least one scenario", () => {
    expect(scenarios.length).toBeGreaterThan(0);
  });

  for (const file of scenarios) {
    test(`${file}: every emitted envelope is valid`, () => {
      const lines = readFileSync(join(dir, file), "utf8")
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l.length > 0);
      for (const line of lines) {
        const directive = JSON.parse(line) as Record<string, unknown>;
        if ("emit" in directive) {
          const env = directive.emit as Envelope;
          expect(isEnvelope(env), `${file}: ${line}`).toBe(true);
          // decode() must accept its own encoding.
          expect(decode(encode(env))).toEqual(env);
        }
      }
    });
  }
});
