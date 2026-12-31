// Chat answers that were being written when the app was closed or died are asked again, with the question
// that is in the log already, so that it is never there twice (SPEC section 4). For both kinds of chat.
import type { Database } from "../storage/db.ts";
import { MAX_RESUMES, recordResumed, resumesInARow } from "../storage/resume.ts";

export type Question = { chatId: string; eventId: number; isAnswered: boolean };

// The newest question of every chat that has one which an app of this kind saved (`resumable`).
// `prefix`: what comes before the chat's id in the log.
export function lastQuestions(db: Database, prefix: "chat" | "lead-chat"): Question[] {
  return db
    .prepare(
      `SELECT asked.task_id AS chat, asked.id AS id, EXISTS (
         SELECT 1 FROM events WHERE events.task_id = asked.task_id AND events.id > asked.id
         AND (events.type = 'agent_message' OR (events.type = 'error'
              AND json_extract(events.payload, '$.kind') IN ('chat', 'lead_chat')))) AS answered
       FROM events AS asked
       WHERE asked.task_id >= :from AND asked.task_id < :to AND asked.type = 'user_prompt'
       AND json_extract(asked.payload, '$.resumable') = 1
       AND NOT EXISTS (SELECT 1 FROM events WHERE events.task_id = asked.task_id AND events.id > asked.id
                       AND events.type = 'user_prompt')
       ORDER BY asked.id`,
    )
    .all({ from: `${prefix}:`, to: `${prefix};` })
    .map((row) => ({
      chatId: String(row.chat).slice(prefix.length + 1),
      eventId: Number(row.id),
      isAnswered: row.answered === 1,
    }));
}

const LOOK_AGAIN_MS = 30_000;

export type WaitingAnswers = {
  // Takes the unanswered ones on and starts what can start. How many were taken on.
  add: (questions: Question[]) => number;
  has: (chatId: string) => boolean;
  delete: (chatId: string) => boolean;
  // Call it whenever an answer has ended.
  drain: () => void;
  close: () => void;
};

export function createWaitingAnswers(
  db: Database,
  runner: {
    canStart: () => boolean; // false while enough answers run, or the allowance is low
    start: (chatId: string) => void;
    giveUp: (chatId: string) => void; // asked again too often
  },
): WaitingAnswers {
  const waiting = new Map<string, Question>();
  let timer: ReturnType<typeof setInterval> | undefined;

  function close(): void {
    waiting.clear();
    clearInterval(timer);
    timer = undefined;
  }

  function drain(): void {
    for (const [chatId, { eventId }] of waiting) {
      if (!runner.canStart()) break;
      waiting.delete(chatId);
      recordResumed(db, `answer:${eventId}`);
      try {
        runner.start(chatId);
      } catch (err) {
        console.error(
          `could not ask chat ${chatId} again: ${err instanceof Error ? err.message : "unknown"}`,
        );
      }
    }
    if (waiting.size === 0) {
      clearInterval(timer);
      timer = undefined;
    }
  }

  function add(questions: Question[]): number {
    let count = 0;
    for (const question of questions) {
      if (question.isAnswered) continue;
      if (resumesInARow(db, `answer:${question.eventId}`) >= MAX_RESUMES) runner.giveUp(question.chatId);
      else {
        waiting.set(question.chatId, question);
        count += 1;
      }
    }
    // For when the allowance is low: nothing else would say that it is over.
    if (waiting.size > 0) timer ??= setInterval(drain, LOOK_AGAIN_MS).unref();
    drain();
    return count;
  }

  return { add, has: (id) => waiting.has(id), delete: (id) => waiting.delete(id), drain, close };
}
