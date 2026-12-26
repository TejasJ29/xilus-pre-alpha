import { expect, test } from "vitest";
import { chatTaskId, listChatEvents, listChatStarts } from "./chats.ts";
import { openDatabase } from "./db.ts";
import { saveEvent } from "./events.ts";

function prompt(db: ReturnType<typeof openDatabase>, chatId: string, text: string, chatStart = false) {
  saveEvent(db, { type: "user_prompt", taskId: chatTaskId(chatId), payload: { chatId, chatStart, text } });
}

test("a chat reads back its own conversation only, in order", () => {
  const db = openDatabase(":memory:");
  const taskId = chatTaskId("a");
  prompt(db, "a", "one", true);
  saveEvent(db, { type: "usage_recorded", taskId, payload: {} });
  saveEvent(db, { type: "error", taskId, payload: { kind: "process" } });
  saveEvent(db, { type: "agent_message", taskId, payload: { chatId: "a", text: "two" } });
  prompt(db, "b", "other chat", true);
  prompt(db, "a", "three");
  saveEvent(db, { type: "error", taskId, payload: { kind: "chat", reason: "no" } });

  expect(listChatEvents(db, "a").map((e) => e.type)).toEqual([
    "user_prompt",
    "agent_message",
    "user_prompt",
    "error",
  ]);
  expect(listChatEvents(db, "nothing")).toEqual([]);
});

test("the list has one entry per chat, newest first and limited", () => {
  const db = openDatabase(":memory:");
  prompt(db, "a", "first of a", true);
  prompt(db, "b", "first of b", true);
  prompt(db, "a", "later");
  // A planner prompt is not a chat.
  saveEvent(db, { type: "user_prompt", payload: { planId: "p", goal: "g" } });

  expect(listChatStarts(db, 50).map((c) => [c.chatId, c.text])).toEqual([
    ["b", "first of b"],
    ["a", "first of a"],
  ]);
  expect(listChatStarts(db, 1)).toHaveLength(1);
});
