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

const CHOSEN_BY_USER = "Chosen by you."; // the same words as for a plan that was changed by hand
const refuse = (reason: string): ChangeResult => ({ ok: false, reason });

// One transaction: of two windows only the first one wins, and a step that has moved on is left alone.
// `name`: of the new agent, for the reason.
export function changeAgent(
  db: Database,
  id: string,
  { to, name, seen }: { to: string; name: string; seen: SeenTask },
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
    set("assigned_agent = ?, assignment_reason = ?", to, CHOSEN_BY_USER);
    const text = `The user gave this step to ${name}.`; // the log shows it as the line of this event
    saveEvent(db, { type: "agent_changed", taskId: id, payload: { from, to, status, text } });
    if (status !== "todo") {
      // As if it was claimed and nothing more: there is no work that could be checked or gone on with.
      set("status = 'blocked', status_before_block = 'claimed'");
      const reason = `the user gave this step to ${name}, which has not begun yet`;
      const payload = { givenTo: to, from: status, to: "blocked", reason };
      saveEvent(db, { type: "task_blocked", taskId: id, payload });
    }
    return { ok: true, before: status };
  });
}

// True while the new agent has not begun: the last thing said about the step is that it was given away.
export const isGivenAway = (db: Database, id: string): boolean =>
  latestTaskEvent(db, id, "task_blocked")?.payload.givenTo !== undefined &&
  getTask(db, id)?.status === "blocked";

// The last change, for the screen. `hasBegun`: a try of the new agent has begun.
export type AgentChange = { from: string | null; to: string; at: string; hasBegun: boolean };

export function agentChange(db: Database, id: string): AgentChange | null {
  const changed = latestTaskEvent(db, id, "agent_changed");
  if (changed === null) return null;
  const { from, to } = changed.payload;
  const started = latestTaskEvent(db, id, "task_started");
  return {
    from: typeof from === "string" ? from : null,
    to: String(to),
    at: changed.timestamp,
    hasBegun: started !== null && started.id > changed.id,
  };
}
