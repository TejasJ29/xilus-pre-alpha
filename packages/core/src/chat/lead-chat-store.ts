// Reads the project chats back out of the event log. Like Just chat they have no table: a chat is the events
// whose task id is "lead-chat:<id>". What the agent's runs log themselves is under another id.
import { rejectPlan } from "../plan/plan-decision.ts";
import type { Database } from "../storage/db.ts";
import type { EventType } from "../storage/events.ts";
import { getPlan } from "../storage/plans.ts";

export const leadChatTaskId = (chatId: string) => `lead-chat:${chatId}`;
export const leadRunTaskId = (chatId: string) => `chat-run:${chatId}`;

export type LeadChatEvent = { timestamp: string; type: EventType; payload: Record<string, unknown> };

const payloadOf = (value: unknown) => JSON.parse(String(value)) as Record<string, unknown>;

export function listLeadChatEvents(db: Database, chatId: string): LeadChatEvent[] {
  return db
    .prepare(
      // The list marks are not part of the conversation (chat-marks.ts).
      "SELECT timestamp, type, payload FROM events WHERE task_id = ? AND type != 'chat_changed' ORDER BY id",
    )
    .all(leadChatTaskId(chatId))
    .map((row) => ({
      timestamp: String(row.timestamp),
      type: String(row.type) as EventType,
      payload: payloadOf(row.payload),
    }));
}

// The newest first. "leadChatStart" and not "chatStart", which is how Just chat finds its own.
export function listLeadChatIds(db: Database, limit: number): string[] {
  return db
    .prepare(
      `SELECT payload FROM events
       WHERE type = 'user_prompt' AND json_extract(payload, '$.leadChatStart') = 1
       ORDER BY id DESC
       LIMIT ?`,
    )
    .all(limit)
    .map((row) => String(payloadOf(row.payload).chatId));
}

// Every plan of the chat, oldest first, also one that failed and was asked for again.
export function planIdsOf(db: Database, chatId: string): string[] {
  return listLeadChatEvents(db, chatId)
    .filter(({ payload }) => payload.planRequest === true)
    .flatMap(({ payload }) => (typeof payload.planId === "string" ? [payload.planId] : []));
}

// Call it when a plan is ready. Older plans of its chat that still wait for Start are about an older wish
// now. Not before: a new plan can fail, and the user would be left with none.
export function replaceOlderPlans(db: Database, planId: string): void {
  // The range is what LIKE 'lead-chat:%' means, but it can use the index.
  const row = db
    .prepare(
      `SELECT json_extract(payload, '$.chatId') AS chat FROM events
       WHERE task_id >= 'lead-chat:' AND task_id < 'lead-chat;' AND type = 'agent_message'
       AND json_extract(payload, '$.planRequest') = 1 AND json_extract(payload, '$.planId') = ? LIMIT 1`,
    )
    .get(planId);
  if (typeof row?.chat !== "string") return; // it was not asked for in a chat
  const all = planIdsOf(db, row.chat);
  for (const older of all.slice(0, all.indexOf(planId))) {
    const plan = getPlan(db, older);
    if (plan?.status !== "proposed") continue;
    rejectPlan(db, older, plan.revision, "replaced by a newer one in the chat");
  }
}

// What the user wrote in the chat that asked for this plan, newest last. Empty for a plan from elsewhere.
export function userSaidFor(db: Database, planId: string): string[] {
  const row = db
    .prepare(
      `SELECT json_extract(payload, '$.chatId') AS chat FROM events
       WHERE task_id >= 'lead-chat:' AND task_id < 'lead-chat;' AND type = 'agent_message'
       AND json_extract(payload, '$.planRequest') = 1 AND json_extract(payload, '$.planId') = ? LIMIT 1`,
    )
    .get(planId);
  if (typeof row?.chat !== "string") return [];
  return listLeadChatEvents(db, row.chat)
    .filter(({ type }) => type === "user_prompt")
    .map(({ payload }) => String(payload.text))
    .slice(-6);
}
