import { expect, it } from "vitest";
import { headline, replyLine, talksOf } from "./messages.ts";
import type { Card, Message, Run } from "./runs.ts";

const card = (id: string, kind: Card["kind"], dependencies: string[], more: Partial<Card> = {}) =>
  ({ id, kind, dependencies, role: id, state: "Done", ...more }) as Card;
const say = (id: number, kind: Message["kind"], from: string, to: string): Message => ({
  ...{ id, kind, from, to },
  text: `text ${id}`,
  timestamp: "2026-12-24T10:00:00.000Z",
});
const run = (messages: Message[], state: Card["state"] = "Done") =>
  ({
    plan: { messages },
    tasks: [
      card("lead", "lead", []),
      card("a", "task", ["lead"], { state }),
      card("b", "task", ["a"]),
      card("c", "task", ["a"]),
      card("final", "final", ["b", "c"]),
    ],
  }) as unknown as Run;

it("draws a question and its answer as one line", () => {
  const talks = talksOf(run([say(1, "question", "a", "lead"), say(2, "answer", "lead", "a")], "Working"));
  expect(talks).toHaveLength(1);
  expect(talks[0]?.messages.map(({ id }) => id)).toEqual([1, 2]);
  expect(talks[0]?.isWaiting).toBe(false);
});

it("shows that a question is open only while somebody answers it", () => {
  const asks = (reply: Message["reply"]) => ({ ...say(1, "question", "a", "b"), reply });
  // A note of the other one meanwhile is no answer.
  const open = talksOf(run([asks("coming"), say(2, "note", "b", "a")], "Working"));
  expect(open[0]?.isWaiting).toBe(true);
  expect(replyLine(asks("coming"))).toMatch(/Waiting/);
  // Like the question after the last one it had: the agent works, but nobody was asked.
  expect(talksOf(run([asks("none")], "Working"))[0]?.isWaiting).toBe(false);
  expect(replyLine(asks("none"))).toMatch(/No answer/);
  expect([replyLine(asks("given")), replyLine(say(1, "note", "a", "b"))]).toEqual([null, null]);
});

it("shows a note that was written again in a later round once, the newest", () => {
  const note = (id: number, from: string, text: string) => ({ ...say(id, "note", from, "team"), text });
  const messages = [note(1, "a", "same"), note(2, "a", "other"), note(3, "a", "same"), note(4, "b", "same")];
  const talks = talksOf(run([...messages, { ...note(5, "a", "same"), to: "b" }]));
  const ids = talks.map(({ key, messages }) => [key, ...messages.map(({ id }) => id)]);
  // The last one was only for b.
  expect(ids).toEqual([
    ["a~b", 2, 5],
    ["a~c", 2, 3],
    ["b~lead", 4],
  ]);
});

it("draws a note for the team to those who come after, or to the Lead", () => {
  const ends = (messages: Message[]) => talksOf(run(messages)).map(({ a, b }) => `${a.id}-${b.id}`);
  expect(ends([say(1, "note", "a", "team")])).toEqual(["a-b", "a-c"]);
  expect(ends([say(1, "note", "b", "team")])).toEqual(["b-lead"]);
  expect(ends([say(1, "note", "gone", "team"), say(2, "note", "a", "gone")])).toEqual([]);
});

it("says who writes to whom", () => {
  expect(headline(run([]), say(1, "question", "b", "lead"))).toBe("Step 2 (b) asks the Lead");
  expect(headline(run([]), say(1, "note", "a", "team"))).toBe("Step 1 (a) tells the team");
});
