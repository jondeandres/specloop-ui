// Error and usage-limit patterns, ported verbatim from the plugin's
// `bin/specloop-loop` (ADR-010) so the app loop and the CLI loop treat the same
// session output the same way. These are pure string functions over an
// iteration's captured output; the runner decides what to do with them.

/**
 * Errors worth retrying: a connection or API hiccup, not a failed task. Mirrors
 * the loop script's `TRANSIENT` regex (case-sensitive, as there).
 */
const TRANSIENT =
  /API Error: (Unable to connect|Connection|Request timed out|5[0-9][0-9]|Overloaded)|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|overloaded_error/;

/**
 * A usage-limit message ("You've hit your … limit"), case-insensitive. Digits
 * and hyphens are allowed between "your" and "limit" so "You've hit your 5-hour
 * limit" matches too (as the plugin's pattern since cec1bf4).
 */
const LIMIT_RE = /hit your [a-z0-9 -]*limit/i;

/** Whether `output` looks like a transient network/API error (retryable). */
export function isTransientError(output: string): boolean {
  return TRANSIENT.test(output);
}

/** Whether `output` reports a usage limit (wait for the reset, don't retry). */
export function isUsageLimit(output: string): boolean {
  return LIMIT_RE.test(output);
}

/**
 * Parse a usage-limit reset time out of the session output and return the epoch
 * milliseconds to wait until, +60 s margin, or `null` if no reset time is
 * readable (the caller then waits a flat 30 min, as the script does).
 *
 * The script matches `resets 4:40pm (Europe/Madrid)` — an hour, optional
 * `:minutes`, `am`/`pm`, and an optional parenthesised IANA timezone — and picks
 * the next occurrence of that wall-clock time (today or tomorrow). `now` is
 * injected (epoch ms) so the computation is deterministic in tests.
 */
export function usageLimitResetUntil(output: string, now: number): number | null {
  // Last match wins, as the script greps the whole log and takes `tail -1`.
  const re = /resets (\d{1,2})(?::(\d{2}))? ?(am|pm)(?: \(([^)]+)\))?/gi;
  let match: RegExpExecArray | null;
  let last: RegExpExecArray | null = null;
  while ((match = re.exec(output)) !== null) last = match;
  if (!last) return null;

  let hour = Number(last[1]);
  const minute = last[2] ? Number(last[2]) : 0;
  const ampm = last[3].toLowerCase();
  const tz = last[4];
  if (hour === 12) hour = 0;
  if (ampm === "pm") hour += 12;

  const target = nextWallClock(hour, minute, tz, now);
  if (target === null) return null;
  return target + 60_000;
}

/**
 * Epoch ms of the next time it is `hour:minute` in timezone `tz` (an IANA name;
 * local when undefined), today or tomorrow, strictly after `now`. Returns `null`
 * if the timezone is unusable. `now` is injected so tests are deterministic.
 */
function nextWallClock(hour: number, minute: number, tz: string | undefined, now: number): number | null {
  for (let day = 0; day <= 1; day++) {
    const candidate = wallClockToEpoch(hour, minute, tz, now, day);
    if (candidate === null) return null;
    if (candidate > now) return candidate;
  }
  return null;
}

/**
 * Resolve `hour:minute` on the (now + `dayOffset` days) calendar date in `tz` to
 * epoch ms. Uses `Intl` to read the target zone's current offset, so it works
 * without a timezone database beyond the platform's. `null` if `tz` is invalid.
 */
function wallClockToEpoch(
  hour: number,
  minute: number,
  tz: string | undefined,
  now: number,
  dayOffset: number,
): number | null {
  try {
    const base = now + dayOffset * 86_400_000;
    // The year/month/day in the target zone for the base instant.
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date(base));
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
    const year = get("year");
    const month = get("month");
    const dayOfMonth = get("day");
    if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(dayOfMonth)) {
      return null;
    }
    // Treat the wanted wall clock as if it were UTC, then correct by the zone's
    // offset at that date so the returned instant is the real local time.
    const asUtc = Date.UTC(year, month - 1, dayOfMonth, hour, minute, 0);
    const offset = zoneOffsetMs(tz, asUtc);
    return asUtc - offset;
  } catch {
    return null;
  }
}

/** The offset (ms) of timezone `tz` at instant `utcMs` (local zone when undefined). */
function zoneOffsetMs(tz: string | undefined, utcMs: number): number {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  const parts = dtf.formatToParts(new Date(utcMs));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  let hour = get("hour");
  if (hour === 24) hour = 0; // some engines render midnight as 24
  const localAsUtc = Date.UTC(get("year"), get("month") - 1, get("day"), hour, get("minute"), get("second"));
  return localAsUtc - utcMs;
}
