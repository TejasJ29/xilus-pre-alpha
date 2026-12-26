import { afterEach, beforeEach, expect, it } from "vitest";
import { openDatabase, type Database } from "../storage/db.ts";
import { saveEvent } from "../storage/events.ts";
import { saveMessage } from "../storage/messages.ts";
import { createPlan } from "../storage/plans.ts";
import { changeTaskStatus, getTask, insertTask, recordTaskStarted } from "../storage/tasks.ts";
import { saveNotes, saveUnasked, shownMessages, teamView } from "./team-view.ts";

let db: Database;
let planId: string;
beforeEach(() => {
  db = openDatabase(":memory:");
  planId = createPlan(db, { goal: "nice", projectDir: "/project", model: "opus" }).id;
});
afterEach(() => db.close());

function step(goal: string): string {
  const task = { goal, allowedFiles: [`${goal}.txt`], acceptanceTest: "none", assignedAgent: "claude-haiku" };
  return insertTask(db, task, null, { planId }).id;
}
const starts = (id: string) => {
  changeTaskStatus(db, id, "claimed");
  recordTaskStarted(db, id, {});
};
// Each answer is one round of the step; the last one is collected.
function finishes(id: string, ...answers: string[]) {
  starts(id);
  answers.forEach((answer, round) => {
    if (round > 0) changeTaskStatus(db, id, "working");
    saveNotes(db, getTask(db, id)!, answer);
    changeTaskStatus(db, id, "review", { details: { commit: `c${round}` } });
  });
  changeTaskStatus(db, id, "done");
}
const seenBy = (id: string) => teamView(db, getTask(db, id)!).notes.map(({ text }) => text);
const notes = (...texts: string[]) => texts.map((text) => `NOTE TO TEAM: ${text}`).join("\n");

it("gives every writer a fair share of the places", () => {
  const writers = ["a", "b", "c", "d", "e", "f"].map((name) => ({ name, id: step(name) }));
  const reader = step("reader");
  for (const { name, id } of writers) finishes(id, notes(`${name}1`, `${name}2`, `${name}3`));
  expect(seenBy(reader)).toEqual("a1 a2 b1 b2 c1 c2 d1 d2 e1 e2 f1 f2".split(" "));
});

it("keeps what was written for this step before what is for everybody", () => {
  const writers = Array.from({ length: 6 }, (_, i) => step(`w${i}`));
  const reader = step("reader");
  for (const id of writers) finishes(id, `${notes("x", "y")}\nNOTE TO STEP 7: for you`);
  expect(seenBy(reader).filter((text) => text === "for you")).toHaveLength(6);
});

it("counts only the last round of a step, also when it says the same again or nothing", () => {
  const [same, silent] = [step("same"), step("silent")];
  const reader = step("reader");
  finishes(same, notes("old", "still true"), notes("still true", "still true", "new"));
  finishes(silent, notes("not true any more"), "Corrected.");
  expect(seenBy(reader)).toEqual(["still true", "new"]);
});

it("keeps the notes of work that was handed in again as it was", () => {
  const writer = step("writer");
  const reader = step("reader");
  // The Lead wanted a correction, and the agent changed nothing: the notes are about this very commit.
  starts(writer);
  const rounds = [
    ["before", notes("too old")],
    ["same", notes("the endpoint is /api/items", "names are English")],
    ["same", notes("names are English", "it is right as it is")],
  ];
  for (const [commit, answer] of rounds) {
    if (getTask(db, writer)?.status === "review") changeTaskStatus(db, writer, "working");
    saveNotes(db, getTask(db, writer)!, answer!);
    changeTaskStatus(db, writer, "review", { details: { commit } });
  }
  const kept = ["the endpoint is /api/items", "names are English", "it is right as it is"];
  expect(teamView(db, getTask(db, writer)!).ownNotes).toEqual(kept);
  changeTaskStatus(db, writer, "done");
  expect(seenBy(reader)).toEqual(kept);
});

it("reminds an agent only of the notes of its last round", () => {
  const id = step("a");
  starts(id);
  const view = () => teamView(db, getTask(db, id)!).ownNotes;
  expect(view()).toEqual([]);
  for (const text of ["one", "two"]) {
    saveNotes(db, getTask(db, id)!, notes(text));
    changeTaskStatus(db, id, "review", { details: { commit: text } });
    changeTaskStatus(db, id, "working");
    expect(view()).toEqual([text]);
  }
});

it("says of every question if an answer came, or still can", () => {
  const id = step("a");
  starts(id);
  const replies = () => shownMessages(db, planId).flatMap(({ reply }) => reply ?? []);
  const asks = (text: string) => saveMessage(db, id, { kind: "question", from: id, to: "lead", text });
  asks("one");
  expect(replies()).toEqual(["coming"]);
  saveMessage(db, id, { kind: "answer", from: "lead", to: id, text: "Blue." });
  expect(replies()).toEqual(["given"]);
  // Whoever answers also writes to the log of this task.
  asks("two");
  saveEvent(db, { type: "agent_message", taskId: id, agentId: "lead" });
  expect(replies()).toEqual(["given", "coming"]);
  // No answer came, and the agent goes on.
  saveEvent(db, { type: "agent_message", taskId: id, agentId: "claude-haiku" });
  expect(replies()).toEqual(["given", "none"]);
  asks("three");
  changeTaskStatus(db, id, "blocked", { reason: "stopped" });
  expect(replies()).toEqual(["given", "none", "none"]);
  changeTaskStatus(db, id, "working");
  // One too many: nobody is asked.
  saveUnasked(db, getTask(db, id)!, { step: null, text: "four" });
  expect(replies()).toEqual(["given", "none", "none", "none"]);
});
