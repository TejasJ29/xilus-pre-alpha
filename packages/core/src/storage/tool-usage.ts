// How much of each AI is used, for the page: the limits of the user's plan as the tool itself reports them
// while it works, and the tokens of the last day. Only to look at: nothing pauses because of it. What can
// pause the app is Claude's allowance (allowance.ts), whose newest numbers are shown here too.
import { readAllowance, type WindowName } from "./allowance.ts";
import type { Database } from "./db.ts";
import { payloadOrEmpty, saveEvent } from "./events.ts";

// One limit of a plan, such as the one for five hours. `key`: what the tool tells it apart by. `name`: only for
// a limit beside the usual ones. Null minutes or reset: this message did not say.
export type PlanLimit = {
  key: string;
  minutes: number | null;
  name: string | null;
  percent: number;
  resetsAt: string | null;
};
// `percent` null: Claude refused and gave no number.
export type SeenLimit = {
  minutes: number;
  name: string | null;
  percent: number | null;
  resetsAt: string | null;
  seenAt: string;
};
export type DayTokens = { read: number; written: number };
export type ToolUsage = { limits: SeenLimit[]; day: DayTokens };

const isTime = (value: unknown): value is string =>
  typeof value === "string" && !Number.isNaN(Date.parse(value));

// The newest of each, per tool. Read from the log once; after that every new one comes by here.
type Known = Map<string, Map<string, SeenLimit>>;
const known = new WeakMap<Database, Known>();

function keep(all: Known, tool: string, key: string, limit: SeenLimit): void {
  const ofTool = all.get(tool) ?? new Map<string, SeenLimit>();
  all.set(tool, ofTool.set(key, limit));
}

function knownOf(db: Database): Known {
  const before = known.get(db);
  if (before !== undefined) return before;
  const all: Known = new Map();
  const rows = db
    .prepare("SELECT timestamp, payload FROM events WHERE type = 'plan_limit_seen' ORDER BY id")
    .iterate();
  for (const row of rows) {
    const { tool, key, minutes, name, percent, resetsAt } = payloadOrEmpty(row.payload);
    if (
      typeof tool !== "string" ||
      typeof key !== "string" ||
      typeof minutes !== "number" ||
      typeof percent !== "number"
    )
      continue;
    keep(all, tool, key, {
      ...{ minutes, percent, seenAt: String(row.timestamp) },
      name: typeof name === "string" ? name : null,
      resetsAt: isTime(resetsAt) ? resetsAt : null,
    });
  }
  known.set(db, all);
  return all;
}

const MINUTE_MS = 60_000;
// Tools report all the time, so only news is saved, or the log would fill up.
function isNews(last: SeenLimit | undefined, next: SeenLimit, now: number): boolean {
  if (last === undefined || now - Date.parse(last.seenAt) > 10 * MINUTE_MS) return true;
  if ((last.resetsAt === null) !== (next.resetsAt === null)) return true;
  if (last.resetsAt !== null && next.resetsAt !== null) {
    const apart = Math.abs(Date.parse(last.resetsAt) - Date.parse(next.resetsAt));
    if (apart > 10 * MINUTE_MS) return true;
  }
  if (last.minutes !== next.minutes || last.percent === null || next.percent === null) return true;
  return Math.abs(last.percent - next.percent) >= 0.5;
}

// Without a task id on purpose, as in allowance.ts: a later event would end the approval of a task.
export function recordPlanLimits(
  db: Database,
  { tool, agentId }: { tool: string; agentId: string },
  seen: PlanLimit[],
): void {
  const all = knownOf(db);
  const now = new Date();
  for (const { key, ...said } of seen) {
    const last = all.get(tool)?.get(key);
    // What a message leaves out has not changed. Without this an old number would outlive its reset.
    const isSame = last !== undefined && isCurrent(last, now);
    const minutes = said.minutes ?? last?.minutes;
    if (minutes === undefined) continue;
    const limit: SeenLimit = {
      minutes,
      name: said.name ?? last?.name ?? null,
      percent: said.percent,
      resetsAt: said.resetsAt ?? (isSame ? last.resetsAt : null),
      seenAt: now.toISOString(),
    };
    if (!isNews(last, limit, now.getTime())) continue;
    const { name, percent, resetsAt } = limit;
    const payload = { tool, key, minutes, name, percent, resetsAt };
    saveEvent(db, { type: "plan_limit_seen", agentId, payload });
    keep(all, tool, key, limit);
  }
}

// After its reset a limit has begun anew, and nothing is known about it.
function isCurrent({ minutes, resetsAt, seenAt }: SeenLimit, now: Date): boolean {
  const until = resetsAt === null ? Date.parse(seenAt) + minutes * MINUTE_MS : Date.parse(resetsAt);
  return until > now.getTime();
}

const CLAUDE_MINUTES: Record<WindowName, number> = { five_hour: 5 * 60, seven_day: 7 * 24 * 60 };

function claudeLimits(db: Database, now: Date): SeenLimit[] {
  return readAllowance(db, now).windows.map(({ window, percent, resetsAt, seenAt }) => ({
    // eslint-disable-next-line security/detect-object-injection -- one of two names
    minutes: CLAUDE_MINUTES[window],
    ...{ name: null, percent, resetsAt, seenAt },
  }));
}

const DAY_MS = 24 * 60 * MINUTE_MS;
const count = (value: unknown) =>
  Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 1e12 ? (value as number) : 0;

// Which AI a run was. Claude's say nothing. Neither do those from before this was noted: then a job of the Lead
// was Codex if it names no price and no time, which Codex never does.
function toolOf(agentId: unknown, { tool, costUsd, durationMs }: Record<string, unknown>): string {
  if (typeof tool === "string") return tool;
  if (agentId === "codex" || agentId === "opencode") return agentId;
  return costUsd === null && durationMs === null ? "codex" : "claude";
}

function tokensOfDay(db: Database, now: Date): Map<string, DayTokens> {
  const found = new Map<string, DayTokens>();
  const rows = db
    .prepare("SELECT agent_id, payload FROM events WHERE type = 'usage_recorded' AND timestamp >= ?")
    .iterate(new Date(now.getTime() - DAY_MS).toISOString());
  for (const row of rows) {
    const payload = payloadOrEmpty(row.payload);
    const { usage } = payload;
    const tokens = (typeof usage === "object" && usage !== null ? usage : {}) as Record<string, unknown>;
    const id = toolOf(row.agent_id, payload);
    const { read, written } = found.get(id) ?? { read: 0, written: 0 };
    found.set(id, {
      read:
        read +
        count(tokens.input_tokens) +
        count(tokens.cache_read_input_tokens) +
        count(tokens.cache_creation_input_tokens),
      written: written + count(tokens.output_tokens),
    });
  }
  return found;
}

// Every tool there is something to say about. The caller adds those that are only connected.
export function usageByTool(db: Database, now = new Date()): Map<string, ToolUsage> {
  const day = tokensOfDay(db, now);
  const limits = new Map([...knownOf(db)].map(([tool, seen]) => [tool, [...seen.values()]]));
  limits.set("claude", claudeLimits(db, now));
  const found = new Map<string, ToolUsage>();
  for (const tool of new Set([...limits.keys(), ...day.keys()])) {
    const current = (limits.get(tool) ?? []).filter((limit) => isCurrent(limit, now));
    const tokens = day.get(tool) ?? { read: 0, written: 0 };
    if (current.length === 0 && tokens.read + tokens.written === 0) continue;
    const byLength = (a: SeenLimit, b: SeenLimit) =>
      Number(a.name !== null) - Number(b.name !== null) || a.minutes - b.minutes;
    found.set(tool, { limits: current.toSorted(byLength), day: tokens });
  }
  return found;
}
