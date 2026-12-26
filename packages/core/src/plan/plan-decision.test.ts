import { beforeEach, describe, expect, test } from "vitest";
import { CLAUDE_IDS } from "../agents/test-helpers.ts";
import { openDatabase, type Database } from "../storage/db.ts";
import { listEvents } from "../storage/events.ts";
import { createPlan, getPlan, markPlanProposed } from "../storage/plans.ts";
import { getTask } from "../storage/tasks.ts";
import * as decision from "./plan-decision.ts";
import type { PlanTask } from "./validate-plan.ts";

const { rejectPlan } = decision;
// Most tests here are not about agents, so all of Claude's are available in them.
const editPlan = (on: Database, id: string, revision: number, tasks: unknown, agents = CLAUDE_IDS) =>
  decision.editPlan(on, id, revision, tasks, agents);
const approvePlan = (on: Database, id: string, revision: number, agents = CLAUDE_IDS) =>
  decision.approvePlan(on, id, revision, agents);

let db: Database;
beforeEach(() => {
  db = openDatabase(":memory:");
});

const task = (n: number, extra: Partial<PlanTask> = {}): PlanTask => ({
  id: `t${n}`,
  goal: `Goal ${n}`,
  allowed_files: [`src/file${n}.ts`],
  acceptance_test: `test ${n}`,
  dependencies: [],
  role: "builder",
  assigned_agent: "claude-sonnet",
  assignment_reason: `reason ${n}`,
  ...extra,
});
// t1 depends on t2, which is later in the list.
const TASKS = [task(1, { dependencies: ["t2"] }), task(2)];

function proposed(tasks: unknown[] = TASKS, template?: string): string {
  const plan = createPlan(db, { goal: "g", projectDir: "/p", model: "opus", template });
  markPlanProposed(db, plan.id, tasks);
  return plan.id;
}

const taskCount = () => Number(db.prepare("SELECT COUNT(*) AS n FROM tasks").get()?.n);

// A refused or failed decision must leave the plan exactly as it was, with no trace.
function expectUntouched(id: string, before: ReturnType<typeof getPlan>): void {
  expect(getPlan(db, id)).toEqual(before);
  expect(taskCount()).toBe(0);
  expect(listEvents(db)).toEqual([]);
}

describe("editPlan", () => {
  test("replaces the tasks, raises the revision and logs it", () => {
    const id = proposed();
    const result = editPlan(db, id, 1, [task(2, { goal: "Changed" })]);
    expect(result).toMatchObject({ ok: true, plan: { revision: 2, status: "proposed" } });
    expect(getPlan(db, id)?.tasks).toEqual([task(2, { goal: "Changed" })]);
    expect(listEvents(db).map((e) => [e.type, e.payload])).toEqual([
      ["plan_edited", { planId: id, revision: 2, taskCount: 1 }],
    ]);
    expect(taskCount()).toBe(0);
  });

  test("refuses an empty list, a removed dependency and bad tasks", () => {
    const id = proposed();
    const before = getPlan(db, id);
    const cases: [unknown, RegExp][] = [
      [[], /reject the plan instead/],
      [[TASKS[0]], /depends on unknown task/],
      [undefined, /invalid/],
      [[task(1, { allowed_files: ["../x"] })], /\.\./],
      [[task(1, { goal: "   " })], /task t1: task needs a goal/],
      [[task(1, { goal: "a\u001bb" })], /control characters/],
      [[task(1, { assignment_reason: "a\u202eb" })], /assignment reason/],
    ];
    for (const [tasks, reason] of cases) {
      const result = editPlan(db, id, 1, tasks);
      expect(result).toMatchObject({ ok: false, kind: "invalid" });
      expect(!result.ok && result.kind === "invalid" && result.reason).toMatch(reason);
    }
    expectUntouched(id, before);
  });

  test("says at which field a blank or hidden text is", () => {
    const id = proposed();
    const cases: [Partial<PlanTask>, object][] = [
      [{ goal: " \n " }, { kind: "empty", tasks: ["t1"], field: "goal" }],
      [
        { acceptance_test: "a\u202eb" },
        { kind: "hidden_characters", tasks: ["t1"], field: "acceptance_test" },
      ],
    ];
    for (const [change, problem] of cases) {
      expect(editPlan(db, id, 1, [task(1, change)])).toMatchObject({ kind: "invalid", problem });
    }
    // About no step in particular.
    expect(editPlan(db, id, 1, [])).not.toHaveProperty("problem");
  });

  test("refuses an unknown plan, a stale revision and a plan that is not proposed", () => {
    const id = proposed();
    expect(editPlan(db, "nope", 1, TASKS)).toEqual({ ok: false, kind: "not_found" });
    expect(editPlan(db, id, 2, TASKS)).toEqual({ ok: false, kind: "stale" });
    const planning = createPlan(db, { goal: "g", projectDir: "/p", model: "opus" });
    expect(editPlan(db, planning.id, 1, TASKS)).toEqual({
      ok: false,
      kind: "wrong_state",
      status: "planning",
    });
    expect(approvePlan(db, planning.id, 1)).toMatchObject({ kind: "wrong_state" });
    expect(rejectPlan(db, planning.id, 1)).toMatchObject({ kind: "wrong_state" });
  });
});

describe("approvePlan", () => {
  test("creates todo tasks with real ids in dependencies, including on a later task", () => {
    const id = proposed();
    const result = approvePlan(db, id, 1);
    if (!result.ok) throw new Error(result.kind);
    expect(result.plan.status).toBe("approved");
    const [first, second] = result.taskIds.map((taskId) => getTask(db, taskId)!);
    expect(first).toMatchObject({
      goal: "Goal 1",
      allowedFiles: ["src/file1.ts"],
      acceptanceTest: "test 1",
      assignedAgent: "claude-sonnet",
      assignmentReason: "reason 1",
      status: "todo",
      planId: id,
      dependencies: [second!.id],
    });
    expect(second).toMatchObject({ goal: "Goal 2", dependencies: [], planId: id });
    expect(listEvents(db).map((e) => e.type)).toEqual(["task_created", "task_created", "plan_approved"]);
    expect(listEvents(db).at(-1)?.payload).toEqual({
      planId: id,
      revision: 1,
      taskCount: 2,
      taskIds: result.taskIds,
    });
  });

  test("approving twice creates the tasks once, and nothing can change afterwards", () => {
    const id = proposed();
    expect(approvePlan(db, id, 1).ok).toBe(true);
    const refused = { ok: false, kind: "wrong_state", status: "approved" };
    expect(approvePlan(db, id, 1)).toEqual(refused);
    expect(editPlan(db, id, 1, [task(3)])).toEqual(refused);
    expect(rejectPlan(db, id, 1)).toEqual(refused);
    expect(taskCount()).toBe(2);
    expect(getPlan(db, id)?.tasks).toEqual(TASKS);
  });

  test("a stale revision after an edit is refused", () => {
    const id = proposed();
    editPlan(db, id, 1, [task(3)]);
    expect(approvePlan(db, id, 1)).toEqual({ ok: false, kind: "stale" });
    expect(rejectPlan(db, id, 1)).toEqual({ ok: false, kind: "stale" });
    expect(taskCount()).toBe(0);
    expect(approvePlan(db, id, 2).ok).toBe(true);
    expect(taskCount()).toBe(1);
  });

  test("a stored plan that no longer validates cannot be approved", () => {
    for (const tasks of [[task(1), task(2, { allowed_files: ["src/file1.ts"] })], [{ id: "t1" }], []]) {
      const id = proposed(tasks);
      const before = getPlan(db, id);
      expect(approvePlan(db, id, 1)).toMatchObject({ ok: false, kind: "invalid" });
      expectUntouched(id, before);
    }
  });

  test.each([
    ["on the second task", "BEFORE INSERT ON tasks WHEN (SELECT COUNT(*) FROM tasks) = 1"],
    ["on the final event", "BEFORE INSERT ON events WHEN NEW.type = 'plan_approved'"],
  ])("a failure %s rolls everything back", (_name, when) => {
    const id = proposed();
    const before = getPlan(db, id);
    db.exec(`CREATE TRIGGER boom ${when} BEGIN SELECT RAISE(ABORT, 'boom'); END`);
    expect(() => approvePlan(db, id, 1)).toThrow(/boom/);
    expectUntouched(id, before);
    db.exec("DROP TRIGGER boom");
    expect(approvePlan(db, id, 1).ok).toBe(true);
  });
});

describe("task roles", () => {
  const without = (planTask: PlanTask) =>
    Object.fromEntries(Object.entries(planTask).filter(([field]) => field !== "role"));

  test("approval stores each task's role", () => {
    const id = proposed([task(1, { role: "frontend" }), task(2, { role: "backend" })], "web-dev");
    const result = approvePlan(db, id, 1);
    if (!result.ok) throw new Error(result.kind);
    expect(result.taskIds.map((taskId) => getTask(db, taskId)?.role)).toEqual(["frontend", "backend"]);
  });

  test("edit and approve use the roles of the plan's own template", () => {
    const reason = expect.stringMatching(/tasks\.0\.role: must be one of this template's roles: app/);
    for (const role of ["lead", "reviewer", "builder", "frontend"]) {
      db = openDatabase(":memory:");
      const id = proposed([task(1, { role })], "mobile");
      const before = getPlan(db, id);
      expect(approvePlan(db, id, 1)).toEqual({ ok: false, kind: "invalid", reason });
      expect(editPlan(db, id, 1, [task(1, { role })])).toEqual({ ok: false, kind: "invalid", reason });
      expectUntouched(id, before);
      expect(editPlan(db, id, 1, [task(1, { role: "app" })]).ok).toBe(true);
    }
  });

  test.each([
    ["web-dev", "frontend, backend", "backend"],
    [undefined, "builder", "builder"], // from before templates existed
  ])("an old plan without roles (template %s) is refused, then fixed by editing", (template, roles, role) => {
    const id = proposed(TASKS.map(without), template);
    const before = getPlan(db, id);
    expect(approvePlan(db, id, 1)).toEqual({
      ok: false,
      kind: "invalid",
      reason: `every task needs a role before approval; edit the plan and choose from: ${roles}`,
    });
    expectUntouched(id, before);

    const fixed = TASKS.map((old) => ({ ...without(old), role }));
    expect(editPlan(db, id, 1, fixed)).toMatchObject({ ok: true, plan: { revision: 2 } });
    expect(approvePlan(db, id, 2).ok).toBe(true);
  });
});

describe("available agents", () => {
  test("a plan with an agent that is gone cannot be approved until the user picks another", () => {
    const id = proposed([task(1, { assigned_agent: "claude-opus" })]);
    const before = getPlan(db, id);
    const refusal = {
      ok: false,
      kind: "invalid",
      reason:
        "plan is invalid: tasks.0.assigned_agent: must be an agent that is available now: claude-haiku, scribe",
      problem: { kind: "not_available", tasks: ["t1"], field: "assigned_agent" },
    };
    const now = ["claude-haiku", "scribe"];
    expect(approvePlan(db, id, 1, now)).toEqual(refusal);
    expect(editPlan(db, id, 1, [task(1, { assigned_agent: "claude-opus" })], now)).toEqual(refusal);
    expectUntouched(id, before);

    expect(editPlan(db, id, 1, [task(1, { assigned_agent: "scribe" })], now).ok).toBe(true);
    const result = approvePlan(db, id, 2, now);
    if (!result.ok) throw new Error(result.kind);
    expect(getTask(db, result.taskIds[0]!)?.assignedAgent).toBe("scribe");
  });
});

describe("rejectPlan", () => {
  test("closes the plan for good and logs the cleaned reason", () => {
    const id = proposed();
    const result = rejectPlan(db, id, 1, "  too big, password=hunter2  ");
    expect(result).toMatchObject({ ok: true, plan: { status: "rejected" } });
    expect(listEvents(db).map((e) => [e.type, e.payload])).toEqual([
      ["plan_rejected", { planId: id, revision: 1, taskCount: 2, reason: "too big, password=[REDACTED]" }],
    ]);
    expect(approvePlan(db, id, 1)).toMatchObject({ kind: "wrong_state", status: "rejected" });
    expect(taskCount()).toBe(0);
  });

  test("works without a reason", () => {
    expect(rejectPlan(db, proposed(), 1).ok).toBe(true);
    expect(listEvents(db)[0]?.payload.reason).toBeNull();
  });

  test("refuses a long reason, control characters and an unknown plan", () => {
    const id = proposed();
    const before = getPlan(db, id);
    for (const reason of ["x".repeat(501), "a\u0000b", "a\nb"]) {
      expect(rejectPlan(db, id, 1, reason)).toMatchObject({ ok: false, kind: "invalid" });
    }
    expectUntouched(id, before);
    expect(rejectPlan(db, "nope", 1)).toEqual({ ok: false, kind: "not_found" });
    expect(rejectPlan(db, id, 1, "x".repeat(500)).ok).toBe(true);
  });
});

describe("the plan changes at the last moment", () => {
  // Runs `first` just before our transaction begins: after the plan was read, before the UPDATE.
  // This is what a second copy of the app could do.
  function racing(first: () => void): Database {
    let done = false;
    const exec = (sql: string) => {
      if (sql === "BEGIN" && !done) {
        done = true;
        first();
      }
      db.exec(sql);
    };
    return { exec, prepare: (sql: string) => db.prepare(sql) } as unknown as Database;
  }

  const decisions = {
    edit: (on: Database, id: string) => editPlan(on, id, 1, [task(3)]),
    approve: (on: Database, id: string) => approvePlan(on, id, 1),
    reject: (on: Database, id: string) => rejectPlan(on, id, 1),
  };

  test.each(Object.entries(decisions))("%s loses to an edit and changes nothing", (_name, decide) => {
    const id = proposed();
    const raced = racing(() => editPlan(db, id, 1, [task(2)]));
    expect(decide(raced, id)).toEqual({ ok: false, kind: "stale" });
    expect(getPlan(db, id)).toMatchObject({ status: "proposed", revision: 2, tasks: [task(2)] });
    expect(taskCount()).toBe(0);
    expect(listEvents(db).map((e) => e.type)).toEqual(["plan_edited"]);
  });

  test("a second approval creates no second set of tasks", () => {
    const id = proposed();
    const raced = racing(() => approvePlan(db, id, 1));
    expect(approvePlan(raced, id, 1)).toEqual({ ok: false, kind: "wrong_state", status: "approved" });
    expect(taskCount()).toBe(2);
    expect(listEvents(db).filter((e) => e.type === "plan_approved")).toHaveLength(1);
  });

  test("a screen loaded while the plan was being made cannot approve the tasks that came later", () => {
    const seen = createPlan(db, { goal: "g", projectDir: "/p", model: "opus" });
    markPlanProposed(db, seen.id, TASKS);
    expect(approvePlan(db, seen.id, seen.revision)).toEqual({ ok: false, kind: "stale" });
    expect(taskCount()).toBe(0);
  });
});
