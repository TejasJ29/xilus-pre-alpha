// What the builder of each running step did last, for the office on the page. Each step's newest line is found
// with the log's index by task, so this stays cheap however long the log is.
import type { Database } from "./db.ts";
import { payloadOrEmpty, type EventType } from "./events.ts";

export type LastStep = {
  taskId: string;
  folder: string | null; // where its agent works
  type: EventType;
  payload: Record<string, unknown>; // untrusted, and it can hold whole files: never pass it on as it is
  at: string;
};

// The last two are a run's end and a try's beginning. They are read too, so that nothing older is taken for
// what goes on now.
const NEWEST = `SELECT type, payload, timestamp FROM events
  WHERE task_id = ? AND agent_id IS ?
    AND type IN ('tool_called', 'file_changed', 'agent_message', 'usage_recorded', 'task_started')
  ORDER BY id DESC LIMIT 1`;

// Only what the step's own agent did: whoever answers its question or checks its work writes under the same
// task.
export function lastSteps(db: Database): LastStep[] {
  const newest = db.prepare(NEWEST);
  return db
    .prepare("SELECT id, assigned_agent, worktree_path FROM tasks WHERE status = 'working' ORDER BY rowid")
    .all()
    .flatMap((task) => {
      const row = newest.get(task.id ?? null, task.assigned_agent ?? null);
      if (row === undefined) return [];
      return {
        taskId: String(task.id),
        folder: task.worktree_path === null ? null : String(task.worktree_path),
        type: String(row.type) as EventType,
        payload: payloadOrEmpty(row.payload),
        at: String(row.timestamp),
      };
    });
}
