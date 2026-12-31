// The append-only event log. There is deliberately no update or delete function,
// and the database refuses those operations anyway (see 001_init.sql).
import type { Database } from "./db.ts";

// SPEC section 6. task_unblocked is added here: SPEC has no event for leaving `blocked`.
export const EVENT_TYPES = [
  "task_created",
  "task_claimed",
  "task_started",
  "builder_process", // which program works on the task, to find it again after a crash (builder-process.ts)
  "builder_starting", // one is about to be started: until it is noted, nobody can tell which it is
  "builder_limits", // the running builder has proved that it has only the tools it may have
  // What the app needs to carry on after it was closed (resume.ts).
  "check_run", // the checks of a task began, or ended because the app was closed
  "retry_waiting", // the user pressed Try again or Fix it, and it waits for a free place
  "plan_started", // the user pressed Start on a plan
  "work_resumed", // something was picked up again after a restart
  "check_added", // the app added a check script for a plan of a project without one (basic-check.ts)
  "repair_planned", // the app is about to repair a blocked step by itself (repair.ts)
  "repair_advice", // what the Lead said to do differently in the next try (repairs.ts)
  "github_sent", // the user sent something to GitHub, or got newer work from there (github.ts)
  "file_changed",
  "tool_called",
  "agent_message",
  "task_blocked",
  "task_unblocked",
  "task_cancelled",
  "secrets_allowed", // the user says that what the secret scan found is not secret (secrets.ts)
  "task_submitted",
  "task_approved", // the user's decision on finished work; sending it back is "rejected"
  "lead_decision", // the Lead accepts a finished task, sends it back or asks the user (team/lead-decision.ts)
  "approval_mode_set", // who accepts finished tasks: the Lead or the user (approval-mode.ts)
  "agents_at_once_set", // how many agents may work at the same time (agents-at-once.ts)
  "crew_chosen", // which AI leads, reviews or chats (agents/crew.ts)
  "project_chosen", // which project new chats and plans are about (projects.ts)
  "chat_changed", // the user renames, pins or archives a chat (chat-marks.ts)
  "team_message", // what the agents of a plan say to each other through the app (messages.ts)
  "review_result",
  "review_compared", // a pass counts from here on: nothing was changed during the checks (tasks.ts)
  "security_finding",
  "gate_result",
  "merged",
  "rejected",
  "usage_recorded",
  "agent_changed", // a step of a running plan gets another agent: by the user, or by the app (agent-change.ts)
  "auto_pick_set", // whether the app picks the AI for each step (auto-pick.ts)
  "agent_switched", // the user switches an agent on or off (agent-switches.ts)
  // The user's Claude allowance (allowance.ts).
  "allowance_seen",
  "allowance_limits_set",
  "allowance_ignored",
  "plan_limit_seen", // the same of another AI, only to be shown (tool-usage.ts)
  "user_prompt",
  "plan_proposed",
  "plan_failed",
  // The user's decisions on a plan.
  "plan_edited",
  "plan_approved",
  "plan_rejected",
  // A finished plan on its way to the project's main branch (plan-final.ts).
  "plan_main_noted",
  "plan_check_started",
  "plan_check_failed",
  "plan_check_paused", // the allowance ran low before the reviewer; the check runs again later
  "plan_merge_started",
  "plan_merge_failed",
  "plan_merged",
  "plan_dropped",
  // A plan that is taken out of the main branch again (plan-undo.ts).
  "plan_undo_check_started",
  "plan_undo_checked",
  "plan_undo_started",
  "plan_undo_failed",
  "plan_undone",
  "error",
] as const;

export type EventType = (typeof EVENT_TYPES)[number];

export type NewEvent = {
  type: EventType;
  agentId?: string | null;
  taskId?: string | null;
  payload?: Record<string, unknown>;
};

export type StoredEvent = {
  id: number;
  timestamp: string;
  agentId: string | null;
  taskId: string | null;
  type: EventType;
  payload: Record<string, unknown>;
};

// One event may be at most this big once serialized. A bigger payload is stored as a short note
// with the start of the original, so one runaway event cannot bloat the log or the dashboard.
export const MAX_PAYLOAD_BYTES = 64 * 1024;
const PREVIEW_BYTES = 4 * 1024;

function capPayload(payload: Record<string, unknown>): { payload: Record<string, unknown>; json: string } {
  const json = JSON.stringify(payload);
  const bytes = Buffer.byteLength(json, "utf8");
  if (bytes <= MAX_PAYLOAD_BYTES) return { payload, json };
  // Cut by bytes; a character split at the cut becomes U+FFFD, which is harmless in a preview.
  const preview = Buffer.from(json, "utf8").subarray(0, PREVIEW_BYTES).toString("utf8");
  const small = { truncated: true, bytes, preview };
  return { payload: small, json: JSON.stringify(small) };
}

export function saveEvent(db: Database, event: NewEvent): StoredEvent {
  // Event types may come from agent output, which is untrusted: only known types go in.
  if (!(EVENT_TYPES as readonly string[]).includes(event.type)) {
    throw new Error(`unknown event type: ${String(event.type)}`);
  }
  const timestamp = new Date().toISOString();
  const { payload, json } = capPayload(event.payload ?? {});
  const result = db
    .prepare("INSERT INTO events (timestamp, agent_id, task_id, type, payload) VALUES (?, ?, ?, ?, ?)")
    .run(timestamp, event.agentId ?? null, event.taskId ?? null, event.type, json);
  return {
    id: Number(result.lastInsertRowid),
    timestamp,
    agentId: event.agentId ?? null,
    taskId: event.taskId ?? null,
    type: event.type,
    payload,
  };
}

// For what the app reads while it starts: a damaged payload reads as one with nothing in it, so that it
// cannot keep the app from starting.
export function payloadOrEmpty(text: unknown): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(String(text));
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export type EventFilter = {
  taskId?: string;
  type?: EventType;
  afterId?: number; // only events newer than this id: lets a live page fetch just what is new
  limit?: number;
};

// The newest event of one type for a task, or null.
export function latestTaskEvent(db: Database, taskId: string, type: EventType): StoredEvent | null {
  const row = db.prepare("SELECT MAX(id) AS id FROM events WHERE task_id = ? AND type = ?").get(taskId, type);
  if (typeof row?.id !== "number") return null;
  return listEvents(db, { taskId, afterId: row.id - 1, limit: 1 })[0] ?? null;
}

// If this agent did anything for the task after that event.
export function hasWrittenSince(
  db: Database,
  taskId: string,
  agentId: string | null,
  eventId: number,
): boolean {
  const sql = "SELECT 1 FROM events WHERE task_id = ? AND id > ? AND agent_id = ? LIMIT 1";
  return db.prepare(sql).get(taskId, eventId, agentId) !== undefined;
}

// Returns events oldest first.
export function listEvents(db: Database, filter: EventFilter = {}): StoredEvent[] {
  const limit = Math.min(Math.max(Math.trunc(filter.limit ?? 1000), 1), 10_000);
  // Only the conditions that were asked for: one that says "or anything" keeps SQLite from using an index,
  // and it would read the whole log.
  const conditions = ["id > :afterId"];
  const values: Record<string, string | number> = { afterId: filter.afterId ?? 0, limit };
  if (filter.taskId !== undefined) {
    conditions.push("task_id = :taskId");
    values.taskId = filter.taskId;
  }
  if (filter.type !== undefined) {
    conditions.push("type = :type");
    values.type = filter.type;
  }
  const rows = db
    .prepare(
      `SELECT id, timestamp, agent_id, task_id, type, payload FROM events
       WHERE ${conditions.join(" AND ")} ORDER BY id LIMIT :limit`,
    )
    .all(values);
  return rows.map((row) => ({
    id: Number(row.id),
    timestamp: String(row.timestamp),
    agentId: row.agent_id === null ? null : String(row.agent_id),
    taskId: row.task_id === null ? null : String(row.task_id),
    type: String(row.type) as EventType,
    payload: JSON.parse(String(row.payload)) as Record<string, unknown>,
  }));
}

// The newest `count` events (optionally for one task), oldest first like listEvents.
// Used for a page's first load, so it does not have to page through the whole history.
export function listLatestEvents(db: Database, count: number, taskId?: string): StoredEvent[] {
  // Find the id of the count-th newest event, then let listEvents read from there on.
  const skip = Math.max(Math.trunc(count), 1) - 1;
  const newest = "ORDER BY id DESC LIMIT 1 OFFSET ?";
  const row =
    taskId === undefined
      ? db.prepare(`SELECT id FROM events ${newest}`).get(skip)
      : db.prepare(`SELECT id FROM events WHERE task_id = ? ${newest}`).get(taskId, skip);
  // Fewer than `count` events exist: return all of them.
  const afterId = row === undefined ? 0 : Number(row.id) - 1;
  return listEvents(db, { taskId, afterId, limit: count });
}
