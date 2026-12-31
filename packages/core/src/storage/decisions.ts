// Reads the events in which somebody decided something, and what else is needed to say it in words. The words
// are made in decisions/. Everything here must cope with old and damaged rows: it is only shown.
import type { Database } from "./db.ts";
import { payloadOrEmpty, type EventType, type StoredEvent } from "./events.ts";

// Not all of these events are a decision, but every decision is one of them. The list is also in
// 009_decision_index.sql. For another type a new migration has to make the index anew.
export const DECISION_EVENTS: EventType[] = [
  "plan_proposed",
  "plan_edited",
  "plan_approved",
  "plan_rejected",
  "task_created",
  "lead_decision",
  "task_approved",
  "rejected",
  "gate_result",
  "review_result",
  "agent_changed",
  "task_blocked",
  "task_cancelled",
  "secrets_allowed",
  "retry_waiting",
  "work_resumed",
  "repair_planned",
  "repair_advice",
  "check_added",
  "plan_check_failed",
  "plan_merged",
  "plan_dropped",
  "plan_undo_checked",
  "plan_undone",
  "approval_mode_set",
  "auto_pick_set",
  "crew_chosen",
  "agent_switched",
  "allowance_limits_set",
  "allowance_ignored",
];

const quoted = (types: EventType[]) => types.map((type) => `'${type}'`).join(", ");
const COLUMNS = "id, timestamp, agent_id, task_id, type, payload";
const textOrNull = (value: unknown) => (typeof value === "string" ? value : null);

const toEvent = (row: Record<string, unknown>): StoredEvent => ({
  id: Number(row.id),
  timestamp: String(row.timestamp),
  agentId: textOrNull(row.agent_id),
  taskId: textOrNull(row.task_id),
  type: String(row.type) as EventType,
  payload: payloadOrEmpty(row.payload),
});

export type DecisionFilter = {
  before?: number; // only events older than this id
  after?: number; // only events newer than this id
  planId?: string; // the plan itself, its steps and its end
  taskId?: string;
  limit: number;
};

// Newest first.
export function listDecisionEvents(db: Database, filter: DecisionFilter): StoredEvent[] {
  const { before = Number.MAX_SAFE_INTEGER, after = 0, planId = null, taskId = null, limit } = filter;
  const conditions = [`type IN (${quoted(DECISION_EVENTS)})`, "id > :after AND id < :before"];
  if (taskId !== null) conditions.push("task_id = :taskId");
  if (planId !== null) {
    // The plus keeps SQLite on the small index: by task it would read all that ever happened in the plan.
    conditions.push(`(+task_id = 'plan:' || :planId
      OR +task_id IN (SELECT id FROM tasks WHERE plan_id = :planId)
      OR (+task_id IS NULL
          AND CASE WHEN json_valid(payload) THEN json_extract(payload, '$.planId') END = :planId))`);
  }
  const values = {
    after,
    before,
    limit,
    ...(taskId === null ? {} : { taskId }),
    ...(planId === null ? {} : { planId }),
  };
  // Named, because SQLite would guess the index by type, and then sort all decisions for every page.
  const from = taskId === null ? "events INDEXED BY events_decisions" : "events";
  return db
    .prepare(`SELECT ${COLUMNS} FROM ${from} WHERE ${conditions.join(" AND ")} ORDER BY id DESC LIMIT :limit`)
    .all(values)
    .map(toEvent);
}

type Place = Pick<StoredEvent, "id" | "taskId">;

// The newest event of one of these types that was saved for the same task before this one, or null.
export function eventBefore(db: Database, { id, taskId }: Place, types: EventType[]): StoredEvent | null {
  const row = db
    .prepare(
      `SELECT ${COLUMNS} FROM events WHERE task_id = ? AND id < ? AND type IN (${quoted(types)})
       ORDER BY id DESC LIMIT 1`,
    )
    .get(taskId, id);
  return row === undefined ? null : toEvent(row);
}

// The next events for the same task after this one, whatever they are.
export function eventsAfter(db: Database, { id, taskId }: Place, count: number): StoredEvent[] {
  return db
    .prepare(`SELECT ${COLUMNS} FROM events WHERE task_id = ? AND id > ? ORDER BY id LIMIT ?`)
    .all(taskId, id, count)
    .map(toEvent);
}

// Only what names a step or a plan. getTask and getPlan also read lists that can be damaged.
export type StepNamed = { goal: string; planId: string | null };
export type PlanNamed = { goal: string; revision: number; steps: Record<string, unknown>[] };

export function stepNamed(db: Database, taskId: string): StepNamed | null {
  const row = db.prepare("SELECT goal, plan_id FROM tasks WHERE id = ?").get(taskId);
  return row === undefined ? null : { goal: String(row.goal), planId: textOrNull(row.plan_id) };
}

export function planNamed(db: Database, planId: string): PlanNamed | null {
  const row = db.prepare("SELECT goal, revision, tasks FROM plans WHERE id = ?").get(planId);
  if (row === undefined) return null;
  const steps = payloadOrEmpty(row.tasks);
  const isStep = (step: unknown): step is Record<string, unknown> =>
    typeof step === "object" && step !== null;
  return {
    goal: String(row.goal),
    revision: Number(row.revision),
    steps: Array.isArray(steps) ? steps.filter(isStep) : [],
  };
}

// The chats that asked for a plan, as pairs of plan and chat, out of the events after `since`.
export function chatsOfPlans(db: Database, since: number): { newest: number; pairs: [string, string][] } {
  // The range is what LIKE 'lead-chat:%' means, but it can use the index.
  const rows = db
    .prepare(
      `SELECT id, payload FROM events
       WHERE task_id >= 'lead-chat:' AND task_id < 'lead-chat;' AND id > ? AND +type = 'agent_message'`,
    )
    .all(since);
  const pairs = rows.flatMap((row): [string, string][] => {
    const { planRequest, planId, chatId } = payloadOrEmpty(row.payload);
    const isPair = planRequest === true && typeof planId === "string" && typeof chatId === "string";
    return isPair ? [[planId, chatId]] : [];
  });
  return { newest: rows.reduce((newest, row) => Math.max(newest, Number(row.id)), since), pairs };
}
