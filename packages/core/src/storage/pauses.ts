// Tasks that wait because the user's Claude allowance ran low (allowance.ts), as the event log knows
// them. Such a task is 'blocked', and its last task_blocked event says why, until when, and with what it
// goes on. An ordinary block saved after that ends the pause.
import type { AllowancePause } from "./allowance.ts";
import type { Database } from "./db.ts";
import { latestTaskEvent, saveEvent } from "./events.ts";
import { blockedSecrets } from "./secrets.ts";
import { getTask, latestSubmission, tryMayStillRun, wasInterrupted, type Task } from "./tasks.ts";

export type Fix = {
  round: number; // 0 when the user sent the work back: that is no automatic fix round
  from: "checks" | "reviewer" | "lead" | "user";
  findings: string;
};

export type GoOnWith =
  | { kind: "start" } // it had no folder yet
  | { kind: "build" } // its folder holds unfinished files
  | ({ kind: "fix" } & Fix) // the same, in the middle of a fix round
  | { kind: "check" }; // its work is handed in: the checks run again

// What an agent did in its folder and the app has not committed.
export type FolderWork = Extract<GoOnWith, { kind: "build" | "fix" }>;

export type TaskPause = AllowancePause & {
  goOnWith: GoOnWith;
  // The agent worked, but was stopped before it proved its limits: nobody builds on those files.
  unproven: boolean;
};

// The payload of the task_blocked event.
export function pausePayload({ goOnWith, unproven, ...pause }: TaskPause): Record<string, unknown> {
  return { paused: pause, goOnWith, ...(unproven ? { unproven } : {}) };
}

// Null for every task that is not paused.
export function taskPause(db: Database, task: Pick<Task, "id" | "status">): TaskPause | null {
  if (task.status !== "blocked") return null;
  const payload = latestTaskEvent(db, task.id, "task_blocked")?.payload;
  if (typeof payload?.paused !== "object" || payload.paused === null) return null;
  const pause = payload.paused as AllowancePause;
  return { ...pause, goOnWith: payload.goOnWith as GoOnWith, unproven: payload.unproven === true };
}

function listBlockedTasks(db: Database): Task[] {
  return db
    .prepare("SELECT id FROM tasks WHERE status = 'blocked' ORDER BY rowid")
    .all()
    .map((row) => getTask(db, String(row.id)))
    .filter((task) => task !== null);
}

export const listPausedTasks = (db: Database): Task[] =>
  listBlockedTasks(db).filter((task) => taskPause(db, task) !== null);

// The user stopped a paused task: from now on it is an ordinary blocked one.
export function endTaskPause(db: Database, task: Task, reason: string): void {
  const payload = { from: "blocked", to: "blocked", reason };
  saveEvent(db, { type: "task_blocked", agentId: task.assignedAgent, taskId: task.id, payload });
}

// Tasks whose folder may be used again although the app was restarted: those that are paused, or blocked
// because of a key in their work. Both are only saved after the run has ended, and nothing else of this try is known to be left. Compare listQuietTasks.
export function listQuietBlockedTasks(db: Database): string[] {
  return listBlockedTasks(db)
    .filter((task) => taskPause(db, task) !== null || blockedSecrets(db, task) !== null)
    .map((task) => task.id)
    .filter((id) => !tryMayStillRun(db, id) && !wasInterrupted(db, id));
}

// What the current try started from, or null if the log does not say.
export function startedFrom(db: Database, id: string): { baseCommit: string; gitLink: string } | null {
  const { baseCommit, gitLink } = latestTaskEvent(db, id, "task_started")?.payload ?? {};
  return typeof baseCommit === "string" && typeof gitLink === "string" ? { baseCommit, gitLink } : null;
}

// The commit a fix round corrects.
export const commitToFix = (db: Database, id: string) => latestSubmission(db, id)?.commit;

const MAX_MESSAGES = 5;

// The last things the agent said in the round it was paused in, oldest first. Untrusted text.
export function lastWords(db: Database, { id, assignedAgent }: Task): string[] {
  const since = Math.max(
    latestTaskEvent(db, id, "task_started")?.id ?? 0,
    latestTaskEvent(db, id, "task_submitted")?.id ?? 0,
  );
  return db
    .prepare(
      `SELECT json_extract(payload, '$.text') AS text FROM events
       WHERE task_id = ? AND id > ? AND type = 'agent_message' AND agent_id = ? ORDER BY id DESC LIMIT ?`,
    )
    .all(id, since, assignedAgent, MAX_MESSAGES)
    .map((row) => row.text)
    .filter((text) => typeof text === "string")
    .reverse();
}

export const newestEventId = (db: Database): number =>
  Number(db.prepare("SELECT MAX(id) AS id FROM events").get()?.id ?? 0);

// True if the agent used a tool since that event.
export function usedToolSince(db: Database, taskId: string, agentId: string, eventId: number): boolean {
  const row = db
    .prepare(
      `SELECT 1 FROM events WHERE task_id = ? AND id > ? AND agent_id = ?
       AND type IN ('tool_called', 'file_changed') LIMIT 1`,
    )
    .get(taskId, eventId, agentId);
  return row !== undefined;
}
