// A chat answer that was being written when the app closed or died is asked again, once, and the question
// is never there twice.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { listEvents, saveEvent } from "../storage/events.ts";
import { HELD_ANSWER, recordResumed } from "../storage/resume.ts";
import { createLeadChatFixture, proposal, question } from "./lead-chat-test-helpers.ts";
import { chatTaskId } from "../storage/chats.ts";
import { MAX_RUNNING_CHATS, type ChatResult } from "./chat-runner.ts";
import { settled } from "./test-helpers.ts";

let f: ReturnType<typeof createLeadChatFixture>;
beforeEach(() => (f = createLeadChatFixture()));
afterEach(async () => {
  await f.justChat.stopRunning();
  f.db.close();
  f.cleanUp();
});

function idOf(result: ChatResult): string {
  if (!result.ok) throw new Error(`refused: ${JSON.stringify(result)}`);
  return result.chatId;
}
const asked = () => listEvents(f.db, { type: "user_prompt" }).length;

describe("Just chat", () => {
  it("asks a question again that the app was closed on", async () => {
    f.fake({ args: ["--hang"] });
    const id = idOf(f.justChat.start("what is this?"));
    await f.justChat.stopRunning();

    f.fake();
    const chat = f.justChatAgain();
    expect(chat.resume()).toBe(1);
    expect((await settled(chat, id)).turns).toMatchObject([{ text: "what is this?", answer: "hello there" }]);
    expect(asked()).toBe(1);
    expect(chat.resume()).toBe(0); // answered now
    await chat.stopRunning();
  });

  it("asks it again after the app died, and gives up after several times", async () => {
    // As the log is after a kill: the question, and no answer.
    const payload = { chatId: "c1", chatStart: true, resumable: true, text: "hi", files: [] };
    const { id } = saveEvent(f.db, { type: "user_prompt", taskId: chatTaskId("c1"), payload });
    for (let i = 0; i < 3; i++) recordResumed(f.db, `answer:${id}`);
    const chat = f.justChatAgain();
    expect(chat.resume()).toBe(0);
    expect(chat.get("c1")!.turns).toMatchObject([{ text: "hi", state: "failed", reason: HELD_ANSWER }]);
    await chat.stopRunning();
  });

  it("leaves one the user stopped, and questions from before the app could do this", async () => {
    f.fake({ args: ["--hang"] });
    const id = idOf(f.justChat.start("stop me"));
    f.justChat.stop(id);
    await settled(f.justChat, id);
    saveEvent(f.db, {
      type: "user_prompt",
      taskId: chatTaskId("old"),
      payload: { chatId: "old", chatStart: true, text: "long ago" },
    });
    await f.justChat.stopRunning();
    expect(f.justChatAgain().resume()).toBe(0);
  });
});

describe("the chat with the Lead", () => {
  it("asks again what was being answered", async () => {
    f.says(question, ["--hang"]);
    const first = f.makeRunner();
    const id = idOf(first.start("a page please", "web-dev"));
    await first.stopRunning();

    f.says(question);
    const next = f.makeRunner();
    expect(next.resume()).toBe(1);
    const chat = await settled(next as never, id);
    expect(chat.turns).toHaveLength(1);
    expect(next.get(id)!.turns).toMatchObject([{ text: "a page please", answer: question }]);
    await next.stopRunning();
  });

  it("asks for the plan of an answer that never got to it", async () => {
    f.says(proposal());
    // The app "closes" right after the answer is saved: asking for a plan does not happen.
    const startPlan = () => ({ ok: false as const, error: "no" });
    const first = f.makeRunner({ startPlan });
    const id = idOf(first.start("a page", "web-dev"));
    await settled(first as never, id);
    await first.stopRunning();
    // Remove the record of the refused request, as if it had never been made.
    f.db.exec("DROP TRIGGER IF EXISTS events_no_delete");
    f.db.prepare("DELETE FROM events WHERE json_extract(payload, '$.planRequest') = 1").run();

    const next = f.makeRunner();
    next.resume();
    expect(next.get(id)!.turns[0]!.answer!.proposal!.planId).toEqual(expect.any(String));
    await next.stopRunning();
  });

  it("lists one that still waits for its turn as answering, and does not archive it", async () => {
    f.says(question, ["--hang"]);
    const ids: string[] = [];
    // More than can be answered at once.
    for (let i = 0; i <= MAX_RUNNING_CHATS; i++) {
      const runner = f.makeRunner();
      ids.push(idOf(runner.start(`page ${i}`, "web-dev")));
      await runner.stopRunning();
    }
    const next = f.makeRunner();
    expect(next.resume()).toBe(ids.length);
    expect(next.list().map(({ state }) => state)).toEqual(ids.map(() => "answering"));
    expect(next.change(ids.at(-1)!, { archived: true })).toMatchObject({ ok: false, kind: "busy" });
    await next.stopRunning();
  });
});
