import { describe, expect, test } from "vitest";
import {
  allowanceNote,
  agentOf,
  lookOfFinal,
  lookOfTask,
  whyThisAgent,
  noteOf,
  place,
  runFromPlan,
  shortTitle,
  summaryState,
  timeAgo,
  type FinalView,
  type LiveTask,
  type Plan,
  PICKING_UP,
} from "./runs.ts";
import type { UndoView } from "./undo.ts";

const live = (change: Partial<LiveTask> = {}): LiveTask => ({
  id: "a",
  goal: "first",
  role: "backend",
  status: "todo",
  dependencies: [],
  waitingFor: [],
  blockedReason: null,
  paused: null,
  review: null,
  failedReviews: 0,
  submittedCommit: null,
  checkFiles: [],
  ...change,
});
const final = (state: string, change: Partial<FinalView> = {}): FinalView => ({
  ...{ state, branch: "main", candidate: null, planTip: null, reason: null, findings: null },
  ...{ contents: null, mainSince: null, paused: null },
  ...change,
});
const planned = (id: string, goal: string, dependencies: string[] = []) => ({
  ...{ id, goal, dependencies, allowed_files: [`src/${goal}.ts`], acceptance_test: "works" },
  ...{ role: "backend", assigned_agent: "claude-sonnet", assignment_reason: "fits" },
});
const plan = (change: Partial<Plan> = {}): Plan => ({
  ...{ id: "p", goal: "Build it", template: "web-dev", status: "proposed", error: null, revision: 1 },
  ...{
    createdAt: "2026-01-01T00:00:00.000Z",
    tasks: [planned("t1", "first"), planned("t2", "second", ["t1"])],
  },
  ...change,
});
const ops = (look: { actions: { op: string }[] }) => look.actions.map((action) => action.op);
const lead = (p: Plan) => runFromPlan(p).tasks[0]!;

describe("a task's card", () => {
  test.each([
    ["todo", null, "Waiting", ["give", "cancel"]],
    ["claimed", null, "Starting", ["stop"]],
    ["working", null, "Working", ["stop"]],
    ["review", "checking", "Checking", ["stop"]],
    ["review", "reviewing", "Reviewing", ["stop"]],
    ["review", "waiting_for_approval", "Waiting for approval", ["open-work", "give"]],
    ["review", "lead_deciding", "Reviewing", ["stop"]],
    ["review", "approved", "Waiting for approval", ["open-work"]],
    ["review", "needs_check", "Blocked", ["check", "give", "cancel"]],
    ["done", null, "Done", ["open-change"]],
    ["cancelled", null, "Cancelled", []],
    ["blocked", null, "Blocked", ["fix-task", "retry", "give", "cancel"]],
  ])("%s, review %s: %s", (status, review, state, actions) => {
    const look = lookOfTask(live({ status, review }));
    expect(look.state).toBe(state);
    expect(ops(look)).toEqual(actions);
  });

  test("why the user has to decide is kept apart, whole and with its lines", () => {
    const why = `Two files were changed.\n\n- ${"long ".repeat(500)}`;
    const waiting = { status: "review", review: "waiting_for_approval" };
    expect(lookOfTask(live({ ...waiting, leadAsks: why }))).toMatchObject({ asks: why });
    expect(lookOfTask(live(waiting)).asks).toBeNull();
    expect(lookOfTask(live({ status: "working", leadAsks: why })).asks).toBeNull();
  });

  test("a block shows its reason; finished work can also be checked again", () => {
    const look = lookOfTask(live({ status: "blocked", blockedReason: "tests fail", submittedCommit: "c" }));
    expect(look.blockedReason).toBe("tests fail");
    expect(ops(look)).toEqual(["fix-task", "retry", "give", "check", "cancel"]);
  });

  test("a new try that waits for its turn is not shown as stuck, and is not offered again", () => {
    const look = lookOfTask(
      live({ status: "blocked", blockedReason: "the checks fail", retryWaiting: true }),
    );
    expect(look).toMatchObject({ state: "Waiting", blockedReason: null });
    expect(look.statusLine).toContain("starts by itself");
    expect(ops(look)).toEqual(["give", "cancel"]);
  });

  test("a paused task that cannot go on can be tried again", () => {
    const paused = (goesOn: string) =>
      lookOfTask(live({ status: "blocked", paused: { until: "2026-01-01T10:00:00Z", goesOn } }));
    expect(ops(paused("try_again"))).toEqual(["retry", "give", "cancel"]);
    expect(ops(paused("by_itself"))).toEqual(["give", "cancel"]);
    expect(ops(paused("on_continue"))).toEqual(["give", "cancel"]);
    expect(paused("by_itself").isPaused).toBe(true);
  });

  test("a pause because of the allowance is no failure", () => {
    const look = lookOfTask(live({ status: "blocked", paused: { until: "2026-01-01T10:00:00Z" } }));
    expect(look).toMatchObject({ state: "Waiting", blockedReason: null });
    expect(look.statusLine).toMatch(/^Paused until .*allowance/);
  });
});

describe("a step whose agent cannot be used now", () => {
  const agentProblem = "the agent opencode cannot be used: it is switched off";
  const said = "The agent opencode cannot be used: it is switched off. Give this step to another agent.";
  const first = (change: Partial<LiveTask>) => {
    const look = lookOfTask(live({ agentProblem, ...change }));
    return { ...look, main: look.actions.filter(({ main }) => main).map(({ op }) => op) };
  };

  test("is stuck when its turn has come, and only waits before that", () => {
    expect(first({})).toMatchObject({ state: "Blocked", blockedReason: said, main: ["give"] });
    expect(first({ waitingFor: ["b"] })).toMatchObject({ state: "Waiting", statusLine: said });
    const run = runFromPlan(plan({ status: "approved", liveTasks: [live({ agentProblem })] }));
    expect(run.tasks[1]).toMatchObject({ statusLine: said });
  });

  test("another agent is the first thing to do, and trying again the second", () => {
    const look = first({ status: "blocked", blockedReason: agentProblem });
    expect(look).toMatchObject({ blockedReason: said, main: ["give"] });
    expect(ops(look)).toEqual(["give", "fix-task", "retry", "cancel"]);
    expect(first({ status: "blocked", blockedReason: "tests fail" }).blockedReason).toBe(
      `tests fail. ${said}`,
    );
    const paused = { until: "2026-01-01T10:00:00Z", goesOn: "try_again" as const, why: "it is gone" };
    expect(first({ status: "blocked", paused })).toMatchObject({ state: "Waiting", main: ["give"] });
  });

  test("a finding comes first, and the server's own hint is not said twice", () => {
    const secrets = { commit: "c", findings: [], moreFindings: 0, folder: null } as never;
    expect(first({ status: "blocked", secrets }).main).toEqual(["check-secret"]);
    const own = "it is switched off; give the step to another agent, or switch it on again first";
    expect(first({ agentProblem: own }).blockedReason).toBe(
      "It is switched off; give the step to another agent, or switch it on again first.",
    );
  });

  test("a card shows the agent the step has now, not the one of the approved plan", () => {
    const run = runFromPlan(plan({ status: "approved", liveTasks: [live({ assignedAgent: "opencode" })] }));
    expect(run.tasks[1]!.agentLabel).toBe("OpenCode");
  });
});

describe("the lead's card", () => {
  test("a proposed plan waits for the user, and its tasks have not started", () => {
    const run = runFromPlan(plan());
    expect(run.tasks.map((t) => t.state)).toEqual(["Waiting for approval", "Waiting", "Waiting"]);
    expect(run.tasks.slice(1).flatMap(ops)).toEqual([]);
    expect(run.tasks[1]!.agentLabel).toBe("Claude Sonnet");
  });

  test("a failed plan shows why", () => {
    expect(lead(plan({ status: "failed", tasks: null, error: "no answer" })).blockedReason).toBe("no answer");
  });

  test("offers Start only when a task is ready and nothing runs", () => {
    const approved = (...liveTasks: LiveTask[]) => ops(lead(plan({ status: "approved", liveTasks })));
    expect(approved(live())).toContain("start");
    expect(approved(live(), live({ id: "b", status: "working" }))).not.toContain("start");
    // It waits for work that the user has to approve first; Start would do nothing.
    const waiting = live({ id: "b", dependencies: ["a"], waitingFor: ["a"] });
    expect(approved(live({ status: "review", review: "waiting_for_approval" }), waiting)).not.toContain(
      "start",
    );
  });
});

describe("after a restart, with Auto on", () => {
  const waits = live({ status: "review", review: "waiting_for_approval" });
  const second = live({ id: "b", goal: "second", dependencies: ["a"], waitingFor: ["a"] });
  const run = (leadDecides: boolean, ...liveTasks: LiveTask[]) =>
    runFromPlan(plan({ status: "approved", liveTasks }), { leadDecides });

  test("a step the Lead has not looked at says so, and Start helps", () => {
    const { tasks } = run(true, waits, second);
    expect(ops(tasks[0]!)).toContain("start");
    expect(tasks[0]!.statusLine).toMatch(/restart[^]*Press Start/);
    expect(tasks[1]!.statusLine).toMatch(/Lead has not looked at this[^]*Press Start/);
    // The user can still decide.
    expect(tasks[1]).toMatchObject({
      state: "Waiting for approval",
      actions: [{ op: "open-work" }, { op: "give" }],
    });
  });

  test("also while another step of the plan is busy", () => {
    expect(ops(run(true, waits, live({ id: "b", status: "working" })).tasks[0]!)).toContain("start");
  });

  test("not when it is the user's turn: Manual, a pause, or a question of the Lead", () => {
    expect(ops(run(false, waits, second).tasks[0]!)).not.toContain("start");
    const { tasks } = run(true, { ...waits, leadAsks: "Euro or dollar?" }, second);
    expect(ops(tasks[0]!)).not.toContain("start");
    expect(tasks[1]!.asks).toBe("Euro or dollar?");
  });

  test("a correction the Lead asked for that has not begun: shows it, and Start helps with Auto on", () => {
    const wants = {
      ...waits,
      leadAsks: "The Lead wants a correction:\nMake it blue.",
      correctionWaits: true,
    };
    const auto = run(true, wants, second).tasks;
    expect(ops(auto[0]!)).toContain("start");
    expect(auto[1]!.asks).toMatch(/^Press Start[^]*or decide yourself[^]*Make it blue\.$/);
    expect(auto[1]).toMatchObject({
      state: "Waiting for approval",
      actions: [{ op: "open-work" }, { op: "give" }],
    });
    const manual = run(false, wants, second).tasks;
    expect(ops(manual[0]!)).not.toContain("start");
    expect(manual[1]!.asks).toBe(wants.leadAsks);
  });

  test("a next step that is ready: says that the plan stands still, in Manual too", () => {
    const line = run(false, live({ status: "done" }), live({ id: "b", goal: "second" })).tasks[0]!.statusLine;
    expect(line).toMatch(/restart[^]*Press Start/);
    // Never started at all: nothing to do with a restart.
    expect(run(false, live(), second).tasks[0]!.statusLine).not.toMatch(/restart/);
  });

  test("checks that were cut off", () => {
    expect(lookOfTask(live({ status: "review", review: "needs_check" })).blockedReason).toMatch(/restarted/);
  });
});

describe("the last card: the whole plan", () => {
  test.each([
    ["not_finished", "Waiting", []],
    ["needs_check", "Waiting for approval", ["check-plan", "drop-plan"]],
    ["checking", "Checking", ["stop-check-plan"]],
    ["reviewing", "Reviewing", ["stop-check-plan"]],
    ["waiting_for_ok", "Waiting for approval", ["open-final", "open-pr"]],
    ["failed", "Blocked", ["check-plan", "open-final", "drop-plan"]],
    ["merged", "Done", ["open-final", "open-pr"]],
    ["undone", "Cancelled", []],
    ["dropped", "Cancelled", []],
  ])("%s: %s", (state, shown, actions) => {
    const look = lookOfFinal(final(state));
    expect(look.state).toBe(shown);
    expect(ops(look)).toEqual(actions);
  });

  test("says before the final OK that the checks themselves were changed", () => {
    const line = (checkFiles: string[]) => {
      const liveTasks = [live({ status: "done", approvedBy: "lead", checkFiles })];
      const run = runFromPlan(plan({ status: "approved", liveTasks, final: final("waiting_for_ok") }));
      return run.tasks.at(-1)!.statusLine;
    };
    expect(line([])).toMatch(/^Everything passed/);
    expect(line(["package.json"])).toMatch(/changes the checks themselves/);
  });

  test("comes after the tasks that nothing else waits for", () => {
    const liveTasks = [live(), live({ id: "b", goal: "second", dependencies: ["a"] })];
    const run = runFromPlan(plan({ status: "approved", liveTasks, final: final("not_finished") }));
    expect(run.tasks.map((t) => [t.id, t.column])).toEqual([
      ["lead", 0],
      ["a", 1],
      ["b", 2],
      ["final", 3],
    ]);
    expect(run.tasks.at(-1)!.dependencies).toEqual(["b"]);
  });
});

test("cards next to each other get their own row, and a circle does not hang the page", () => {
  const card = (id: string, dependencies: string[]) => ({
    ...{
      id,
      dependencies,
      kind: "task" as const,
      title: "",
      role: "",
      agent: "",
      agentLabel: "",
      detail: "",
    },
    ...{
      state: "Waiting" as const,
      step: 0,
      statusLine: "",
      blockedReason: null,
      asks: null,
      actions: [],
      skills: [],
    },
  });
  const spots = (...cards: ReturnType<typeof card>[]) => place(cards).map((c) => [c.column, c.row]);
  expect(spots(card("a", []), card("b", ["a"]), card("c", ["a"]))).toEqual([
    [0, 0],
    [1, 0],
    [1, 1],
  ]);
  expect(spots(card("a", ["b"]), card("b", ["a"]))).toHaveLength(2);
});

test("the run's one word: what needs the user comes first", () => {
  const state = (...liveTasks: LiveTask[]) =>
    summaryState(runFromPlan(plan({ status: "approved", liveTasks })));
  const waits = live({ id: "b", status: "review", review: "waiting_for_approval" });
  expect(state(live({ status: "working" }), waits)).toBe("Waiting for approval");
  expect(state(waits, live({ status: "blocked" }))).toBe("Blocked");
  expect(state(live({ status: "done" }))).toBe("Done");
  expect(summaryState(runFromPlan(plan({ status: "rejected" })))).toBe("Cancelled");
});

test("a step that was added later, to fix the last check, also says which files it may change", () => {
  const added = live({ id: "b", goal: "Fix what the last review found", allowedFiles: ["a.ts", "b.ts"] });
  const run = runFromPlan(plan({ status: "approved", tasks: [], liveTasks: [added] }));
  expect(run.tasks[1]!.detail).toBe("a.ts, b.ts");
});

test("a ready task only says that it starts by itself while something runs", () => {
  const line = (...liveTasks: LiveTask[]) =>
    runFromPlan(plan({ status: "approved", liveTasks })).tasks[1]!.statusLine;
  expect(line(live())).toBe("Ready. Press Start.");
  expect(line(live(), live({ id: "b", status: "working" }))).toBe("Ready. Starts when a place is free.");
});

describe("cancelled steps", () => {
  const cancelled = live({ status: "cancelled" });

  test("a task that waits for a cancelled one says that it can never start", () => {
    const second = live({ id: "b", goal: "second", dependencies: ["a"], waitingFor: ["a"] });
    const run = runFromPlan(plan({ status: "approved", liveTasks: [cancelled, second] }));
    expect(run.tasks[2]).toMatchObject({ state: "Blocked" });
    expect(run.tasks[2]!.blockedReason).toMatch(/can never start/);
    expect(ops(run.tasks[2]!)).toEqual(["cancel"]);
    expect(summaryState(run)).toBe("Blocked");
  });

  test("with every step cancelled, nothing is said to wait", () => {
    const run = runFromPlan(
      plan({ status: "approved", liveTasks: [cancelled], final: final("not_finished") }),
    );
    expect(run.tasks.at(-1)).toMatchObject({ kind: "final", state: "Cancelled" });
    expect(summaryState(run)).toBe("Cancelled");
  });
});

test("a plan that was taken out again or given up is not called done", () => {
  const over = (state: string) =>
    summaryState(
      runFromPlan(plan({ status: "approved", liveTasks: [live({ status: "done" })], final: final(state) })),
    );
  expect(over("merged")).toBe("Done");
  expect(over("undone")).toBe("Cancelled");
  expect(over("dropped")).toBe("Cancelled");
});

test("names, titles and times", () => {
  expect(agentOf("claude-opus")).toEqual({ agent: "Claude", agentLabel: "Claude Opus" });
  expect(agentOf("scribe")).toEqual({ agent: "Agent", agentLabel: "scribe" });
  expect(agentOf(undefined).agentLabel).toBe("Agent");
  expect(shortTitle("one\ntwo")).toBe("one");
  expect(shortTitle("x".repeat(80))).toHaveLength(59);
  const now = Date.parse("2026-01-02T00:00:00Z");
  expect(timeAgo("2026-01-01T23:59:50Z", now)).toBe("Just now");
  expect(timeAgo("2026-01-01T23:15:00Z", now)).toBe("45m ago");
  expect(timeAgo("2026-01-01T00:00:00Z", now)).toBe("1d ago");
});

test("the allowance says how old its numbers are", () => {
  const now = Date.parse("2026-01-01T12:00:00.000Z");
  const seen = (time: string) => ({ seenAt: `2026-01-01T${time}:00.000Z` });
  expect(allowanceNote([seen("09:00"), seen("11:50")], now)).toBe(
    "Measured 10m ago, when a Claude agent last ran.",
  );
  expect(allowanceNote([], now)).toBe("Shown once a Claude agent has run.");
});

describe("a task blocked by the secret scan", () => {
  const secrets = { id: 1, places: [], more: 0, canAllow: false, folder: null };

  test("offers to look at the finding, also when it cannot be allowed", () => {
    expect(ops(lookOfTask(live({ status: "blocked", secrets })))).toEqual([
      "check-secret",
      "fix-task",
      "retry",
      "give",
      "cancel",
    ]);
  });
});

describe("the card of a merged plan", () => {
  const merged = (state: UndoView["state"]) =>
    lookOfFinal(final("merged", { undo: { state, candidate: null, reason: null, findings: null } }));

  test.each(["not_possible", "needs_check", "waiting_for_ok", "checks_failed"] as const)(
    "stays Done when the undo is %s",
    (state) => {
      expect(merged(state).state).toBe("Done");
      expect(ops(merged(state))).toEqual(["open-final", "open-undo"]);
    },
  );

  test("can stop the checks while they run", () => {
    expect(merged("checking").state).toBe("Checking");
    expect(ops(merged("checking"))).toEqual(["stop-undo", "open-undo"]);
  });

  test("a finished undo check does not ask for the user", () => {
    const run = runFromPlan(
      plan({
        status: "approved",
        liveTasks: [live({ status: "done" })],
        final: final("merged", {
          undo: { state: "waiting_for_ok", candidate: "c", reason: null, findings: null },
        }),
      }),
    );
    expect(summaryState(run)).toBe("Done");
  });
});

describe("a step that was cut off by closing the app", () => {
  const step = (cutOff: LiveTask["cutOff"]) =>
    lookOfTask(live({ status: "blocked", blockedReason: "the app was closed", cutOff }));

  test("is not the user's business while it goes on by itself", () => {
    const look = step({ goesOn: "by_itself", why: null });
    expect(look).toMatchObject({ state: "Waiting", statusLine: PICKING_UP });
  });

  test("says why it waits and offers one button", () => {
    const held = step({ goesOn: "on_go_on", why: "it was cut off three times" });
    expect(held.state).toBe("Blocked");
    expect(held.statusLine).toContain("It was cut off three times. The files written so far are kept.");
    expect(held.actions.filter((a) => a.main).map((a) => a.op)).toEqual(["go-on-task"]);
    const anew = step({ goesOn: "try_again", why: "something may still be running in its folder" });
    expect(anew.actions.filter((a) => a.main).map((a) => a.op)).toEqual(["retry"]);
  });
});

describe("why a step has its agent", () => {
  test("says the size and its reason, quietly", () => {
    expect(whyThisAgent(live({ size: { size: "small", reason: "one word" } }))).toBe(
      "A small step: one word.",
    );
    expect(whyThisAgent(live())).toBe("");
  });

  test("says when the app handed it over, and from whom", () => {
    const change = { from: "claude-haiku", to: "claude-sonnet", at: "", hasBegun: true };
    const why = "Handed over, because it did not pass after its fix rounds.";
    expect(whyThisAgent(live({ agentChange: { ...change, why } }))).toBe(
      `${why} Claude Haiku had it before.`,
    );
    expect(whyThisAgent(live({ chosenByUser: true }))).toBe("You chose this agent.");
  });
});

describe("a step the app is repairing", () => {
  const why = "the builder did not finish cleanly";
  const stuck = (change: Partial<LiveTask>) => live({ status: "blocked", blockedReason: why, ...change });

  test("is not stuck: it is tried again, with the reason in small letters", () => {
    const task = stuck({ repairing: why });
    expect(lookOfTask(task)).toMatchObject({ state: "Trying again", blockedReason: null });
    expect(noteOf(task)).toBe("The builder did not finish cleanly.");
  });

  test("keeps a short note afterwards", () => {
    expect(noteOf(live({ triedAgain: "agent-failed" }))).toContain("Tried again by itself");
  });

  test("when the user must act, says what is needed, and offers no Fix it that cannot help", () => {
    const needs = { text: "Fix package.json in your project, then press Try again.", newTry: false };
    const look = lookOfTask(stuck({ needs, submittedCommit: null }));
    expect(look.statusLine).toBe(needs.text);
    expect(look.actions.map((a) => a.op)).toEqual(["retry", "cancel"]);
  });
});
