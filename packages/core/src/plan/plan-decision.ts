// What the user can do with a proposed plan: edit it, approve it or reject it.
// Nothing here starts an agent. Approval only creates 'todo' task rows.
//
// Every call passes the revision the user was looking at, so a stale screen cannot act on a
// plan that has changed. Expected refusals are returned, not thrown.
import { randomUUID } from "node:crypto";
import { clean } from "../runner/redact.ts";
import { CHOSEN_BY_USER } from "../storage/agent-change.ts";
import { inTransaction, type Database } from "../storage/db.ts";
import { saveEvent } from "../storage/events.ts";
import { closeProposedPlan, getPlan, replaceProposedTasks, type Plan } from "../storage/plans.ts";
import { hasControlChars, insertTask, validateNewTask, type NewTask } from "../storage/tasks.ts";
import { buildRoleIds } from "../templates/roles.ts";
import { validatePlan, type PlanProblem, type PlanTask } from "./validate-plan.ts";

export const MAX_REJECT_REASON = 500;

export type Refusal =
  | { ok: false; kind: "not_found" }
  | { ok: false; kind: "wrong_state"; status: Plan["status"] }
  | { ok: false; kind: "stale" }
  // `problem`: where it is, when it belongs to a field of a task.
  | { ok: false; kind: "invalid"; reason: string; problem?: PlanProblem };

export type Decision<Extra = object> = ({ ok: true; plan: Plan } & Extra) | Refusal;

const invalid = (reason: string, problem?: PlanProblem): Refusal => ({
  ok: false,
  kind: "invalid",
  reason,
  ...(problem === undefined ? {} : { problem }),
});

// Why this plan cannot be changed at this revision, or the plan if it can.
function openPlan(db: Database, id: string, revision: number): { ok: true; plan: Plan } | Refusal {
  const plan = getPlan(db, id);
  if (plan === null) return { ok: false, kind: "not_found" };
  if (plan.status !== "proposed") return { ok: false, kind: "wrong_state", status: plan.status };
  if (plan.revision !== revision) return { ok: false, kind: "stale" };
  return { ok: true, plan };
}

// The guarded UPDATE changed nothing: someone else got there first. Say which way.
function lost(db: Database, id: string, revision: number): Refusal {
  const now = openPlan(db, id, revision);
  return now.ok ? { ok: false, kind: "stale" } : now;
}

function toNewTask(task: PlanTask, dependencies: string[]): NewTask {
  return {
    goal: task.goal,
    allowedFiles: task.allowed_files,
    acceptanceTest: task.acceptance_test,
    dependencies,
    role: task.role,
    assignedAgent: task.assigned_agent,
    assignmentReason: task.assignment_reason,
    size: task.size,
    sizeReason: task.size_reason,
  };
}

// What the task table refuses although the plan rules let it through.
function textProblem(task: PlanTask): PlanProblem | undefined {
  const tasks = [task.id];
  for (const field of ["goal", "acceptance_test", "assignment_reason"] as const) {
    // eslint-disable-next-line security/detect-object-injection -- one of the three names above
    const text = task[field];
    if (text.trim() === "") return { kind: "empty", tasks, field };
    if (hasControlChars(text, true)) return { kind: "hidden_characters", tasks, field };
  }
  return undefined;
}

// The plan rules, plus the stricter task table rules (control characters, blank text). Both are
// checked when editing too, so an edit can never produce a plan that approval would then refuse.
// `agents` are the ids of the agents that are available now.
function checkTasks(
  tasks: unknown,
  { template, team }: Pick<Plan, "template" | "team">,
  agents: string[],
): { ok: true; tasks: PlanTask[] } | Refusal {
  const check = validatePlan({ tasks }, { roles: buildRoleIds(template, team), agents });
  if (!check.ok) return invalid(check.reason, check.problem);
  for (const task of check.tasks) {
    try {
      validateNewTask(toNewTask(task, task.dependencies));
    } catch (err) {
      const why = err instanceof Error ? err.message : "not a valid task";
      return invalid(`task ${task.id}: ${why}`, textProblem(task));
    }
    if (hasControlChars(task.assignment_reason, true)) {
      const reason = `task ${task.id}: assignment reason must not contain control characters`;
      return invalid(reason, textProblem(task));
    }
  }
  return { ok: true, tasks: check.tasks };
}

// Replaces the whole task list, which covers both editing and removing tasks. Dependencies on a
// removed task are not rewritten: the validator refuses, and the user decides what they meant.
export function editPlan(
  db: Database,
  id: string,
  revision: number,
  tasks: unknown,
  agents: string[],
): Decision {
  const open = openPlan(db, id, revision);
  if (!open.ok) return open;
  if (Array.isArray(tasks) && tasks.length === 0) {
    return invalid("a plan needs at least one task; reject the plan instead");
  }
  const check = checkTasks(tasks, open.plan, agents);
  if (!check.ok) return check;

  const tasksNow = check.tasks.map((task) => asEdited(task, open.plan.tasks));

  return inTransaction(db, (): Decision => {
    if (!replaceProposedTasks(db, id, revision, tasksNow)) return lost(db, id, revision);
    saveEvent(db, {
      type: "plan_edited",
      payload: { planId: id, revision: revision + 1, taskCount: check.tasks.length },
    });
    return { ok: true, plan: getPlan(db, id)! };
  });
}

// The size stays with the step through an edit, and an agent the user changed is marked as theirs: the app
// never changes that one by itself (run/hand-over.ts).
function asEdited(task: PlanTask, before: unknown[] | null): PlanTask {
  const was = (before as PlanTask[] | null)?.find(({ id }) => id === task.id);
  if (was === undefined) return task;
  const { size, size_reason } = was;
  const kept = size === undefined ? {} : { size, ...(size_reason === undefined ? {} : { size_reason }) };
  const isTheirs = task.assigned_agent !== was.assigned_agent;
  return { ...task, ...kept, ...(isTheirs ? { assignment_reason: CHOSEN_BY_USER } : {}) };
}

// Plans proposed before roles existed have tasks without one.
function hasNoRole(task: unknown): boolean {
  return typeof task === "object" && task !== null && !("role" in task);
}

// All or nothing: the plan becomes 'approved' and every task is created, or nothing changes.
export function approvePlan(
  db: Database,
  id: string,
  revision: number,
  agents: string[],
): Decision<{ taskIds: string[] }> {
  const open = openPlan(db, id, revision);
  if (!open.ok) return open;
  if (open.plan.tasks?.some(hasNoRole)) {
    const roles = buildRoleIds(open.plan.template, open.plan.team).join(", ");
    return invalid(`every task needs a role before approval; edit the plan and choose from: ${roles}`);
  }
  // Checked again: the stored plan may predate today's rules, or name an agent that is gone since.
  const check = checkTasks(open.plan.tasks, open.plan, agents);
  if (!check.ok) return check;

  // Ids are chosen before inserting, because a task may depend on one later in the list.
  const ids = new Map(check.tasks.map((task) => [task.id, randomUUID()]));
  const taskIds = [...ids.values()];

  return inTransaction(db, (): Decision<{ taskIds: string[] }> => {
    // Claim the plan first. The revision still matching means these are still the checked tasks.
    if (!closeProposedPlan(db, id, revision, "approved")) return lost(db, id, revision);
    for (const task of check.tasks) {
      const dependencies = task.dependencies.map((dep) => ids.get(dep)!);
      insertTask(db, toNewTask(task, dependencies), null, { id: ids.get(task.id), planId: id });
    }
    saveEvent(db, {
      type: "plan_approved",
      payload: { planId: id, revision, taskCount: taskIds.length, taskIds },
    });
    return { ok: true, plan: getPlan(db, id)!, taskIds };
  });
}

export function rejectPlan(db: Database, id: string, revision: number, reason?: string): Decision {
  const open = openPlan(db, id, revision);
  if (!open.ok) return open;
  const text = reason?.trim() ?? "";
  if (text.length > MAX_REJECT_REASON) {
    return invalid(`the reason must be at most ${MAX_REJECT_REASON} characters`);
  }
  if (hasControlChars(text, false)) return invalid("the reason must not contain control characters");

  return inTransaction(db, (): Decision => {
    if (!closeProposedPlan(db, id, revision, "rejected")) return lost(db, id, revision);
    saveEvent(db, {
      type: "plan_rejected",
      payload: {
        planId: id,
        revision,
        taskCount: open.plan.tasks?.length ?? 0,
        reason: text === "" ? null : clean(text, MAX_REJECT_REASON),
      },
    });
    return { ok: true, plan: getPlan(db, id)! };
  });
}
