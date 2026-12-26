import { describe, expect, test } from "vitest";
import {
  approvalText,
  carryOver,
  CHOSEN_BY_USER,
  draftOfPlan,
  editStep,
  fieldProblem,
  isAllRemoved,
  isDraftChanged,
  isStepChanged,
  planNews,
  putBackStep,
  removeQuestion,
  removeSteps,
  setWait,
  stepNames,
  tasksOfDraft,
  waitsNow,
} from "./plan-edit.ts";
import type { Plan, PlanTask } from "./runs.ts";

const task = (n: number, dependencies: string[] = [], change: Partial<PlanTask> = {}): PlanTask => ({
  ...{ id: `t${n}`, goal: `step ${n}`, allowed_files: [`f${n}.ts`], acceptance_test: "works" },
  ...{ dependencies, role: "builder", assigned_agent: "claude-sonnet", assignment_reason: "fits" },
  ...change,
});
const plan = (tasks: PlanTask[], revision = 1): Plan => ({
  ...{ id: "p", goal: "g", template: null, status: "proposed", error: null, revision, createdAt: "" },
  tasks,
});
// 1 <- 2 <- 3, and 4 on its own.
const chain = () => draftOfPlan(plan([task(1), task(2, ["t1"]), task(3, ["t2"]), task(4)]));

describe("what is sent", () => {
  test("an untouched plan is sent as it is and is no change", () => {
    expect(tasksOfDraft(chain())).toEqual([task(1), task(2, ["t1"]), task(3, ["t2"]), task(4)]);
    expect(isDraftChanged(chain())).toBe(false);
    expect(isDraftChanged(editStep(chain(), "t1", { goal: "step 1 " }))).toBe(false);
  });

  test("files are one per line, blank lines do not count", () => {
    const draft = editStep(chain(), "t1", { files: " a.ts \n\n src/\n", goal: " new\nmore ", test: "ok " });
    expect(tasksOfDraft(draft)[0]).toMatchObject({
      ...{ allowed_files: ["a.ts", "src/"], goal: "new\nmore", acceptance_test: "ok" },
    });
    expect(draft.steps.map((step) => isStepChanged(draft, step))).toEqual([true, false, false, false]);
  });

  test("another agent is the user's choice, and the Lead's reason comes back with its agent", () => {
    const swapped = editStep(chain(), "t1", { agent: "claude-opus" });
    expect(tasksOfDraft(swapped)[0]).toMatchObject({
      ...{ assigned_agent: "claude-opus", assignment_reason: CHOSEN_BY_USER },
    });
    const back = editStep(swapped, "t1", { agent: "claude-sonnet" });
    expect(tasksOfDraft(back)[0]?.assignment_reason).toBe("fits");
    expect(isDraftChanged(back)).toBe(false);
  });
});

describe("removing a step", () => {
  test("nothing waits for it: no question", () => {
    expect(removeQuestion(chain(), "t3")).toBeNull();
    expect(removeQuestion(chain(), "t4")).toBeNull();
  });

  test("says who waits for it, and offers to take all of them out", () => {
    const question = removeQuestion(chain(), "t1");
    expect(question?.text).toMatch(/^Step 2 waits for step 1 /);
    expect(question?.withThem).toBe("Remove steps 2 and 3 too");
    expect(tasksOfDraft(removeSteps(chain(), question!.ids))).toEqual([task(4)]);
  });

  test("the others keep their order, and putting it back changes nothing", () => {
    const without = removeSteps(chain(), ["t2"]);
    expect(waitsNow(without, "t3")).toEqual(["t1"]); // not at the same time as step 1
    expect(tasksOfDraft(without)).toEqual([task(1), task(3, ["t1"]), task(4)]);
    expect(isDraftChanged(putBackStep(without, "t2"))).toBe(false);
  });

  test("ticks are about the steps that are left", () => {
    const without = removeSteps(chain(), ["t2"]);
    expect(waitsNow(setWait(without, "t3", "t1", false), "t3")).toEqual([]);
    expect(waitsNow(setWait(without, "t3", "t4", true), "t3")).toEqual(["t1", "t4"]);
  });

  test("steps that wait for each other do not make it hang", () => {
    const circle = setWait(chain(), "t1", "t3", true);
    expect(removeQuestion(circle, "t1")?.ids).toEqual(["t1", "t2", "t3"]);
    expect(waitsNow(removeSteps(circle, ["t1", "t2"]), "t3")).toEqual([]);
  });

  test("all of them", () => {
    expect(isAllRemoved(removeSteps(chain(), ["t1", "t2", "t3", "t4"]))).toBe(true);
    expect(isAllRemoved(removeSteps(chain(), ["t1"]))).toBe(false);
  });

  test("names of steps", () => {
    expect([[2], [2, 4], [1, 2, 3]].map(stepNames)).toEqual(["step 2", "steps 2 and 4", "steps 1, 2 and 3"]);
  });
});

describe("the plan was changed in another window meanwhile", () => {
  test("typed text stays, the rest is as in the newest plan", () => {
    const mine = editStep(editStep(chain(), "t1", { goal: "mine" }), "t3", { files: "x.ts" });
    const latest = plan(
      [
        task(1, [], { acceptance_test: "theirs" }),
        task(2, ["t1"], { goal: "theirs" }),
        task(4),
        task(5, ["t4"]),
      ],
      2,
    );
    const merged = carryOver(mine, latest);
    expect(merged.revision).toBe(2);
    expect(tasksOfDraft(merged)).toEqual([
      task(1, [], { goal: "mine", acceptance_test: "theirs" }),
      task(2, ["t1"], { goal: "theirs" }),
      ...[task(4), task(5, ["t4"])],
      task(3, ["t2"], { allowed_files: ["x.ts"] }), // gone there, but typed in here
    ]);
    expect(merged.steps.map((step) => step.number)).toEqual([1, 2, 3, 4, 5]);
  });

  test("a step the user left alone goes, and one the user removed stays removed", () => {
    const merged = carryOver(removeSteps(chain(), ["t4"]), plan([task(1), task(2, ["t1"]), task(4)], 2));
    expect(tasksOfDraft(merged).map(({ id }) => id)).toEqual(["t1", "t2"]);
  });
});

describe("what the server refuses, at its field", () => {
  const refuse = (problem: object) => fieldProblem({ error: "x", problem }, chain());

  test.each([
    [{ kind: "empty", tasks: ["t2"], field: "goal" }, "goal", /what this step should do/],
    [{ kind: "too_long", tasks: ["t2"], field: "acceptance_test", max: 500 }, "test", /At most 500/],
    [{ kind: "bad_path", tasks: ["t2"], field: "allowed_files", value: "../x" }, "files", /^“..\/x” cannot/],
    [{ kind: "secret", tasks: ["t2"], field: "goal" }, "goal", /key or a password/],
    [{ kind: "not_available", tasks: ["t2"], field: "assigned_agent" }, "agent", /Pick another one/],
  ])("%j", (problem, field, text) => {
    expect(refuse(problem)).toMatchObject({ stepIds: ["t2"], field, text: expect.stringMatching(text) });
  });

  test("names the steps by their number, at each of them", () => {
    expect(refuse({ kind: "overlap", tasks: ["t1", "t3"], field: "allowed_files", value: "a" })).toEqual({
      ...{ stepIds: ["t1", "t3"], field: "files" },
      text: "Steps 1 and 3 may both change “a”. Two steps cannot share a file: leave it to one of them.",
    });
    const circle = refuse({ kind: "circle", tasks: ["t3", "t2"], field: "dependencies" });
    expect(circle?.text).toMatch(/^Steps 2 and 3 wait for each other/);
  });

  test("anything else has no field", () => {
    const place = { tasks: ["t1"], field: "goal" };
    for (const body of [
      null,
      {},
      { problem: null },
      { problem: { kind: "empty", tasks: ["t9"], field: "goal" } },
    ]) {
      expect(fieldProblem(body, chain())).toBeNull();
    }
    expect(refuse({ ...place, kind: "new kind" })).toBeNull();
    expect(refuse({ ...place, kind: "empty", field: "role" })).toBeNull();
  });
});

test("a plan that moved on is said clearly", () => {
  const news = (status: string, revision: number, isReplaced = false) =>
    planNews({ revision: 1 }, { status, revision }, isReplaced);
  expect(news("proposed", 1)).toBeNull();
  expect(planNews({ revision: 1 }, undefined, false)).toBeNull(); // not loaded: nothing is known
  expect(news("proposed", 2)).toMatchObject({
    canShowNew: true,
    text: expect.stringMatching(/another window/),
  });
  expect(planNews({ revision: 2 }, { status: "proposed", revision: 1 }, false)).toBeNull(); // just saved here
  expect(news("approved", 1)?.text).toMatch(/approved already/);
  expect(news("rejected", 1)?.text).toMatch(/turned down/);
  expect(news("rejected", 1, true)?.text).toMatch(/newer plan in the chat/);
});

test("why a plan could not be approved", () => {
  const said = (status: number, error: string, body?: unknown) =>
    approvalText({ status, error, body }, plan([task(1), task(2)]));
  expect(said(409, "the plan has changed since you loaded it")).toMatch(/nothing was started/);
  expect(said(409, "the plan is approved, so it can no longer be changed")).toMatch(/approved already/);
  expect(said(409, "the plan is rejected, so it can no longer be changed")).toMatch(/counts no more/);
  const problem = { kind: "not_available", tasks: ["t2"], field: "assigned_agent" };
  expect(said(400, "plan is invalid", { problem })).toMatch(/^Step 2: This agent cannot be used right now/);
  expect(said(500, "something")).toBe("something");
});
