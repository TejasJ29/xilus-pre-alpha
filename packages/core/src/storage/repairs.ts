// What the app repaired by itself, read from the event log, so that the count and a planned repair survive
// a restart (run/repair.ts).
import type { Database } from "./db.ts";
import { latestTaskEvent, saveEvent } from "./events.ts";

// `at`: when it may begin, in milliseconds. `look`: the Lead shall say what to do differently first.
export type Planned = { cause: string; how: "rebuild" | "recheck"; at: number; look: boolean };

export function savePlanned(db: Database, key: string, planned: Planned): void {
  saveEvent(db, { type: "repair_planned", taskId: key, payload: planned });
}

// The user did something with it: the count starts anew.
export function resetRepairs(db: Database, key: string): void {
  if (latestTaskEvent(db, key, "repair_planned") === null) return;
  saveEvent(db, { type: "repair_planned", taskId: key, payload: { reset: true } });
}

// How many repairs since the user last did something: of this cause, and of all causes.
export function repairCount(db: Database, key: string, cause: string): { same: number; all: number } {
  const rows = db
    .prepare(
      `SELECT json_extract(payload, '$.cause') AS cause, json_extract(payload, '$.reset') AS reset
       FROM events WHERE task_id = ? AND type = 'repair_planned' ORDER BY id DESC LIMIT 50`,
    )
    .all(key);
  let [same, all] = [0, 0];
  for (const row of rows) {
    if (row.reset !== null) break;
    all += 1;
    if (row.cause === cause) same += 1;
  }
  return { same, all };
}

// A repair that was planned for the block the task has now, or null.
export function openRepair(db: Database, taskId: string): Planned | null {
  const planned = latestTaskEvent(db, taskId, "repair_planned");
  const blocked = latestTaskEvent(db, taskId, "task_blocked");
  if (planned === null || planned.payload.reset !== undefined) return null;
  if (blocked === null || blocked.id > planned.id) return null;
  return planned.payload as unknown as Planned;
}

// The last repair of the current try or the one before it, for the note in the step's details.
export function lastRepair(db: Database, taskId: string): Planned | null {
  const planned = latestTaskEvent(db, taskId, "repair_planned");
  return planned === null || planned.payload.reset !== undefined
    ? null
    : (planned.payload as unknown as Planned);
}

export function saveAdvice(db: Database, taskId: string, text: string): void {
  saveEvent(db, { type: "repair_advice", taskId, payload: { text } });
}

// What the Lead advised for the try that is about to run or runs.
export function adviceFor(db: Database, taskId: string): string | null {
  const advice = latestTaskEvent(db, taskId, "repair_advice");
  const planned = latestTaskEvent(db, taskId, "repair_planned");
  if (advice === null || (planned !== null && planned.id > advice.id)) return null;
  return String(advice.payload.text);
}

// Plans whose check was to run again and has not started since.
export function listPlansWithRepeat(db: Database): string[] {
  return db
    .prepare(
      `SELECT planned.task_id AS id FROM events AS planned
       WHERE planned.task_id >= 'plan:' AND planned.task_id < 'plan;' AND planned.type = 'repair_planned'
       AND json_extract(planned.payload, '$.reset') IS NULL
       AND NOT EXISTS (SELECT 1 FROM events WHERE events.task_id = planned.task_id AND events.id > planned.id
                       AND events.type IN ('plan_check_started', 'plan_check_failed', 'repair_planned'))`,
    )
    .all()
    .map((row) => String(row.id).slice("plan:".length));
}
