import { describe, expect, test } from "vitest";

import { isTransientError, isUsageLimit, usageLimitResetUntil } from "./patterns.js";

describe("transient-error detection", () => {
  test("matches the plugin's retryable network/API errors", () => {
    for (const line of [
      "API Error: Unable to connect to Anthropic",
      "API Error: Connection reset",
      "API Error: Request timed out",
      "API Error: 529 server error",
      "API Error: Overloaded",
      "read ECONNRESET",
      "connect ECONNREFUSED",
      "getaddrinfo ENOTFOUND api.anthropic.com",
      "getaddrinfo EAI_AGAIN",
      "socket hang up",
      '{"type":"overloaded_error"}',
    ]) {
      expect(isTransientError(line), line).toBe(true);
    }
  });

  test("does not match a task failure", () => {
    expect(isTransientError("Validator FAIL: a test is red")).toBe(false);
    expect(isTransientError("claude exited with code 1")).toBe(false);
  });
});

describe("usage-limit detection", () => {
  test("matches 'hit your … limit' case-insensitively", () => {
    expect(isUsageLimit("You've hit your usage limit · resets 4:40pm (Europe/Madrid)")).toBe(true);
    expect(isUsageLimit("You've HIT YOUR usage limit")).toBe(true);
    // Faithful to the plugin's `hit your [a-z0-9 -]*limit`; unrelated output
    // does not match.
    expect(isUsageLimit("some other output")).toBe(false);
  });

  test("matches the 5-hour limit message and parses its reset", () => {
    const message = "You've hit your 5-hour limit · resets 10:10am (Europe/Madrid)";
    expect(isUsageLimit(message)).toBe(true);
    // 2026-12-05 10:00 UTC = 11:00 in Madrid (UTC+1 in December), so 10:10am
    // Madrid has passed today → tomorrow 10:10 Madrid = 09:10 UTC, + 60 s.
    const now = Date.UTC(2026, 11, 5, 10, 0, 0);
    expect(usageLimitResetUntil(message, now)).toBe(Date.UTC(2026, 11, 6, 9, 10, 0) + 60_000);
  });
});

describe("usage-limit reset parsing", () => {
  // A fixed "now": 2026-12-05 10:00:00 UTC.
  const now = Date.UTC(2026, 11, 5, 10, 0, 0);

  test("parses an explicit timezone and returns the reset + 60s margin", () => {
    // 15:30 in UTC today is after 10:00 UTC → today 15:30:00 UTC + 60s.
    const until = usageLimitResetUntil("resets 3:30pm (UTC)", now);
    expect(until).toBe(Date.UTC(2026, 11, 5, 15, 30, 0) + 60_000);
  });

  test("rolls to tomorrow when the time has already passed today", () => {
    // 09:00 UTC is before 10:00 UTC → tomorrow 09:00:00 UTC + 60s.
    const until = usageLimitResetUntil("resets 9am (UTC)", now);
    expect(until).toBe(Date.UTC(2026, 11, 6, 9, 0, 0) + 60_000);
  });

  test("handles 12am/12pm and a missing minutes field", () => {
    // 12pm UTC = noon today, after 10:00 → today 12:00 + 60s.
    expect(usageLimitResetUntil("resets 12pm (UTC)", now)).toBe(Date.UTC(2026, 11, 5, 12, 0, 0) + 60_000);
    // 12am UTC = midnight; today's midnight already passed → tomorrow 00:00 + 60s.
    expect(usageLimitResetUntil("resets 12am (UTC)", now)).toBe(Date.UTC(2026, 11, 6, 0, 0, 0) + 60_000);
  });

  test("takes the last match when several reset times appear (tail -1)", () => {
    const text = "resets 11am (UTC)\n…retrying…\nresets 1pm (UTC)";
    expect(usageLimitResetUntil(text, now)).toBe(Date.UTC(2026, 11, 5, 13, 0, 0) + 60_000);
  });

  test("returns null when no reset time is readable", () => {
    expect(usageLimitResetUntil("You've hit your limit (no time)", now)).toBeNull();
  });
});
