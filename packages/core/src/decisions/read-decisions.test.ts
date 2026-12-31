import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inTransaction, openDatabase, type Database } from "../storage/db.ts";
import { saveEvent, type EventType } from "../storage/events.ts";
import { createPlan } from "../storage/plans.ts";
import { insertTask } from "../storage/tasks.ts";
import { createDecisionReader, type DecisionQuery } from "./read-decisions.ts";

let db: Database;
let read: ReturnType<typeof createDecisionReader>;
beforeEach(() => {
  db = openDatabase(":memory:");
  read = createDecisionReader(db);
});
afterEach(() => db.close());

const save = (type: EventType, taskId: string | null, payload: Record<string, unknown> = {}) =>
  saveEvent(db, { type, taskId, payload }).id;
const said = (query: Partial<DecisionQuery> = {}) =>
  read({ limit: 100, ...query }).decisions.map(({ what }) => what);

function planWith(goal: string, ...steps: string[]): { planId: string; tasks: string[] } {
  const { id: planId } = createPlan(db, { goal, projectDir: "/p", model: "opus" });
  const step = { allowedFiles: ["a.ts"], acceptanceTest: "it works" };
  const tasks = steps.map((name) => insertTask(db, { goal: name, ...step }, null, { planId }).id);
  return { planId, tasks };
}
const accept = (taskId: string) => save("lead_decision", taskId, { decision: "approve", text: "Fine." });

describe("page by page", () => {
  it("gives every decision once, the newest first", () => {
    const { tasks } = planWith("Shop", "Menu");
    const ids = Array.from({ length: 7 }, () => {
      save("gate_result", tasks[0]!, { passed: true }); // no decision, so no part of a page
      return accept(tasks[0]!);
    });
    const pages: number[][] = [];
    let before: number | undefined;
    do {
      const { decisions, next } = read({ limit: 3, before });
      pages.push(decisions.map(({ id }) => id));
      before = next ?? undefined;
    } while (before !== undefined);
    const newest = ids.toReversed();
    expect(pages).toEqual([newest.slice(0, 3), newest.slice(3, 6), newest.slice(6)]);
  });

  it("says that there is nothing older when the page is just full", () => {
    const { tasks } = planWith("Shop", "Menu");
    const [first, second] = [accept(tasks[0]!), accept(tasks[0]!)];
    expect(read({ limit: 2 })).toMatchObject({ decisions: [{ id: second }, { id: first }], next: null });
    expect(read({ limit: 2, before: first })).toMatchObject({ decisions: [], next: null });
  });

  it("can give only what came later, so that nothing is missed and nothing comes twice", () => {
    const { tasks } = planWith("Shop", "Menu");
    const old = accept(tasks[0]!);
    const passed = save("gate_result", tasks[0]!, { passed: true }); // no decision, but it was looked at
    const { newest, decisions } = read({ limit: 5 });
    expect({ newest, ids: decisions.map(({ id }) => id) }).toEqual({ newest: passed, ids: [old] });
    expect(read({ limit: 5, after: passed })).toEqual({ decisions: [], next: null, newest: null });
    const news = [accept(tasks[0]!), accept(tasks[0]!), accept(tasks[0]!)];
    const first = read({ limit: 2, after: passed });
    expect(first).toMatchObject({ decisions: [{ id: news[2] }, { id: news[1] }], newest: news[2] });
    const rest = read({ limit: 2, after: passed, before: first.next! });
    expect(rest).toMatchObject({ decisions: [{ id: news[0] }], next: null });
  });

  it("never looks at the whole log at once, and still gets to the end", () => {
    const { tasks } = planWith("Shop", "Menu");
    const oldest = accept(tasks[0]!);
    inTransaction(db, () => {
      for (let i = 0; i < 2500; i++) save("gate_result", tasks[0]!, { passed: true });
    });
    const first = read({ limit: 5 });
    expect(first.decisions).toEqual([]);
    expect(first.next).not.toBeNull();
    expect(read({ limit: 5, before: first.next! })).toMatchObject({
      decisions: [{ id: oldest }],
      next: null,
    });
  });
});

describe("only a part of it", () => {
  it("of one of those who decide", () => {
    const { tasks } = planWith("Shop", "Menu");
    const [task] = tasks as [string];
    accept(task);
    save("task_approved", task, { commit: "c", by: "user" });
    save("review_result", task, { verdict: "fail", findings: "No." });
    save("gate_result", task, { passed: false, filesOk: true, exitCode: 1, outputTail: "no" });
    save("repair_planned", task, { cause: "reviewer", how: "recheck" });
    expect(said()).toHaveLength(5);
    expect(said({ who: "lead" })).toEqual(["The Lead accepted “Menu”"]);
    expect(said({ who: "you" })).toEqual(["You approved “Menu”"]);
    // Whatever is decided without a person and without the Lead.
    expect(said({ who: "app" })).toEqual([
      "The app decided to check “Menu” again",
      "The checks refused “Menu”",
      "The reviewer refused “Menu”",
    ]);
  });

  it("of one plan: its start, its steps and its end; or of one step", () => {
    const { planId, tasks } = planWith("Shop", "Menu", "Footer");
    const other = planWith("Blog", "Posts");
    save("approval_mode_set", null, { mode: "manual" });
    for (const id of [planId, other.planId]) save("plan_approved", null, { planId: id });
    for (const task of [...tasks, ...other.tasks]) accept(task);
    for (const id of [planId, other.planId]) save("plan_dropped", `plan:${id}`, { planId: id });
    expect(said({ planId })).toEqual([
      "You dropped the plan “Shop”",
      "The Lead accepted “Footer”",
      "The Lead accepted “Menu”",
      "You approved the plan “Shop”",
    ]);
    expect(said({ taskId: tasks[1] })).toEqual(["The Lead accepted “Footer”"]);
    expect(said({ planId, who: "you" })).toHaveLength(2);
    expect(said({ planId: "none" })).toEqual([]);
    expect(said({ taskId: "none" })).toEqual([]);
  });
});

it("knows the chat that asked for the plan, also of a plan that came later", () => {
  const ask = (chatId: string, planId: string) =>
    save("agent_message", `lead-chat:${chatId}`, { chatId, planRequest: true, planId });
  const shop = planWith("Shop", "Menu");
  ask("chat-1", shop.planId);
  save("plan_approved", null, { planId: shop.planId });
  const blog = planWith("Blog", "Posts"); // not asked for in a chat
  accept(blog.tasks[0]!);
  const chats = () => read({ limit: 9 }).decisions.map(({ chatId }) => chatId);
  expect(chats()).toEqual([null, "chat-1"]);
  const news = planWith("News", "Page");
  ask("chat-2", news.planId);
  accept(news.tasks[0]!);
  expect(chats()).toEqual(["chat-2", null, "chat-1"]);
});

describe("speed", () => {
  // The SQL that a page really runs, once with each filter.
  function queries(): string[] {
    const { planId, tasks } = planWith("Shop", "Menu");
    save("task_blocked", tasks[0]!, { reason: "x" });
    save("retry_waiting", tasks[0]!, { fix: true });
    const spy = vi.spyOn(db, "prepare");
    for (const filter of [{}, { planId }, { taskId: tasks[0] }, { after: 1, before: 5 }])
      read({ limit: 9, ...filter });
    const sql = spy.mock.calls.map(([text]) => text);
    spy.mockRestore();
    return [...new Set(sql)].filter((text) => text.includes("FROM events"));
  }

  it("every query of the log uses an index, without sorting", () => {
    const all = queries();
    expect(all).toHaveLength(6);
    for (const sql of all) {
      const plan = db
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all()
        .map((row) => String(row.detail))
        .filter((detail) => /\bevents\b/.test(detail) || detail.includes("B-TREE"));
      // Not "SCAN events", and not from the first event on (PRIMARY KEY).
      expect(plan, sql).toEqual([
        expect.stringMatching(
          /^SEARCH events USING INDEX (events_decisions \(id>\? AND id<\?|events_by_task \(task_id)/,
        ),
      ]);
    }
  });

  it("200,000 other events do not slow it down", () => {
    const { tasks } = planWith("Shop", "Menu");
    for (let i = 0; i < 50; i++) accept(tasks[0]!); // the oldest ones: the worst place
    const types: EventType[] = ["tool_called", "agent_message", "usage_recorded"];
    const insert = db.prepare("INSERT INTO events (timestamp, task_id, type) VALUES ('x', ?, ?)");
    inTransaction(db, () => {
      for (let i = 0; i < 200_000; i++) insert.run(i % 2 === 0 ? tasks[0]! : null, types[i % 3]!);
    });
    const started = performance.now();
    for (let i = 0; i < 20; i++) expect(read({ limit: 50 }).decisions).toHaveLength(50);
    // With the index one page takes about a millisecond; reading the whole log 20 times takes seconds.
    expect(performance.now() - started).toBeLessThan(500);
  });
});
