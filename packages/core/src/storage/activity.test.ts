import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { lastSteps } from "./activity.ts";
import { openDatabase, type Database } from "./db.ts";
import { saveEvent } from "./events.ts";
import { changeTaskStatus, createTask, recordTaskStarted, setTaskWorkspace } from "./tasks.ts";

let db: Database;
beforeEach(() => void (db = openDatabase(":memory:")));
afterEach(() => db.close());

const newTask = (assignedAgent = "opus") =>
  createTask(db, { goal: "Make the menu", allowedFiles: ["a"], acceptanceTest: "t", assignedAgent }).id;

function working(assignedAgent?: string): string {
  const id = newTask(assignedAgent);
  changeTaskStatus(db, id, "claimed");
  setTaskWorkspace(db, id, { branch: `task/${id}`, worktreePath: `/work/${id}` });
  recordTaskStarted(db, id, {});
  return id;
}

const calls = (taskId: string, tool: string, agentId = "opus") =>
  saveEvent(db, { type: "tool_called", agentId, taskId, payload: { tool } });

it("gives the newest thing that each running step's own agent did", () => {
  const [menu, shop] = [working(), working("codex")];
  newTask(); // nobody works on this one yet
  calls(menu, "Read");
  calls(shop, "write_file", "codex");
  calls(menu, "Write");
  // Under the same step, but not by the agent that builds it.
  calls(menu, "Grep", "reviewer");
  saveEvent(db, { type: "agent_message", agentId: "lead", taskId: menu, payload: { text: "Go on" } });
  saveEvent(db, { type: "team_message", taskId: shop, payload: { kind: "note" } });
  expect(lastSteps(db)).toMatchObject([
    { taskId: menu, folder: `/work/${menu}`, type: "tool_called", payload: { tool: "Write" } },
    { taskId: shop, folder: `/work/${shop}`, type: "tool_called", payload: { tool: "write_file" } },
  ]);
  expect(Date.parse(lastSteps(db)[0]!.at)).not.toBeNaN();
});

it("shows a new try as begun, not what the one before it did", () => {
  const id = working();
  calls(id, "Read");
  changeTaskStatus(db, id, "review");
  expect(lastSteps(db)).toEqual([]); // its agent handed the work in
  changeTaskStatus(db, id, "working");
  recordTaskStarted(db, id, {});
  expect(lastSteps(db)).toMatchObject([{ taskId: id, type: "task_started" }]);
});

it("reads a damaged line as one without facts", () => {
  const id = working();
  db.prepare("INSERT INTO events (timestamp, agent_id, task_id, type, payload) VALUES (?, ?, ?, ?, ?)").run(
    ...["x", "opus", id, "tool_called", '{"tool":'],
  );
  expect(lastSteps(db)).toMatchObject([{ taskId: id, type: "tool_called", payload: {} }]);
});

it("finds everything by index, never by reading the whole log", () => {
  const id = working();
  const spy = vi.spyOn(db, "prepare");
  lastSteps(db);
  const all = spy.mock.calls.map(([sql]) => sql);
  spy.mockRestore();
  const plans = all.map((sql) => {
    const wanted = sql.includes("FROM events") ? [id, "opus"] : [];
    const steps = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...wanted);
    return steps.map(({ detail }) => String(detail)).join("; ");
  });
  expect(plans).toHaveLength(2);
  expect(plans.find((plan) => plan.includes("events"))).toContain("USING INDEX events_by_task (task_id=?)");
  expect(plans.find((plan) => plan.includes("tasks "))).toContain("USING INDEX tasks_by_status (status=?)");
});
