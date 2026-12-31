// The app gives a step that does not get through to a stronger agent by itself, at most twice, and only
// with automatic picking on. Only for a block that another agent can solve: not for the allowance, a
// possible key, a decision of the user, or a step the user stopped. An agent the user chose is never
// changed. The change itself is the same as the user's own (giveTo in task-runner.ts).
import type { AgentRegistry } from "../agents/registry.ts";
import { strongerThan } from "../agents/size-table.ts";
import { CHOSEN_BY_USER, handOvers, type SeenTask, type ChangeBy } from "../storage/agent-change.ts";
import { autoPick } from "../storage/auto-pick.ts";
import type { Database } from "../storage/db.ts";
import { latestTaskEvent } from "../storage/events.ts";
import { repairCount } from "../storage/repairs.ts";
import { submittedCommit, taskSize, type Task } from "../storage/tasks.ts";
import { ruleFor } from "./reasons.ts";
import { MAX_SAME_CAUSE } from "./repair.ts";

export const MAX_HAND_OVERS = 2;

export type HandOver = { to: string; seen: SeenTask; app: ChangeBy };

// Null: leave the step as it is, for the user.
// `repeated`: the app repairs, so a cause that it has tried again twice goes to a stronger agent too.
export function handOverFor(
  db: Database,
  task: Task,
  agents: Pick<AgentRegistry, "find" | "availableIds">,
  { repeated = false } = {},
): HandOver | null {
  if (task.status !== "blocked" || task.assignedAgent === null) return null;
  const block = latestTaskEvent(db, task.id, "task_blocked")?.payload;
  const rule = ruleFor(String(block?.reason ?? ""));
  const cameBack =
    repeated &&
    rule.how === "rebuild" &&
    block?.mayStillRun !== true &&
    repairCount(db, task.id, rule.cause).same >= MAX_SAME_CAUSE;
  const why = block?.handOver ?? (cameBack ? "failed_rounds" : undefined);
  if (why !== "failed_rounds" && why !== "agent_unusable") return null;
  if (!autoPick(db) || task.assignmentReason === CHOSEN_BY_USER) return null;
  if (handOvers(db, task.id) >= MAX_HAND_OVERS) return null;
  const size = taskSize(db, task.id)?.size ?? "normal";
  const isUnusable = why === "agent_unusable";
  // Only what can be used now: nothing is ever switched on for this.
  const usable = agents.availableIds().filter((id) => agents.find(id).ok);
  const to = strongerThan(task.assignedAgent, size, usable, { isUnusable });
  if (to === null) return null;
  const seen = { agent: task.assignedAgent, status: task.status, commit: submittedCommit(db, task.id) };
  const because = isUnusable
    ? "the agent before could not be used"
    : cameBack && block?.handOver === undefined
      ? "the same problem came back"
      : "it did not pass after its fix rounds";
  return { to, seen, app: { by: "app", why: `Handed over, because ${because}.` } };
}
