import { describe, expect, test } from "vitest";
import { acceptedBy, checksChanged, checksOfStep, finalSteps } from "./final-steps.ts";
import type { FinalView, LiveTask } from "./runs.ts";

const live = (change: Partial<LiveTask> = {}): LiveTask => ({
  ...{ id: "a", goal: "first", role: "backend", status: "done", dependencies: [], waitingFor: [] },
  ...{ blockedReason: null, paused: null, review: null, failedReviews: 0, submittedCommit: "c" },
  checkFiles: [],
  ...change,
});
const plan = (liveTasks: LiveTask[], checkFiles: string[] | null = []) => ({
  liveTasks,
  final: {
    contents: checkFiles && { commits: [], moreCommits: 0, files: [], moreFiles: 0, checkFiles },
  } as unknown as FinalView,
});

describe("the steps in the final window", () => {
  test("say who accepted each one, and which can be looked at", () => {
    const steps = finalSteps(
      plan([
        live({ approvedBy: "lead" }),
        live({ id: "b", goal: "second", approvedBy: "user", checkFiles: ["package.json"] }),
        live({ id: "c", status: "cancelled" }),
      ]),
    );
    expect(steps).toEqual([
      { id: "a", number: 1, goal: "first", said: "Accepted by the Lead", canSee: true, changesChecks: false },
      { id: "b", number: 2, goal: "second", said: "Accepted by you", canSee: true, changesChecks: true },
      { id: "c", number: 3, goal: "first", said: "Cancelled", canSee: false, changesChecks: false },
    ]);
    expect(finalSteps({})).toEqual([]);
  });

  test("nobody is named who is not known", () => {
    expect(acceptedBy(live({ approvedBy: null }))).toBe("Accepted");
    expect(acceptedBy(live({ status: "working" }))).toBe("Not finished");
  });
});

describe("the warning that the checks themselves were changed", () => {
  test("names the steps and the files, whoever accepted them", () => {
    const said = checksChanged(
      plan([
        live({ approvedBy: "lead", checkFiles: ["package.json"] }),
        live({ id: "b" }),
        live({ id: "c", approvedBy: "user", checkFiles: ["vitest.config.ts", "package.json"] }),
      ]),
    );
    expect(said?.text).toMatch(/^Steps 1 and 3 changed files that decide how your project is checked/);
    expect(said?.files).toEqual(["package.json", "vitest.config.ts"]);
  });

  test("a plan from before the steps noted it: what goes into the project says it", () => {
    const said = checksChanged(plan([live()], ["CLAUDE.md"]));
    expect(said?.text).toMatch(/^This plan changes files that decide/);
    expect(said?.files).toEqual(["CLAUDE.md"]);
  });

  test("in the window of one step it is about that step", () => {
    expect(checksOfStep(live({ checkFiles: ["package.json"] }))?.text).toMatch(/^This step changed files/);
    expect(checksOfStep(live())).toBeNull();
  });

  test("also when the list of what goes in could not be made", () => {
    expect(checksChanged(plan([live({ checkFiles: ["package.json"] })], null))?.files).toEqual([
      "package.json",
    ]);
  });

  test("nothing without such files, or from a step that is not part of the plan", () => {
    expect(checksChanged(plan([live()]))).toBeNull();
    expect(checksChanged(plan([live({ status: "cancelled", checkFiles: ["package.json"] })]))).toBeNull();
    expect(checksChanged({})).toBeNull();
  });
});
