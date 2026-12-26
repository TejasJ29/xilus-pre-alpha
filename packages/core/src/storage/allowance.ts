// How much of the user's Claude allowance is used, in the percentages Claude Code itself reports while
// one of the app's agents runs, and whether the app must pause because of it. Kept in the event log.
// The app sees nothing while none of its agents runs, so a number can be old: `seenAt` says how old.
import type { Database } from "./db.ts";
import { saveEvent } from "./events.ts";

export const WINDOWS = ["five_hour", "seven_day"] as const;
export type WindowName = (typeof WINDOWS)[number];

export type WindowReading = {
  window: WindowName;
  percent: number | null; // null: not reported
  rejected: boolean; // Claude refused to go on: the limit itself was reached
  resetsAt: string; // ISO 8601, UTC
};

// In percent. Null: this window never pauses anything, except when Claude itself refuses.
export type AllowanceLimits = Record<WindowName, number | null>;
export const DEFAULT_LIMITS: AllowanceLimits = { five_hour: 90, seven_day: 95 };

export type AllowancePause = {
  window: WindowName;
  percent: number | null;
  limit: number | null;
  until: string;
};

export type Allowance = {
  windows: (WindowReading & { seenAt: string })[]; // the newest of each; empty before the first run
  limits: AllowanceLimits;
  pause: AllowancePause | null;
};

const listeners = new WeakMap<Database, Set<() => void>>();

// Called after every new reading, new limit and "go on anyway". Returns the function that ends it.
export function onAllowance(db: Database, listener: () => void): () => void {
  const all = listeners.get(db) ?? new Set();
  listeners.set(db, all.add(listener));
  return () => void all.delete(listener);
}

function tell(db: Database): void {
  for (const listener of listeners.get(db) ?? []) {
    try {
      listener();
    } catch (err) {
      console.error(
        `could not act on the new allowance: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}

type Row = { id: number; at: string; payload: Record<string, unknown> };

// The newest event of one of this file's types. `window` null: the types that have no window of
// their own (the limits). The first line of the WHERE lets SQLite use the index of migration 006.
function latestRow(db: Database, type: string, window: WindowName | null = null): Row | null {
  const row = db
    .prepare(
      `SELECT id, timestamp, payload FROM events
       WHERE type IN ('allowance_seen', 'allowance_limits_set', 'allowance_ignored')
         AND type = ? AND json_extract(payload, '$.window') IS ?
       ORDER BY id DESC LIMIT 1`,
    )
    .get(type, window);
  return row === undefined ? null : toRow(row);
}

function toRow(row: Record<string, unknown>): Row {
  const parsed: unknown = JSON.parse(String(row.payload));
  const isRecord = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed);
  const payload = (isRecord ? parsed : {}) as Record<string, unknown>;
  return { id: Number(row.id), at: String(row.timestamp), payload };
}

const isTime = (value: unknown) => typeof value === "string" && !Number.isNaN(Date.parse(value));
const isNumberOrNull = (value: unknown) => value === null || Number.isFinite(value);

type SeenReading = { id: number; at: string; reading: WindowReading };

// The readings of a window, newest first. The caller stops early, so the whole log is never read.
// One with a broken payload counts as never seen.
function* readings(db: Database, window: WindowName): Generator<SeenReading> {
  const rows = db
    .prepare(
      `SELECT id, timestamp, payload FROM events
       WHERE type IN ('allowance_seen', 'allowance_limits_set', 'allowance_ignored')
         AND type = ? AND json_extract(payload, '$.window') = ?
       ORDER BY id DESC`,
    )
    .iterate("allowance_seen", window);
  for (const row of rows) {
    const { percent, rejected, resetsAt } = toRow(row).payload;
    if (!isNumberOrNull(percent) || typeof rejected !== "boolean" || !isTime(resetsAt)) continue;
    const reading = { window, percent, rejected, resetsAt } as WindowReading;
    yield { id: Number(row.id), at: String(row.timestamp), reading };
  }
}

function latestReading(db: Database, window: WindowName): SeenReading | null {
  for (const seen of readings(db, window)) return seen;
  return null;
}

// What the user pressed "go on anyway" for, newest first. More than these few are long over.
function ignoredOf(db: Database, window: WindowName): { id: number; until: string }[] {
  return db
    .prepare(
      `SELECT id, timestamp, payload FROM events
       WHERE type IN ('allowance_seen', 'allowance_limits_set', 'allowance_ignored')
         AND type = ? AND json_extract(payload, '$.window') = ?
       ORDER BY id DESC LIMIT 20`,
    )
    .all("allowance_ignored", window)
    .map(toRow)
    .flatMap(({ id, payload: { until } }) => (isTime(until) ? [{ id, until: String(until) }] : []));
}

// Two readings of one window can give reset times that differ a little: Claude rounds them.
const sameReset = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) <= 10 * 60_000;

// Claude reports all the time, so only news is saved, or the log would fill up.
function isNews(last: WindowReading | null, next: WindowReading): boolean {
  // Every refusal counts: one that comes after "go on anyway" must pause again.
  if (last === null || next.rejected || last.rejected) return true;
  if (!sameReset(last.resetsAt, next.resetsAt)) return true;
  // No percentage tells us nothing new, and must not hide the one we had.
  if (next.percent === null) return false;
  // Rounded to tenths first, because 46.6 - 46.1 is a little less than 0.5 in floating point.
  return last.percent === null || Math.round(Math.abs(next.percent - last.percent) * 10) >= 5;
}

// Saved without a task id on purpose, even if the caller has one: a later event of an approved task
// would end its approval (approvedCommit in tasks.ts).
export function recordReadings(
  db: Database,
  { agentId }: { agentId: string; taskId?: string },
  seen: WindowReading[],
): void {
  const news = seen.filter((r) => isNews(latestReading(db, r.window)?.reading ?? null, r));
  if (news.length === 0) return;
  for (const reading of news) saveEvent(db, { type: "allowance_seen", agentId, payload: reading });
  tell(db);
}

export function saveLimits(db: Database, limits: AllowanceLimits): void {
  saveEvent(db, { type: "allowance_limits_set", payload: limits });
  tell(db);
}

function limitsOf(db: Database): AllowanceLimits {
  const saved = latestRow(db, "allowance_limits_set")?.payload;
  // Broken limits count as never set, so that they cannot switch the pause off.
  const { five_hour, seven_day } = saved ?? {};
  if (!isNumberOrNull(five_hour) || !isNumberOrNull(seven_day)) return DEFAULT_LIMITS;
  return { five_hour, seven_day } as AllowanceLimits;
}

// The user wants to go on although a limit is reached. Counts until the paused window starts anew, and
// not against a refusal by Claude that comes after it. Returns false if nothing is paused.
export function goOnAnyway(db: Database, now = new Date()): boolean {
  let { pause } = readAllowance(db, now);
  if (pause === null) return false;
  // Both windows can be full. One OK covers both, or the app would stay paused after it.
  for (let i = 0; pause !== null && i < WINDOWS.length; i++) {
    saveEvent(db, { type: "allowance_ignored", payload: { window: pause.window, until: pause.until } });
    pause = readAllowance(db, now).pause;
  }
  tell(db);
  return true;
}

// Claude can still refuse a moment after the reset it gave, or the clock of this computer is a little
// fast. A refusal therefore pauses for some minutes, however near or past its reset is.
const REFUSAL_PAUSE_MS = 3 * 60_000;

// Null if it is over.
function pausesUntil({ reading, at }: SeenReading, now: Date): string | null {
  const reset = Date.parse(reading.resetsAt);
  const seen = Date.parse(at);
  let until = reset;
  if (reading.rejected) {
    // Seen in the future: the clock was set back since, so that time says nothing.
    if (seen <= now.getTime()) until = Math.max(reset, seen + REFUSAL_PAUSE_MS);
    else if (reset <= seen) return null;
  }
  return until > now.getTime() ? new Date(until).toISOString() : null;
}

// No reading counts for longer than its window lasts, and a little.
const HOUR_MS = 60 * 60_000;
const COUNTS_FOR_MS: Record<WindowName, number> = { five_hour: 6 * HOUR_MS, seven_day: 8 * 24 * HOUR_MS };

// The reading of a window that says "pause" for the longest time. Not only the newest reading: two runs
// that end together can report 90% and then 89%, and one model can be refused, with a reset of its own,
// while another one is allowed. So a pause lasts until its time, unless the user decides otherwise.
function pauseOf(db: Database, window: WindowName, limit: number | null, now: Date): AllowancePause | null {
  const ignored = ignoredOf(db, window);
  const limitsSet = latestRow(db, "allowance_limits_set")?.id ?? 0;
  // eslint-disable-next-line security/detect-object-injection -- one of two names
  const oldest = now.getTime() - COUNTS_FOR_MS[window];
  let pause: AllowancePause | null = null;
  for (const seen of readings(db, window)) {
    if (Date.parse(seen.at) < oldest) break;
    const until = pausesUntil(seen, now);
    const { percent, rejected } = seen.reading;
    const pauses = rejected || (limit !== null && percent !== null && percent >= limit);
    // "Go on anyway" is for the whole window, but not against a refusal that comes after it.
    const isIgnored = (reset: string) =>
      ignored.some((ok) => ok.id > seen.id || (!rejected && sameReset(ok.until, reset)));
    if (until !== null && pauses && !isIgnored(until)) {
      // Times that differ by minutes are one reset: then the newest number is the one to show.
      const isLater = pause === null || Date.parse(until) > Date.parse(pause.until);
      if (pause === null || (isLater && !sameReset(until, pause.until))) {
        pause = { window, percent, limit, until };
      }
    }
    // New limits are held against the number the user saw then, and nothing before it.
    if (seen.id < limitsSet) break;
  }
  return pause;
}

export function readAllowance(db: Database, now = new Date()): Allowance {
  const limits = limitsOf(db);
  const windows: Allowance["windows"] = [];
  let pause: AllowancePause | null = null;
  for (const window of WINDOWS) {
    const newest = latestReading(db, window);
    // Later than its reset the window has begun anew, and nothing is known about it.
    if (newest !== null && Date.parse(newest.reading.resetsAt) > now.getTime()) {
      windows.push({ ...newest.reading, seenAt: newest.at });
    }
    // eslint-disable-next-line security/detect-object-injection -- one of the two names above
    const found = pauseOf(db, window, limits[window], now);
    // Both windows full: the later end counts.
    if (found !== null && (pause === null || Date.parse(found.until) > Date.parse(pause.until)))
      pause = found;
  }
  return { windows, limits, pause };
}

export const allowancePause = (db: Database, now = new Date()): AllowancePause | null =>
  readAllowance(db, now).pause;
