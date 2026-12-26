import { expect, test } from "vitest";
import { saidIn, talksWith, waitsForAnswer } from "./messages.ts";
import { aRun, aTask } from "./test-plans.ts";
import { stepsOf } from "./work.ts";

let id = 0;
const message = (kind: "note" | "question" | "answer", from: string, to: string, more = {}) => ({
  ...{ id: ++id, kind, from, to, text: `${kind} ${from}`, timestamp: "2026-01-01T10:00:00Z", ...more },
});
const tasks = [
  aTask("a", { status: "done" }),
  aTask("b", { status: "working", dependencies: ["a"], role: "backend" }),
  aTask("c", { dependencies: ["a", "b"] }),
];
const run = (...messages: ReturnType<typeof message>[]) => aRun(tasks, null, { messages });

test("a note to the team is said once, and every step it is for has the sign", () => {
  const one = run(message("note", "a", "team"));
  expect(saidIn(one)).toHaveLength(1);
  expect(saidIn(one)[0]).toMatchObject({ who: "Step 1 tells the team", role: "frontend", reply: null });
  expect(["a", "b", "c"].map((task) => talksWith(one, task))).toEqual([
    "Messages with steps 2 and 3",
    "Messages with step 1",
    "Messages with step 1",
  ]);
});

test("a question and its answer, in the order they were written", () => {
  const one = run(message("question", "b", "lead", { reply: "given" }), message("answer", "lead", "b"));
  expect(saidIn(one).map(({ who, role }) => [who, role])).toEqual([
    ["Step 2 asks the Lead", "backend"],
    ["The Lead answers step 2", "lead"],
  ]);
  expect(talksWith(one, "b")).toBe("Messages with the Lead");
  expect(talksWith(one, "a")).toBeNull();
  expect(saidIn(one, "a")).toEqual([]);
});

test("a question without an answer says so, and the step that waits says it too", () => {
  const open = run(message("question", "b", "a", { reply: "coming" }));
  expect(saidIn(open)[0]?.reply).toBe("Waiting for an answer.");
  expect(waitsForAnswer(open, "b")).toBe("step 1");
  expect(stepsOf(open)[1]).toMatchObject({
    status: "Building",
    detail: "It asked step 1 something. The answer is on its way.",
    talks: "Messages with step 1",
  });
  const none = run(message("question", "b", "a", { reply: "none" }));
  expect(saidIn(none)[0]?.reply).toMatch(/^No answer came/);
  expect(waitsForAnswer(none, "b")).toBeNull();
});
