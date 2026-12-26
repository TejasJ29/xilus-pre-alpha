import { beforeEach, describe, expect, test } from "vitest";
import { openDatabase, type Database } from "./db.ts";
import {
  closeProposedPlan,
  createPlan,
  failStalePlans,
  getPlan,
  listPlans,
  markPlanFailed,
  markPlanProposed,
  replaceProposedTasks,
} from "./plans.ts";

let db: Database;
beforeEach(() => {
  db = openDatabase(":memory:");
});

const input = (goal = "Add a login form") => ({ goal, projectDir: "/proj", model: "opus" });

describe("plans", () => {
  test("a new plan is in the planning state", () => {
    const plan = createPlan(db, input("  Add login  "));
    expect(plan).toMatchObject({
      goal: "Add login",
      projectDir: "/proj",
      model: "opus",
      status: "planning",
      tasks: null,
      error: null,
    });
    expect(getPlan(db, plan.id)).toEqual(plan);
    expect(getPlan(db, "nope")).toBeNull();
  });

  test("keeps the chosen template, and null when there is none", () => {
    const plan = createPlan(db, { ...input(), template: "web-dev" });
    expect(getPlan(db, plan.id)?.template).toBe("web-dev");
    expect(createPlan(db, input()).template).toBeNull();
  });

  test("an empty goal is refused by the database", () => {
    expect(() => createPlan(db, input("   "))).toThrow();
  });

  test("markPlanProposed stores the tasks", () => {
    const plan = createPlan(db, input());
    const done = markPlanProposed(db, plan.id, [{ id: "t1" }]);
    expect(done.status).toBe("proposed");
    expect(done.tasks).toEqual([{ id: "t1" }]);
    expect(done.error).toBeNull();
  });

  test("markPlanFailed stores the reason", () => {
    const plan = createPlan(db, input());
    const done = markPlanFailed(db, plan.id, "bad json");
    expect(done).toMatchObject({ status: "failed", tasks: null, error: "bad json" });
  });

  test("status only changes from planning", () => {
    const a = createPlan(db, input());
    markPlanProposed(db, a.id, []);
    expect(() => markPlanFailed(db, a.id, "x")).toThrow(/planning/);
    expect(() => markPlanProposed(db, a.id, [])).toThrow(/planning/);
    expect(() => markPlanFailed(db, "missing", "x")).toThrow(/planning/);
    expect(getPlan(db, a.id)?.status).toBe("proposed");
  });

  test("only a proposed plan at the right revision can be replaced or closed", () => {
    const { id, revision } = createPlan(db, input());
    expect(revision).toBe(0);
    expect(replaceProposedTasks(db, id, 1, [])).toBe(false); // still planning
    markPlanProposed(db, id, []);
    expect(replaceProposedTasks(db, id, 1, [{ id: "t1" }])).toBe(true);
    expect(getPlan(db, id)).toMatchObject({ revision: 2, tasks: [{ id: "t1" }] });
    expect(replaceProposedTasks(db, id, 1, [])).toBe(false);
    expect(closeProposedPlan(db, id, 1, "approved")).toBe(false);
    expect(closeProposedPlan(db, id, 2, "approved")).toBe(true);
    expect(closeProposedPlan(db, id, 2, "rejected")).toBe(false);
    expect(getPlan(db, id)?.status).toBe("approved");
  });

  test("failStalePlans fails every planning plan, and only those", () => {
    const stuck1 = createPlan(db, input("one"));
    const stuck2 = createPlan(db, input("two"));
    const proposed = createPlan(db, input("three"));
    markPlanProposed(db, proposed.id, [{ id: "t1" }]);
    const failed = createPlan(db, input("four"));
    markPlanFailed(db, failed.id, "bad json");

    const ids = failStalePlans(db, "the server restarted");
    expect([...ids].sort()).toEqual([stuck1.id, stuck2.id].sort());
    for (const id of ids) {
      expect(getPlan(db, id)).toMatchObject({ status: "failed", tasks: null, error: "the server restarted" });
    }
    expect(getPlan(db, proposed.id)?.status).toBe("proposed");
    expect(getPlan(db, failed.id)?.error).toBe("bad json");
    expect(failStalePlans(db, "again")).toEqual([]);
  });

  test("the database refuses an unknown status", () => {
    const plan = createPlan(db, input());
    expect(() => db.prepare("UPDATE plans SET status = 'bogus' WHERE id = ?").run(plan.id)).toThrow();
  });

  test("listPlans returns newest first and respects the limit", () => {
    const ids = [1, 2, 3].map((n) => createPlan(db, input(`goal ${n}`)).id);
    expect(listPlans(db).map((p) => p.id)).toEqual([...ids].reverse());
    expect(listPlans(db, 2)).toHaveLength(2);
  });
});
