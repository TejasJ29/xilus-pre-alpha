import { describe, expect, test } from "vitest";
import { aFinal, aRun, aTask } from "./test-plans.ts";
import {
  CHECKS_CHANGED,
  finalStep,
  stateKey,
  stepsOf,
  stepTitle,
  STILL_RUNS,
  wires,
  workState,
} from "./work.ts";

const step = (changes: Record<string, unknown>) => stepsOf(aRun([aTask("a", changes)]))[0]!;

describe("where a step stands", () => {
  test("along its track, and whose move it is", () => {
    expect(step({ status: "claimed" })).toMatchObject({ at: 1, mood: "busy", status: "Getting ready" });
    expect(step({ status: "working" })).toMatchObject({ at: 1, mood: "busy", status: "Building" });
    expect(step({ status: "review", review: "checking" })).toMatchObject({ at: 2, mood: "busy" });
    expect(step({ status: "review", review: "reviewing" })).toMatchObject({ at: 3, mood: "busy" });
    expect(step({ status: "review", review: "waiting_for_approval" })).toMatchObject({ at: 4, mood: "you" });
    expect(step({ status: "review", review: null })).toMatchObject({ mood: "problem" });
    expect(step({ status: "done" })).toMatchObject({ at: 5, mood: "done", status: "Done" });
    expect(step({ status: "cancelled" })).toMatchObject({ mood: "quiet", isEnded: true });
  });

  test("a blocked step says why first, even when its checks passed", () => {
    const checks = { project: "passed", reviewer: "passed", from: null, findings: null };
    expect(step({ status: "blocked", blockedReason: "it changed check files", checks })).toMatchObject({
      mood: "problem",
      status: "Stuck",
      detail: "It changed check files.",
    });
  });

  test("a new try that waits for its turn asks nothing of the user, also after a reload", () => {
    const checks = { project: "failed", reviewer: "not_run", from: "checks", findings: "FAIL a" };
    const waiting = step({ status: "blocked", blockedReason: "x", checks, retryWaiting: true });
    expect(waiting).toMatchObject({ at: 2, mood: "quiet", status: "Waiting", found: null });
    expect(waiting.buttons.map(({ op }) => op)).toEqual(["give", "cancel"]);
  });

  test("a blocked step stands where it got stuck", () => {
    const blocked = (project: string, reviewer: string) =>
      step({ status: "blocked", blockedReason: "x", checks: { project, reviewer } }).at;
    expect(blocked("failed", "not_run")).toBe(2);
    expect(blocked("passed", "failed")).toBe(3);
    expect(blocked("not_run", "not_run")).toBe(1);
  });

  test("a stuck step carries what was found, also when the text is held back", () => {
    const found = (findings: string | null, status = "blocked") =>
      step({ status, checks: { project: "failed", reviewer: "not_run", from: "checks", findings } }).found;
    expect(found("FAIL a")).toEqual({ title: "What the checks found", text: "FAIL a" });
    expect(found(null)).toEqual({ title: "What the checks found", text: null });
    expect(found("FAIL a", "working")).toBeNull();
  });

  test("approved but not added to the plan: it can be approved again", () => {
    const again = step({ status: "review", review: "approved", submittedCommit: "c" });
    expect(again).toMatchObject({ at: 4, mood: "you", status: "Needs your yes once more" });
    expect(again.buttons).toEqual([{ op: "open-work", label: "Look at it", main: true }]);
  });

  test("what the user stopped is not stuck", () => {
    const stopped = step({ status: "blocked", blockedReason: "the user stopped the builder" });
    expect(stopped).toMatchObject({ mood: "you", status: "Stopped" });
    expect(stopped.buttons[0]).toEqual({ op: "fix-task", label: "Carry on", main: true });
    const ended = step({ status: "blocked", blockedReason: "the builder was stopped" });
    expect(ended).toMatchObject({
      mood: "you",
      status: "Stopped",
      detail: expect.stringMatching(/app was closed/),
    });
    const reason = "the user stopped the checks; check again, or merge plan/1 into main yourself with git";
    const final = finalStep(aRun([aTask("a", { status: "done" })], aFinal("failed", { reason })));
    expect(final).toMatchObject({ mood: "you", status: "The last check was stopped" });
    expect(final?.buttons[0]).toMatchObject({ op: "check-plan", main: true });
  });

  test("what was said about a press is old once the step or the whole work moved on", () => {
    const run = (status: string, state = "not_ready") => aRun([aTask("a", { status })], aFinal(state));
    expect(stateKey(run("blocked"), "a")).toBe(stateKey(run("blocked"), "a"));
    expect(stateKey(run("blocked"), "a")).not.toBe(stateKey(run("working"), "a"));
    expect(stateKey(run("done", "failed"), null)).not.toBe(stateKey(run("done", "checking"), null));
  });

  test("a pause is no problem", () => {
    const paused = { until: "2026-01-01T12:00:00Z", goesOn: "by_itself" };
    expect(step({ status: "blocked", paused })).toMatchObject({ mood: "quiet", status: "Paused" });
  });

  test("waiting names the steps by number, and a cancelled one is a dead end", () => {
    const [, , third] = stepsOf(
      aRun([
        aTask("a", { status: "working" }),
        aTask("b", { status: "working" }),
        aTask("c", { dependencies: ["b", "a"], waitingFor: ["b", "a"] }),
      ]),
    );
    expect(third).toMatchObject({ status: "Waits for steps 1 and 2", after: [1, 2], mood: "quiet" });
    const [, second] = stepsOf(
      aRun([aTask("a", { status: "cancelled" }), aTask("b", { dependencies: ["a"], waitingFor: ["a"] })]),
    );
    expect(second).toMatchObject({ mood: "problem", status: "Cannot start" });
    expect(second?.buttons).toEqual([{ op: "cancel", label: "Cancel this step", main: true }]);
  });

  test("fields of newer servers are shown when they are there", () => {
    expect(step({ status: "blocked", mayStillRun: true }).warning).toBe(STILL_RUNS);
    expect(step({ status: "done", approvedBy: "lead" }).status).toBe("Done, approved by the Lead");
    expect(step({ status: "done", approvedBy: "user" }).status).toBe("Done, approved by you");
    expect(step({ skills: ["Page layout"] }).skills).toEqual(["Page layout"]);
    expect(step({})).toMatchObject({ ask: null, warning: null });
  });

  test("the title is the first line, and Details has the rest", () => {
    const goal = "The list page\nMake todo.html.";
    expect(step({ goal })).toMatchObject({
      title: "The list page",
      more: { goal, files: ["a.ts"], test: "npm test", why: "fits" },
    });
    expect(step({}).more?.goal).toBeNull();
    const long = stepTitle(`${"word ".repeat(40)}end`);
    expect(long.length).toBeLessThanOrEqual(120);
    expect(long).toMatch(/word…$/);
  });

  test("a step the app added itself, to fix the last check, has details too", () => {
    const run = aRun([aTask("a", { status: "done" }), aTask("b", { allowedFiles: ["b.ts"] })], null);
    run.plan.tasks?.pop();
    const more = { goal: null, files: ["b.ts"], test: null, why: null };
    expect(stepsOf(run)[1]).toMatchObject({ title: "goal b", more });
  });

  test("a step whose agent cannot be used offers another one first", () => {
    const agentProblem = "the agent opencode cannot be used: it is switched off";
    const next = step({ agentProblem });
    expect(next).toMatchObject({ mood: "problem", status: "Its agent cannot be used" });
    expect(next.detail).toMatch(/switched off\. Give this step to another agent\.$/);
    expect(next.buttons[0]).toEqual({ op: "give", label: "Give this step to another agent", main: true });
    const stuck = step({ status: "blocked", blockedReason: "tests fail", agentProblem });
    expect(stuck.detail).toMatch(/^Tests fail\. The agent opencode/);
    expect(stuck.buttons.filter(({ main }) => main).map(({ op }) => op)).toEqual(["give"]);
  });
  test("its details say who gave it to this agent, and how another one gets it while it works", () => {
    const agentChange = { from: "opencode", to: "claude-sonnet", at: "2026-01-01T00:00:00Z", hasBegun: true };
    const { more } = step({ status: "working", agentChange });
    expect(more?.why).toBe("You gave this step to Claude Sonnet. Before that, OpenCode had it.");
    expect(more?.hint).toMatch(/Stop the step first/);
    expect(step({}).more).toMatchObject({ why: "fits", hint: null });
  });
  test("the buttons are the ones that are possible now", () => {
    const ops = (changes: Record<string, unknown>) => step(changes).buttons.map(({ op }) => op);
    expect(ops({ status: "working" })).toEqual(["stop"]);
    expect(ops({ status: "review", review: "waiting_for_approval" })).toEqual(["open-work", "give"]);
    expect(ops({ status: "blocked", submittedCommit: "c" })).toEqual([
      "fix-task",
      "retry",
      "give",
      "check",
      "cancel",
    ]);
    expect(ops({ status: "done" })).toEqual(["open-change"]);
  });
});

describe("who decides on finished work", () => {
  const ready = { status: "review", review: "waiting_for_approval" };
  const auto = (changes: Record<string, unknown>) =>
    stepsOf(aRun([aTask("a", { ...ready, ...changes })], null, {}, true))[0]!;

  test("while the Lead decides, nothing is asked of the user", () => {
    expect(step({ status: "review", review: "lead_deciding" })).toMatchObject({
      at: 4,
      mood: "busy",
      status: "The Lead is deciding",
    });
  });
  test("the Lead left it to the user: its words say why", () => {
    const left = auto({ leadAsks: "Euro or dollar?" });
    expect(left).toMatchObject({
      mood: "you",
      status: "Ready for you to look at",
      ask: { title: "Why you decide this one", text: "Euro or dollar?" },
    });
  });
  test("after a restart it waits for Start, and the user can still decide", () => {
    const waits = auto({});
    expect(waits).toMatchObject({ mood: "quiet", status: "Waits for Start", ask: null });
    expect(waits.detail).toMatch(/has not looked at it yet/);
    expect(waits.buttons.map(({ op }) => op)).toEqual(["open-work", "give"]);
    // With Manual the same work is simply the user's.
    expect(step(ready)).toMatchObject({ mood: "you", detail: null });
  });
  test("a correction that has not begun: Start has it made, with Manual the user decides", () => {
    const correction = { leadAsks: "Make it blue.", correctionWaits: true };
    expect(auto(correction)).toMatchObject({
      mood: "quiet",
      detail: expect.stringMatching(/Press Start to have it corrected/),
      ask: { title: "What the Lead wants" },
    });
    expect(step({ ...ready, ...correction })).toMatchObject({
      mood: "you",
      ask: { title: "Why you decide this one" },
    });
  });
  test("work that changed the checks is not called safe before the last yes", () => {
    const done = aTask("a", { status: "done", checkFiles: ["package.json"] });
    expect(finalStep(aRun([done], aFinal("waiting_for_ok")))?.detail).toBe(CHECKS_CHANGED);
    const plain = aTask("a", { status: "done" });
    expect(finalStep(aRun([plain], aFinal("waiting_for_ok")))?.detail).toMatch(/^Say yes/);
  });
});

describe("the whole work in one sentence", () => {
  const state = (...args: Parameters<typeof aRun>) => workState(aRun(...args));
  test("what needs the user comes before what runs", () => {
    const ready = aTask("b", { status: "review", review: "waiting_for_approval" });
    expect(state([aTask("a", { status: "working" }), ready])).toEqual({
      mood: "you",
      headline: "Your turn",
      text: "Step 2: ready for you to look at.",
      waiting: "b",
    });
    expect(state([aTask("a", { status: "blocked" }), ready]).text).toBe("2 things wait for you.");
  });
  test("paused work says what makes it go on", () => {
    const paused = (goesOn: string) =>
      state([aTask("a", { status: "blocked", paused: { until: "2026-01-01T12:00:00Z", goesOn } })]);
    expect(paused("by_itself")).toMatchObject({
      headline: "Paused",
      text: expect.stringMatching(/running low/),
    });
    expect(paused("on_continue").text).toMatch(/press Continue/);
  });
  test("otherwise it says how many steps move", () => {
    expect(state([aTask("a", { status: "working" })])).toMatchObject({
      headline: "At work",
      text: "1 step is moving. Nothing needs you.",
    });
  });
  test("Start is offered while nothing runs but something could", () => {
    expect(state([aTask("a")]).headline).toBe("Ready to start");
  });
  test("after a restart Start is what helps, also beside a step of the user", () => {
    const done = aTask("a", { status: "done" });
    const waits = aTask("b", { status: "review", review: "waiting_for_approval" });
    const restarted = workState(aRun([done, waits], null, {}, true));
    expect(restarted).toMatchObject({ mood: "you", headline: "Waiting for Start" });
    expect(state([done, aTask("b")]).headline).toBe("Waiting for Start");
    const asked = { ...waits, id: "c", leadAsks: "Euro?" };
    expect(workState(aRun([done, waits, asked], null, {}, true)).text).toBe(
      "Step 3: ready for you to look at. Press Start for the rest.",
    );
  });
  test("the end of a plan", () => {
    const done = aTask("a", { status: "done" });
    expect(state([done], aFinal("needs_check")).headline).toBe("Your turn");
    expect(state([done], aFinal("checking")).headline).toBe("At work");
    expect(state([done], aFinal("merged")).headline).toBe("Finished");
    expect(state([done], aFinal("undone")).headline).toBe("Taken out");
    expect(stepsOf(aRun([done], aFinal("undone")))[0]?.isEnded).toBe(true);
    expect(state([done], aFinal("dropped")).headline).toBe("Given up");
    expect(finalStep(aRun([done], aFinal("failed", { reason: "tests fail" })))).toMatchObject({
      mood: "problem",
      detail: "Tests fail.",
    });
  });
  test("how the check without it ended is said, but it is no task for the user", () => {
    const undo = (state: string, reason: string | null = null) =>
      finalStep(aRun([aTask("a", { status: "done" })], aFinal("merged", { undo: { state, reason } })));
    expect(undo("waiting_for_ok")).toMatchObject({
      mood: "done",
      detail: expect.stringMatching(/can be taken out/),
    });
    expect(undo("checks_failed")?.detail).toMatch(/fail without/);
    expect(undo("needs_check")?.detail).toBeNull();
    expect(undo("needs_check", "the checks were cut off")?.detail).toBe("The checks were cut off.");
  });
  test("every step cancelled is the end, not a wait", () => {
    const run = aRun([aTask("a", { status: "cancelled" })], aFinal("not_ready"));
    expect(workState(run)).toMatchObject({ mood: "quiet", headline: "Cancelled" });
    expect(finalStep(run)).toMatchObject({ isEnded: true, buttons: [] });
  });
  test("before there is any work", () => {
    expect(workState(aRun([], null, { status: "planning" })).headline).toBe("Making a plan");
    expect(workState(aRun([], null, { status: "proposed" })).mood).toBe("you");
    expect(workState(aRun([], null, { status: "failed" })).mood).toBe("problem");
  });
});

describe("the wires at the left", () => {
  const rows = (...after: number[][]) => wires(after.map((from, i) => ({ number: i + 1, after: from })));
  test("one line from the first step that is waited for to the one that waits", () => {
    const line = rows([], [], [], [1, 3]).map(([wire]) => wire);
    expect(line).toEqual([
      { up: false, down: true, touch: true, isEnd: false },
      { up: true, down: true, touch: false, isEnd: false },
      { up: true, down: true, touch: true, isEnd: false },
      { up: true, down: false, touch: true, isEnd: true },
    ]);
  });
  test("lines that overlap get places of their own, others share one", () => {
    expect(rows([], [1], [1])[0]).toHaveLength(2);
    expect(rows([], [1], [], [3])[0]).toHaveLength(1);
    expect(rows([], [])).toEqual([[], []]);
  });
  test("an odd answer that points forwards is ignored", () => {
    expect(rows([2], [])).toEqual([[], []]);
  });
});
