// What the agents of one plan say to each other (SPEC section 7). An agent never reaches another one: the
// app takes a message out of its final answer, saves it here, and puts it in a later prompt as data.
//
// A message is an event of the task whose agent wrote or asked, so its id and time are the event's.
import type { Database } from "./db.ts";
import { latestTaskEvent, saveEvent } from "./events.ts";

export const LEAD = "lead";
export const TEAM = "team";

export type NewMessage = {
  kind: "note" | "question" | "answer";
  from: string; // the id of a task, which stands for its agent, or LEAD
  to: string; // the same, or TEAM
  text: string; // untrusted; cleaned by the caller
};
export type Message = NewMessage & { id: number; taskId: string; timestamp: string };

const MAX_SHOWN = 200;

export function saveMessage(db: Database, taskId: string, message: NewMessage): void {
  saveEvent(db, { type: "team_message", taskId, payload: message });
}

function toMessage(row: Record<string, unknown>): Message {
  const { kind, from, to, text } = JSON.parse(String(row.payload)) as NewMessage;
  const place = { id: Number(row.id), taskId: String(row.task_id), timestamp: String(row.timestamp) };
  return { ...place, kind, from, to, text };
}

// The newest ones, oldest first.
export function planMessages(db: Database, planId: string): Message[] {
  return db
    .prepare(
      `SELECT e.id, e.task_id, e.timestamp, e.payload FROM events e JOIN tasks t ON t.id = e.task_id
       WHERE t.plan_id = ? AND e.type = 'team_message' ORDER BY e.id DESC LIMIT ?`,
    )
    .all(planId, MAX_SHOWN)
    .map(toMessage)
    .reverse();
}

// Those of the task's current try. What an earlier try said is about work that is gone.
export function tryMessages(db: Database, taskId: string): Message[] {
  const started = latestTaskEvent(db, taskId, "task_started");
  return db
    .prepare(
      `SELECT id, task_id, timestamp, payload FROM events
       WHERE task_id = ? AND id > ? AND type = 'team_message' ORDER BY id`,
    )
    .all(taskId, started?.id ?? 0)
    .map(toMessage);
}

// Those of the round that goes on now: a round ends when its work is handed in.
export function roundMessages(db: Database, taskId: string): Message[] {
  const start = latestTaskEvent(db, taskId, "task_submitted")?.id ?? 0;
  return tryMessages(db, taskId).filter(({ id }) => id > start);
}

// Those about the work that was handed in last. For a task that is done this is the collected work. When an
// agent leaves its work as it was, the same commit is handed in again: then its earlier words still count.
export function submittedMessages(db: Database, taskId: string): Message[] {
  const submitted = latestTaskEvent(db, taskId, "task_submitted");
  if (submitted === null) return [];
  const row = db
    .prepare(
      `SELECT MAX(id) AS id FROM events WHERE task_id = ? AND id < ? AND type = 'task_submitted'
       AND json_extract(payload, '$.commit') IS NOT ?`,
    )
    .get(taskId, submitted.id, String(submitted.payload.commit));
  const start = Number(row?.id ?? 0);
  const said = tryMessages(db, taskId).filter(({ id }) => id > start && id < submitted.id);
  // What it said in both rounds counts once.
  const isSaidAgain = (message: Message) =>
    said.some(({ id, to, text }) => id > message.id && to === message.to && text === message.text);
  return said.filter((message) => message.kind !== "note" || !isSaidAgain(message));
}
