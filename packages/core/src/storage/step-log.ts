// What was saved about one step while it was built, for the window that shows it line by line.
import type { Database } from "./db.ts";
import { payloadOrEmpty, type EventType } from "./events.ts";

export type StepEvent = {
  id: number;
  at: string;
  type: EventType;
  payload: Record<string, unknown>; // untrusted, and it can hold whole files: never pass it on as it is
};
export type StepEvents = {
  folder: string | null; // where its agent works
  events: StepEvent[]; // the oldest first
  hasOlder: boolean;
};

// By the step's own agents: the reviewer, the Lead and whoever answers a question write under the same step.
const OF_AGENT = "'agent_message', 'tool_called', 'file_changed', 'error'";
// By the app: what happened to the work in between.
const OF_APP = "'task_started', 'task_submitted', 'gate_result', 'review_result'";
const BUILDERS = `SELECT assigned_agent FROM tasks WHERE id = :taskId
  UNION SELECT CASE WHEN json_valid(payload) THEN json_extract(payload, '$.from') END FROM events
    WHERE task_id = :taskId AND type = 'agent_changed'`;

// The newest `limit` before the event `before`. Null: there is no such step.
export function stepEvents(
  db: Database,
  taskId: string,
  { before = Number.MAX_SAFE_INTEGER, limit }: { before?: number | undefined; limit: number },
): StepEvents | null {
  const task = db.prepare("SELECT worktree_path FROM tasks WHERE id = ?").get(taskId);
  if (task === undefined) return null;
  const rows = db
    .prepare(
      `SELECT id, timestamp, type, payload FROM events
       WHERE task_id = :taskId AND id < :before
         AND (type IN (${OF_APP}) OR (type IN (${OF_AGENT}) AND agent_id IN (${BUILDERS})))
       ORDER BY id DESC LIMIT :limit`,
    )
    .all({ taskId, before, limit: limit + 1 }); // one more, to know whether there are older ones
  const events = rows.slice(0, limit).map((row) => ({
    id: Number(row.id),
    at: String(row.timestamp),
    type: String(row.type) as EventType,
    payload: payloadOrEmpty(row.payload),
  }));
  return {
    folder: task.worktree_path === null ? null : String(task.worktree_path),
    events: events.reverse(),
    hasOlder: rows.length > limit,
  };
}
