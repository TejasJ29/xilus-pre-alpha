// What the report about one finished job (a plan) is made from. It only reads.
import type { Database } from "./db.ts";
import { payloadOrEmpty, type EventType, type StoredEvent } from "./events.ts";
import { planLogId } from "./plan-final.ts";

const ABOUT_JOB: EventType[] = [
  "plan_approved",
  "plan_started",
  "plan_check_failed",
  "plan_merged",
  "plan_dropped",
  "plan_undone",
  "task_started",
  "task_submitted",
  "task_blocked",
  "task_cancelled",
  "gate_result",
  "review_result",
  "lead_decision",
  "task_approved",
  "rejected",
  "agent_changed",
  "usage_recorded",
];
const quoted = (types: EventType[]) => types.map((type) => `'${type}'`).join(", ");

export type JobStep = { id: string; goal: string; status: string; agentId: string };
export type JobEvents = { goal: string; steps: JobStep[]; events: StoredEvent[] };

// Null: there is no such plan. The oldest event first.
export function jobEvents(db: Database, planId: string): JobEvents | null {
  const plan = db.prepare("SELECT goal FROM plans WHERE id = ?").get(planId);
  if (plan === undefined) return null;
  const steps = db
    .prepare("SELECT id, goal, status, assigned_agent FROM tasks WHERE plan_id = ? ORDER BY rowid")
    .all(planId)
    .map((row) => ({
      id: String(row.id),
      goal: String(row.goal),
      status: String(row.status),
      agentId: String(row.assigned_agent ?? ""),
    }));
  // One after the other: for each of them SQLite uses the index by task.
  const ofTask = db.prepare(
    `SELECT id, timestamp, agent_id, task_id, type, payload FROM events
     WHERE task_id = ? AND type IN (${quoted(ABOUT_JOB)}) ORDER BY id`,
  );
  const events = [planLogId(planId), ...steps.map(({ id }) => id)]
    .flatMap((id) => ofTask.all(id))
    .map((row) => ({
      id: Number(row.id),
      timestamp: String(row.timestamp),
      agentId: row.agent_id === null ? null : String(row.agent_id),
      taskId: String(row.task_id),
      type: String(row.type) as EventType,
      payload: payloadOrEmpty(row.payload),
    }))
    .sort((a, b) => a.id - b.id);
  return { goal: String(plan.goal), steps, events };
}

export type LimitReading = { at: string; percent: number; resetsAt: string };

// What Claude said about one of its limits in this time, the oldest first, with the last reading before it.
export function limitReadings(
  db: Database,
  window: "five_hour" | "seven_day",
  { since, until }: { since: string; until: string },
): LimitReading[] {
  const select = `SELECT timestamp, payload FROM events
    WHERE type IN ('allowance_seen', 'allowance_limits_set', 'allowance_ignored')
      AND type = 'allowance_seen' AND json_extract(payload, '$.window') = ?`; // the words of the index
  const before = db.prepare(`${select} AND timestamp < ? ORDER BY id DESC LIMIT 1`).all(window, since);
  const during = db
    .prepare(`${select} AND timestamp >= ? AND timestamp <= ? ORDER BY id`)
    .all(window, since, until);
  return [...before, ...during].flatMap((row) => {
    const { percent, resetsAt } = payloadOrEmpty(row.payload);
    if (typeof percent !== "number" || typeof resetsAt !== "string") return [];
    return Number.isNaN(Date.parse(resetsAt)) ? [] : [{ at: String(row.timestamp), percent, resetsAt }];
  });
}

// The plans that came into a project last, the newest first.
export function lastMergedPlans(db: Database, count: number): string[] {
  return db
    .prepare("SELECT task_id FROM events WHERE type = 'plan_merged' ORDER BY id DESC LIMIT ?")
    .all(count)
    .map((row) => String(row.task_id).replace(/^plan:/, ""));
}
