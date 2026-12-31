// What the app was doing when it was closed or died, read from the event log, so that the next start can
// carry on (SPEC section 4). Nothing here starts anything.
import type { Database } from "./db.ts";
import { latestTaskEvent, payloadOrEmpty, saveEvent } from "./events.ts";
import type { GoOnWith } from "./pauses.ts";
import { latestFailure, type Task } from "./tasks.ts";

// The same work is picked up this many times without getting further. Then the user is asked.
export const MAX_RESUMES = 3;

const times = `${MAX_RESUMES} times in a row`;
export const HELD_STEP = `the app was closed ${times} while this step was running, and it did not get further`;
export const HELD_PLAN = `the app was closed ${times} while the plan was being made; ask for it again`;
export const HELD_ANSWER = `the app was closed ${times} while this was being answered; send it again`;

const newestId = (db: Database, sql: string, id: string): number => Number(db.prepare(sql).get(id)?.id ?? 0);

// What an unfinished step goes on with, from what the log says happened in its current try.
export function unfinishedWork(db: Database, task: Task): GoOnWith {
  const { id } = task;
  const started = latestTaskEvent(db, id, "task_started")?.id ?? 0;
  const newTry = newestId(
    db,
    `SELECT MAX(id) AS id FROM events WHERE task_id = ? AND type = 'task_unblocked'
     AND json_extract(payload, '$.to') != 'review' AND json_extract(payload, '$.continued') IS NULL`,
    id,
  );
  // No agent has worked in a folder of this try yet.
  if (task.status === "claimed" || started === 0 || started < newTry) return { kind: "start" };
  const submitted = latestTaskEvent(db, id, "task_submitted")?.id ?? 0;
  if (submitted < started) return { kind: "build" };
  // Work was handed in, so this is a round that corrects it: sent back by the user, or by the checks.
  const sentBack = db
    .prepare(
      `SELECT id, payload FROM events WHERE task_id = ? AND type = 'rejected'
       AND json_extract(payload, '$.to') = 'working' ORDER BY id DESC LIMIT 1`,
    )
    .get(id);
  const failedRound = newestId(
    db,
    `SELECT MAX(id) AS id FROM events WHERE task_id = ? AND type = 'review_result'
     AND json_extract(payload, '$.round') IS NOT NULL`,
    id,
  );
  if (sentBack !== undefined && Number(sentBack.id) > Math.max(failedRound, submitted)) {
    const note = String(payloadOrEmpty(sentBack.payload).note ?? "");
    return { kind: "fix", round: 0, from: "user", findings: note };
  }
  const failure = failedRound > submitted ? latestFailure(db, id) : null;
  if (failure === null) return { kind: "build" };
  return { kind: "fix", round: task.failedReviews, from: failure.from, findings: failure.text };
}

// The builder that was running used a tool and never proved its limits, so nobody builds on its files.
export function unprovenWork(db: Database, taskId: string): boolean {
  const since = latestTaskEvent(db, taskId, "builder_starting")?.id;
  if (since === undefined) return false;
  const after = (types: string) =>
    db
      .prepare(`SELECT 1 FROM events WHERE task_id = ? AND id > ? AND type IN (${types}) LIMIT 1`)
      .get(taskId, since) !== undefined;
  return after("'tool_called', 'file_changed'") && !after("'builder_limits'");
}

export const saveBuilderLimits = (db: Database, taskId: string): void => {
  saveEvent(db, { type: "builder_limits", taskId, payload: {} });
};

// `key`: a task's id, or a name for a plan, a check or a chat message. `byUser`: the user said Go on,
// which starts the count anew.
export function recordResumed(db: Database, key: string, byUser = false): void {
  saveEvent(db, { type: "work_resumed", taskId: key, payload: byUser ? { byUser } : {} });
}

// How often it was picked up since it last got further: an agent changed a file, handed work in or wrote
// a message, the Lead decided, or the user started it anew.
export function resumesInARow(db: Database, key: string): number {
  const since = newestId(
    db,
    `SELECT MAX(id) AS id FROM events WHERE task_id = ? AND (
       type IN ('file_changed', 'task_submitted', 'lead_decision', 'team_message')
       OR (type = 'work_resumed' AND json_extract(payload, '$.byUser') IS NOT NULL)
       OR (type = 'task_unblocked' AND json_extract(payload, '$.continued') IS NULL
           AND json_extract(payload, '$.to') != 'review'))`,
    key,
  );
  const sql = "SELECT COUNT(*) AS n FROM events WHERE task_id = ? AND id > ? AND type = 'work_resumed'";
  return Number(db.prepare(sql).get(key, since)?.n ?? 0);
}

// Tasks the user wanted run again that had not started. `fix`: with Fix it.
export function listWaitingRetries(db: Database): { id: string; fix: boolean }[] {
  return db
    .prepare(
      `SELECT waiting.task_id AS id, json_extract(waiting.payload, '$.fix') AS fix FROM events AS waiting
       JOIN tasks ON tasks.id = waiting.task_id
       WHERE waiting.type = 'retry_waiting' AND tasks.status = 'blocked'
       AND NOT EXISTS (SELECT 1 FROM events WHERE events.task_id = waiting.task_id AND events.id > waiting.id
                       AND events.type IN ('retry_waiting', 'task_blocked', 'task_unblocked'))
       ORDER BY waiting.id`,
    )
    .all()
    .map((row) => ({ id: String(row.id), fix: row.fix === 1 }));
}

export function recordRetryWaiting(db: Database, taskId: string, fix: boolean): void {
  saveEvent(db, { type: "retry_waiting", taskId, payload: { fix } });
}

// Plans the user pressed Start on, oldest first.
export function listStartedPlanIds(db: Database): string[] {
  return db
    .prepare(
      "SELECT task_id, MIN(id) AS first FROM events WHERE type = 'plan_started' GROUP BY task_id ORDER BY first",
    )
    .all()
    .map((row) => String(row.task_id).replace(/^plan:/, ""));
}

export function recordPlanStarted(db: Database, planId: string): void {
  const logId = `plan:${planId}`;
  if (latestTaskEvent(db, logId, "plan_started") !== null) return;
  saveEvent(db, { type: "plan_started", taskId: logId, payload: { planId } });
}
