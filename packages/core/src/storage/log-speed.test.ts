// The log only grows. What the page asks for all the time must not read all of it, or the app gets slower
// with every job.
import { expect, it } from "vitest";
import { readChatMarks } from "../chat/chat-marks.ts";
import { listLeadChatIds } from "../chat/lead-chat-store.ts";
import { savedChoices } from "./agent-switches.ts";
import { savedAgentsSetting } from "./agents-at-once.ts";
import { autoPick } from "./auto-pick.ts";
import { listChatStarts } from "./chats.ts";
import { openDatabase, type Database } from "./db.ts";
import { latestTaskEvent, listEvents, listLatestEvents } from "./events.ts";
import { planMessages } from "./messages.ts";
import { listPlansWithOpenCheck, listPlansWithOpenMerge, mergedByApp } from "./plan-final.ts";
import { usageByTool } from "./tool-usage.ts";

// How SQLite would answer every question that is asked meanwhile.
function plansOf(db: Database, ask: () => unknown): string[] {
  const plans: string[] = [];
  const prepare = db.prepare.bind(db);
  db.prepare = (sql: string) => {
    for (const row of prepare(`EXPLAIN QUERY PLAN ${sql}`).all()) plans.push(String(row.detail));
    return prepare(sql);
  };
  ask();
  db.prepare = prepare;
  return plans;
}

const QUESTIONS: [string, (db: Database) => unknown][] = [
  ["the chats with the Lead", (db) => listLeadChatIds(db, 50)],
  ["the other chats", (db) => listChatStarts(db, 50)],
  ["names of chats", (db) => readChatMarks(db)],
  ["events of a kind", (db) => listEvents(db, { type: "merged", afterId: 5 })],
  ["events of a task", (db) => listEvents(db, { taskId: "t1", afterId: 5 })],
  ["agents at once", savedAgentsSetting],
  ["agents that are on", savedChoices],
  ["automatic picking", autoPick],
  ["messages of a plan", (db) => planMessages(db, "p1")],
  ["use of each AI", (db) => usageByTool(db)],
  ["merges by the app", mergedByApp],
  ["plans being merged", listPlansWithOpenMerge],
  ["plans being checked", listPlansWithOpenCheck],
];

it.each(QUESTIONS)("%s: does not read the whole log", (_name, ask) => {
  const db = openDatabase(":memory:");
  const plans = plansOf(db, () => ask(db));
  expect(plans.length).toBeGreaterThan(0);
  expect(plans.filter((plan) => /^SCAN (events|e)$/.test(plan))).toEqual([]);
  // Reads on from the newest event the page knows, so a type or a task must not come this way.
  expect(plans.filter((plan) => plan.includes("USING INTEGER PRIMARY KEY (rowid>?)"))).toEqual([]);
  db.close();
});

it("the newest events are read from the end", () => {
  const db = openDatabase(":memory:");
  expect(plansOf(db, () => listLatestEvents(db, 5)).join()).not.toContain("TEMP B-TREE");
  db.close();
});

it("a known step is looked up by the step, not through all events of a kind", () => {
  const db = openDatabase(":memory:");
  const plans = plansOf(db, () => {
    latestTaskEvent(db, "t1", "task_blocked");
    listEvents(db, { taskId: "t1", type: "secrets_allowed" });
  });
  expect(plans.length).toBeGreaterThan(1);
  for (const plan of plans) expect(plan).toContain("events_by_task");
  db.close();
});
