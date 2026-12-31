// The user gives a step of a running plan to another agent (SPEC 14a). Only what the log and the task say
// about it: who may be chosen, and when, is decided by the task runner (giveTo in run/task-runner.ts).
//
// Work that exists is over with this: the new agent starts anew, in a folder and branch of its own. So the
// step is blocked by an event of its own, which ends a pause, a finding and everything else that said how
// the old agent's work goes on. The next try begins like every other one.
import { inTransaction, type Database } from "./db.ts";
import { latestTaskEvent, saveEvent } from "./events.ts";
import type { TaskStatus } from "./task-states.ts";
import { getTask, submittedCommit } from "./tasks.ts";

// What the user saw when they chose. `commit`: the finished work, or null.
export type SeenTask = { agent: string | null; status: string; commit: string | null };

export type ChangeResult = { ok: true; before: TaskStatus } | { ok: false; reason: string };

export const CHOSEN_BY_USER = "Chosen by you."; // the same words as for a plan that was changed by hand
// `by` is "app" for a change the app made by itself; `why` then says why, in a few words.
export type ChangeBy = { by: "app"; why: string };
const refuse = (reason: string): ChangeResult => ({ ok: false, reason });

// One transaction: of two windows only the first one wins, and a step that has moved on is left alone.
// `name`: of the new agent, for the reason.
export function changeAgent(
  db: Database,
  id: string,
  { to, name, seen, app }: { to: string; name: string; seen: SeenTask; app?: ChangeBy },
): ChangeResult {
  return inTransaction(db, () => {
    const task = getTask(db, id);
    if (task === null) return refuse("the task is gone");
    const { status, assignedAgent: from } = task;
    if (from !== seen.agent || status !== seen.status || submittedCommit(db, id) !== seen.commit) {
      return refuse("the step changed since you looked at it; look again");
    }
    if (from === to) return refuse("the step has this agent already; press Try again to start it over");
    if (status !== "todo" && status !== "blocked" && status !== "review") {
      return refuse(`the step is ${status}`);
    }
    const set = (column: string, ...values: (string | null)[]) =>
      db
        .prepare(`UPDATE tasks SET ${column}, updated_at = ? WHERE id = ?`)
        .run(...values, new Date().toISOString(), id);
    const who = app === undefined ? "The user" : "The app";
    set("assigned_agent = ?, assignment_reason = ?", to, app === undefined ? CHOSEN_BY_USER : app.why);
    const text = `${who} gave this step to ${name}.`; // the log shows it as the line of this event
    saveEvent(db, { type: "agent_changed", taskId: id, payload: { from, to, status, text, ...app } });
    if (status !== "todo") {
      // As if it was claimed and nothing more: there is no work that could be checked or gone on with.
      set("status = 'blocked', status_before_block = 'claimed'");
      const reason = `${who.toLowerCase()} gave this step to ${name}, which has not begun yet`;
      const payload = { givenTo: to, from: status, to: "blocked", reason };
      saveEvent(db, { type: "task_blocked", taskId: id, payload });
    }
    return { ok: true, before: status };
  });
}

// How often the app has given this step on by itself.
export function handOvers(db: Database, id: string): number {
  const sql = `SELECT COUNT(*) AS n FROM events WHERE task_id = ? AND type = 'agent_changed'
    AND json_extract(payload, '$.by') = 'app'`;
  return Number(db.prepare(sql).get(id)?.n ?? 0);
}

// Steps the app gave on whose new try nothing has asked for yet.
export function listGivenByApp(db: Database): string[] {
  return db
    .prepare(
      `SELECT blocked.task_id AS id FROM events AS blocked JOIN tasks ON tasks.id = blocked.task_id
       WHERE tasks.status = 'blocked' AND blocked.type = 'task_blocked'
       AND json_extract(blocked.payload, '$.givenTo') IS NOT NULL
       AND EXISTS (SELECT 1 FROM events WHERE events.task_id = blocked.task_id AND events.type = 'agent_changed'
                   AND events.id < blocked.id AND json_extract(events.payload, '$.by') = 'app')
       AND NOT EXISTS (SELECT 1 FROM events WHERE events.task_id = blocked.task_id AND events.id > blocked.id
                       AND events.type IN ('task_blocked', 'task_unblocked', 'retry_waiting', 'agent_changed'))`,
    )
    .all()
    .map((row) => String(row.id));
}

// True while the new agent has not begun: the last thing said about the step is that it was given away.
export const isGivenAway = (db: Database, id: string): boolean =>
  latestTaskEvent(db, id, "task_blocked")?.payload.givenTo !== undefined &&
  getTask(db, id)?.status === "blocked";

// The last change, for the screen. `hasBegun`: a try of the new agent has begun.
export type AgentChange = {
  from: string | null;
  to: string;
  at: string;
  hasBegun: boolean;
  why: string | null; // set when the app did it by itself
};

export function agentChange(db: Database, id: string): AgentChange | null {
  const changed = latestTaskEvent(db, id, "agent_changed");
  if (changed === null) return null;
  const { from, to, why } = changed.payload;
  const started = latestTaskEvent(db, id, "task_started");
  return {
    from: typeof from === "string" ? from : null,
    to: String(to),
    at: changed.timestamp,
    why: typeof why === "string" ? why : null,
    hasBegun: started !== null && started.id > changed.id,
  };
}
