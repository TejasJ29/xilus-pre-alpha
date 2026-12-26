// Reads the chats back out of the event log. There is no chat table: a chat is the events whose
// task id is "chat:<id>", so it can never be mistaken for a plan or a task, which have tables of
// their own. Writing goes through saveEvent like everything else.
import type { Database } from "./db.ts";
import type { EventType } from "./events.ts";

export const chatTaskId = (chatId: string) => `chat:${chatId}`;

export type ChatEvent = { timestamp: string; type: EventType; payload: Record<string, unknown> };
export type ChatStart = { chatId: string; timestamp: string; text: string };

const payloadOf = (value: unknown) => JSON.parse(String(value)) as Record<string, unknown>;

// Only what makes up the conversation, oldest first: the user's texts, the answers and the failed
// turns. The run's other events (usage, process errors) are for the log, not for the chat.
export function listChatEvents(db: Database, chatId: string): ChatEvent[] {
  return db
    .prepare(
      `SELECT timestamp, type, payload FROM events
       WHERE task_id = ?
         AND (type IN ('user_prompt', 'agent_message')
              OR (type = 'error' AND json_extract(payload, '$.kind') = 'chat'))
       ORDER BY id`,
    )
    .all(chatTaskId(chatId))
    .map((row) => ({
      timestamp: String(row.timestamp),
      type: String(row.type) as EventType,
      payload: payloadOf(row.payload),
    }));
}

// The newest chats first, each by its first message.
export function listChatStarts(db: Database, limit: number): ChatStart[] {
  return db
    .prepare(
      `SELECT timestamp, payload FROM events
       WHERE type = 'user_prompt' AND json_extract(payload, '$.chatStart') = 1
       ORDER BY id DESC
       LIMIT ?`,
    )
    .all(Math.max(Math.trunc(limit), 1))
    .map((row) => {
      const payload = payloadOf(row.payload);
      return { chatId: String(payload.chatId), timestamp: String(row.timestamp), text: String(payload.text) };
    });
}
