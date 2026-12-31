import { describe, expect, test } from "vitest";
import {
  announcement,
  chatItems,
  chatState,
  currentPlanId,
  isPlanMode,
  runsWithoutChat,
  type Chat,
  type PlanCard,
  type Proposal,
  type Turn,
} from "./chat.ts";
import {
  LEAD_NOT_COLLECTED,
  NOT_COLLECTED,
  runFromPlan,
  type FinalView,
  type LiveTask,
  type Plan,
} from "./runs.ts";

const live = (change: Partial<LiveTask> = {}): LiveTask => ({
  ...{ id: "a", goal: "first", role: "backend", status: "todo", dependencies: [], waitingFor: [] },
  ...{ blockedReason: null, paused: null, review: null, failedReviews: 0, submittedCommit: null },
  checkFiles: [],
  ...change,
});
const final = (state: string, change: Partial<FinalView> = {}): FinalView => ({
  ...{ state, branch: "main", candidate: null, planTip: null, reason: null, findings: null },
  ...{ contents: null, mainSince: null, paused: null },
  ...change,
});
const plan = (change: Partial<Plan> = {}): Plan => ({
  ...{ id: "p1", goal: "Build it", template: "web-dev", status: "proposed", error: null, revision: 3 },
  createdAt: "2026-01-01T00:00:00.000Z",
  tasks: [
    {
      ...{ id: "t1", goal: "first", allowed_files: ["src/a.ts"], acceptance_test: "works" },
      ...{ dependencies: [], role: "backend", assigned_agent: "claude-sonnet", assignment_reason: "fits" },
    },
  ],
  ...change,
});
const proposal = (change: Partial<Proposal> = {}): Proposal => ({
  ...{ summary: ["A page with a list"], planId: "p1", planProblem: null },
  ...change,
});
const turn = (change: Partial<Turn> = {}): Turn => ({
  ...{ text: "hello", askedAt: "", answeredAt: "", state: "ready", reason: null, pausedUntil: null },
  answer: { message: "Which colours?", choices: ["Dark", "Light"], proposal: null },
  ...change,
});
const proposes = (change: Partial<Proposal> = {}) =>
  turn({ answer: { message: "Here it is.", choices: [], proposal: proposal(change) } });
const chat = (...turns: Turn[]): Chat => ({
  id: "c",
  template: "web-dev",
  state: turns.at(-1)!.state,
  turns,
});

const cardsOf = (it: Chat, ...plans: Plan[]): PlanCard[] =>
  chatItems(
    it,
    plans.map((p) => runFromPlan(p)),
  ).flatMap((item) => (item.kind === "plan" ? [item.card] : []));
const cardOf = (p: Plan) => cardsOf(chat(proposes()), p)[0]!;
const ops = (card: { buttons: { op: string }[] }) => card.buttons.map(({ op }) => op);

describe("talking", () => {
  test("shows both sides, and choices only for the newest question", () => {
    const items = chatItems(chat(turn(), turn({ text: "Dark" })), []);
    expect(items.map((item) => item.kind)).toEqual(["user", "lead", "user", "lead"]);
    expect(items[1]).toMatchObject({ text: "Which colours?", choices: [] });
    expect(items[3]).toMatchObject({ choices: ["Dark", "Light"] });
  });

  test("a pause is told in the user's own time, not in UTC", () => {
    const reason = "paused: Claude refused to go on; it starts anew at 2026-01-02 15:04 UTC";
    const items = chatItems(chat(turn({ state: "failed", answer: null, reason })), []);
    expect(items[1]).toMatchObject({ kind: "problem", text: expect.not.stringContaining("UTC") as unknown });
  });

  test("an answer on its way, and one that failed", () => {
    const failed = turn({ state: "failed", answer: null, reason: "the answer took too long" });
    const waiting = turn({ state: "answering", answer: null });
    const items = chatItems(chat(failed, waiting), []);
    expect(items.map((item) => item.kind)).toEqual(["user", "problem", "user", "answering"]);
    expect(items[1]).toMatchObject({ buttons: [] }); // only the last text can be sent again
    expect(chatItems(chat(failed), [])[1]).toMatchObject({
      text: "the answer took too long",
      buttons: [{ op: "resend" }],
    });
  });

  test("keys stay the same when the answer arrives, so the text above is not drawn again", () => {
    const before = chatItems(chat(turn({ state: "answering", answer: null })), []);
    expect(chatItems(chat(turn()), [])[0]!.key).toBe(before[0]!.key);
  });
});

describe("a proposal before the start", () => {
  test("the steps are being worked out", () => {
    const card = cardsOf(chat(proposes({ planId: null })))[0]!;
    expect(card).toMatchObject({ tone: "busy", summary: ["A page with a list"], buttons: [] });
    expect(cardOf(plan({ status: "planning", tasks: null })).tone).toBe("busy");
  });

  test("can be started, for exactly the version on the card", () => {
    const card = cardOf(plan());
    expect(ops(card)).toEqual(["start-plan", "change", "open-plan"]);
    expect(card).toMatchObject({ planId: "p1", revision: 3, steps: [{ title: "first", status: "" }] });
  });

  test("each step can be changed by hand first", () => {
    const [step] = cardOf(plan()).steps;
    expect(step?.buttons).toEqual([{ op: "edit-step", label: "Change", main: false, taskId: "t1" }]);
    // Not on a card that a newer one is about to replace, nor once it runs.
    const both = chat(proposes(), proposes({ planId: null }));
    expect(cardsOf(both, plan())[0]!.steps[0]!.buttons).toEqual([]);
    const running = cardOf(plan({ status: "approved", liveTasks: [live()] }));
    expect(running.steps[0]!.buttons.map(({ op }) => op)).not.toContain("edit-step");
  });

  test("says why there are no steps, and asks again", () => {
    for (const card of [
      cardsOf(chat(proposes({ planId: null, planProblem: "a plan is already being made" })))[0]!,
      cardOf(plan({ status: "failed", tasks: null, error: "a plan is already being made" })),
    ]) {
      expect(card.problem).toBe("a plan is already being made");
      expect(ops(card)).toEqual(["retry-plan", "change"]);
    }
  });

  test("an older one is replaced and has no buttons, also before the server has closed it", () => {
    const both = chat(proposes(), proposes({ planId: null }));
    for (const status of ["rejected", "proposed"])
      expect(ops(cardsOf(both, plan({ status }))[0]!)).toEqual([]);
    expect(cardsOf(both, plan({ status: "rejected" }))[0]!.status).toMatch(/^Replaced/);
    expect(cardOf(plan({ status: "rejected" })).status).toBe("You turned this down");
  });
});

describe("an earlier version whose newer one failed", () => {
  const older = plan();
  const newer = (status: string) => plan({ id: "p2", status, tasks: null, error: "no answer" });
  const twice = chat(proposes(), proposes({ planId: "p2" }));

  test("can be started again, and says that it is the earlier one", () => {
    const [first, second] = cardsOf(twice, older, newer("failed"));
    expect(first).toMatchObject({ status: "Earlier version. Nothing has started yet", revision: 3 });
    expect(ops(first!)).toEqual(["start-plan", "open-plan"]);
    expect(ops(second!)).toEqual(["retry-plan", "change"]);
    expect(second!.status).toBe("The newer version could not be worked out");
    const refused = chat(proposes(), proposes({ planId: null, planProblem: "no answer" }));
    expect(ops(cardsOf(refused, older)[0]!)).toEqual(["start-plan", "open-plan"]);
  });

  test("not while a newer one is worked out, waits for Start or is not loaded yet", () => {
    for (const status of ["planning", "proposed"]) {
      expect(ops(cardsOf(twice, older, newer(status))[0]!)).toEqual([]);
    }
    expect(ops(cardsOf(twice, older)[0]!)).toEqual([]);
    expect(ops(cardsOf(chat(proposes(), proposes({ planId: null })), older)[0]!)).toEqual([]);
    // One failed, but the newest is on its way.
    const three = chat(...twice.turns, proposes({ planId: "p3" }));
    const third = { ...newer("planning"), id: "p3" };
    expect(ops(cardsOf(three, older, newer("failed"), third)[0]!)).toEqual([]);
  });

  test("once started, the chat is about that one and not about the failed one", () => {
    const summary = { id: "c", title: "x", template: "web-dev", createdAt: "", planIds: ["p1", "p2"] };
    const runs = (first: Partial<Plan>) => [plan(first), newer("failed")].map((p) => runFromPlan(p));
    const working = { status: "approved", liveTasks: [live({ status: "working" })] };
    expect(chatState(summary, runs(working))).toBe("Working");
    expect(currentPlanId(["p1", "p2"], runs(working))).toBe("p1");
    // Work that is over does not hide the failure.
    const over = { status: "approved", liveTasks: [live({ status: "done" })], final: final("merged") };
    expect(currentPlanId(["p1", "p2"], runs(over))).toBe("p2");
    expect(currentPlanId([], [])).toBeNull();
  });
});

describe("the same card after the start", () => {
  const started = (...liveTasks: LiveTask[]) => cardOf(plan({ status: "approved", liveTasks }));

  test.each([
    [{ status: "claimed" }, "Getting ready", []],
    [{ status: "working" }, "Building", []],
    [{ status: "review", review: "checking" }, "Checking it", []],
    [{ status: "review", review: "waiting_for_approval" }, "Ready for you to look at", ["open-work"]],
    [{ status: "review", review: "approved" }, NOT_COLLECTED, ["open-work"]],
    [{ status: "review", review: "approved", approvedBy: "lead" }, LEAD_NOT_COLLECTED, ["open-work"]],
    [{ status: "todo", waitingFor: ["b"] }, "Waits for an earlier step", []],
    [
      { status: "blocked", blockedReason: "tests fail" },
      "Stuck, needs your help",
      ["fix-task", "retry", "give"],
    ],
    [{ status: "done" }, "Done", ["open-change"]],
  ])("%j: %s", (change, status, buttons) => {
    const step = started(live(change)).steps[0]!;
    expect(step.status).toBe(status);
    expect(ops(step)).toEqual(buttons);
  });

  test("the headline puts what waits for the user first", () => {
    const waits = live({ id: "b", status: "review", review: "waiting_for_approval" });
    expect(started(live({ status: "working" })).title).toBe("Your agents are at work");
    expect(started(live({ status: "working" }), waits).title).toBe("Your turn");
    expect(started(live({ status: "blocked", blockedReason: "tests fail" }))).toMatchObject({
      tone: "problem",
    });
  });

  test("a step the Lead leaves to the user says why", () => {
    const waiting = { status: "review", review: "waiting_for_approval" };
    expect(started(live({ ...waiting, leadAsks: "Euro or\ndollar?" })).steps[0]!.asks).toBe(
      "Euro or\ndollar?",
    );
    expect(started(live(waiting)).steps[0]!.asks).toBeNull();
  });

  test("after a restart, with Auto on: says that it stands still, and offers Start", () => {
    const after = (...liveTasks: LiveTask[]) => {
      const run = runFromPlan(plan({ status: "approved", liveTasks }), { leadDecides: true });
      const item = chatItems(chat(proposes()), [run]).find(({ kind }) => kind === "plan");
      return item?.kind === "plan" ? item.card : undefined;
    };
    const waits = live({ status: "review", review: "waiting_for_approval" });
    const card = after(waits);
    expect(card).toMatchObject({ title: "Waiting for Start", tone: "waits", buttons: [{ op: "start" }] });
    expect(card!.status).toMatch(/restart[^]*Press Start/);
    expect(card!.steps[0]!.status).toBe("Passed its checks. The Lead has not looked at it yet");
    const wants = after({ ...waits, leadAsks: "Make it blue.", correctionWaits: true });
    expect(wants).toMatchObject({ title: "Waiting for Start", buttons: [{ op: "start" }] });
    expect(wants!.steps[0]!.status).toMatch(/Lead wants a correction/);
    expect(wants!.steps[0]!.asks).toMatch(/Press Start[^]*Make it blue/);
    // What needs an answer of the user comes first, and Start is still there.
    const both = after(waits, { ...waits, id: "b", leadAsks: "Euro?" });
    expect(both).toMatchObject({ title: "Your turn", buttons: [{ op: "start" }] });
    expect(after(live({ status: "done" }), live({ id: "b" }))).toMatchObject({ title: "Waiting for Start" });
  });

  test("approved but not started offers Start again", () => {
    expect(started(live()).buttons).toMatchObject([{ op: "start", taskId: "lead" }]);
  });

  test.each([
    ["needs_check", "All steps are done", ["check-plan"]],
    ["checking", "Almost there", []],
    ["waiting_for_ok", "Everything passed", ["open-final", "open-pr"]],
    ["failed", "The last check did not pass", ["check-plan", "open-final"]],
    ["merged", "Finished", ["open-final", "open-pr", "open-report"]],
    ["dropped", "Given up", ["open-report"]],
  ])("the whole work, %s: %s", (state, title, buttons) => {
    const card = cardOf(
      plan({ status: "approved", liveTasks: [live({ status: "done" })], final: final(state) }),
    );
    expect(card.title).toBe(title);
    expect(ops(card)).toEqual(buttons);
  });

  test("the final OK says that the checks themselves were changed", () => {
    const liveTasks = [live({ status: "done", checkFiles: ["package.json"] })];
    const card = cardOf(plan({ status: "approved", liveTasks, final: final("waiting_for_ok") }));
    expect(card.status).toMatch(/changes the checks themselves/);
  });

  test("uses no words of programmers", () => {
    const states = ["needs_check", "checking", "waiting_for_ok", "merged", "undone", "dropped"];
    const cards = states.map((state) =>
      cardOf(plan({ status: "approved", liveTasks: [live({ status: "done" })], final: final(state) })),
    );
    expect(JSON.stringify(cards.map(({ title, status }) => [title, status]))).not.toMatch(
      /commit|branch|main|merge|worktree/i,
    );
  });
});

test("a failed last check with findings offers to have them fixed", () => {
  const failed = final("failed", { findings: "bad", reason: "merge plan/x into main yourself" });
  const card = cardOf(plan({ status: "approved", liveTasks: [live({ status: "done" })], final: failed }));
  expect(ops(card)).toEqual(["fix-plan", "check-plan", "open-final"]);
  expect(card.problem).not.toMatch(/main|merge/);
});

describe("a fix the Lead offers", () => {
  const offers = (step: number | null) =>
    turn({
      answeredAt: "2026-01-01T10:00:00.000Z",
      answer: { message: "x", choices: [], proposal: null, fix: { planId: "p1", step, note: "n" } },
    });
  const buttonFor = (step: number | null, change: Partial<Plan>, ...later: Turn[]) => {
    const run = runFromPlan(plan({ status: "approved", ...change }));
    const items = chatItems(chat(offers(step), ...later), [run]);
    const item = items.find(({ kind }) => kind === "fix");
    return item?.kind === "fix" ? item.button : undefined;
  };
  const done = [live({ status: "done" })];

  test.each(["failed", "needs_check", "waiting_for_ok"])("the whole work, %s", (state) => {
    expect(buttonFor(null, { liveTasks: done, final: final(state) })).toMatchObject({ taskId: null });
  });
  test.each(["not_finished", "checking", "merged"])("not while the whole work is %s", (state) => {
    expect(buttonFor(null, { liveTasks: done, final: final(state) })).toBeNull();
  });
  test("one step: only a blocked one, or one that waits for the user", () => {
    const paused = { until: "2026-01-01T00:00:00.000Z" };
    const step = (change: Partial<LiveTask>) => buttonFor(1, { liveTasks: [live(change)] });
    expect(step({ status: "blocked" })).toMatchObject({ op: "send-fix", taskId: "a" });
    expect(step({ status: "review", review: "waiting_for_approval" })).toMatchObject({ taskId: "a" });
    expect(step({ status: "working" })).toBeNull();
    expect(step({ status: "blocked", paused })).toBeNull();
    expect(buttonFor(2, { liveTasks: [live({ status: "blocked" })] })).toBeNull();
  });
  test("not once there is newer work: it was corrected already", () => {
    const step = (submittedAt: string) =>
      buttonFor(1, { liveTasks: [live({ status: "review", review: "waiting_for_approval", submittedAt })] });
    expect(step("2026-01-01T09:00:00.000Z")).not.toBeNull();
    expect(step("2026-01-01T11:00:00.000Z")).toBeNull();
    const added = live({ id: "b", status: "done", submittedAt: "2026-01-01T11:00:00.000Z" });
    expect(buttonFor(null, { liveTasks: [...done, added], final: final("needs_check") })).toBeNull();
  });
  test("not after the talk went on", () => {
    expect(buttonFor(null, { liveTasks: done, final: final("failed") }, turn())).toBeNull();
  });
});

test("the list on the left: a state once there is work, and runs without a chat apart", () => {
  const summary = { id: "c", title: "x", template: "web-dev", createdAt: "", planIds: ["p0", "p1"] };
  const runs = [runFromPlan(plan()), runFromPlan(plan({ id: "old" }))];
  expect(chatState(summary, runs)).toBe("Waiting for approval");
  expect(chatState({ ...summary, planIds: [] }, runs)).toBeNull();
  expect(runsWithoutChat([summary], runs).map((run) => run.id)).toEqual(["old"]);
});

test("a screen reader hears the newest answer or the newest state", () => {
  expect(announcement(chatItems(chat(turn()), []))).toBe("Lead: Which colours?");
  expect(announcement(chatItems(chat(proposes()), [runFromPlan(plan())]))).toMatch(/Nothing has started yet/);
  expect(announcement([])).toBe("");
});

test("another agent is offered in the chat only for a step that needs one", () => {
  const stepWith = (change: Partial<LiveTask>) =>
    cardOf(plan({ status: "approved", liveTasks: [live(change)] })).steps[0]!;
  expect(stepWith({}).buttons).toEqual([]);
  expect(stepWith({ status: "review", review: "waiting_for_approval" }).buttons).toHaveLength(1);
  const agentProblem = "the agent opencode cannot be used: it is switched off";
  const first = { op: "give", label: "Give it to another agent", main: true };
  expect(stepWith({ agentProblem }).buttons).toMatchObject([first]);
  // Its turn has not come, so it says itself what is missing.
  const later = stepWith({ agentProblem, waitingFor: ["b"] });
  expect(later.buttons).toMatchObject([first]);
  expect(later.status).toBe("Its agent cannot be used now");
});

test("a step stopped by the secret scan offers to check the finding", () => {
  const secrets = { id: 1, places: [], more: 0, canAllow: true, folder: null };
  const liveTasks = [live({ status: "blocked", secrets })];
  const [step] = cardOf(plan({ status: "approved", liveTasks })).steps;
  expect(step!.buttons.map(({ op }) => op)).toEqual(["check-secret", "fix-task", "retry", "give"]);
});

describe("a finished work that can be undone", () => {
  const merged = (state: "needs_check" | "checking") =>
    cardOf(
      plan({
        status: "approved",
        liveTasks: [live({ status: "done" })],
        final: final("merged", { undo: { state, candidate: null, reason: null, findings: null } }),
      }),
    );

  test("offers the undo in the chat", () => {
    expect(merged("needs_check").title).toBe("Finished");
    expect(ops(merged("needs_check"))).toContain("open-undo");
  });

  test("says when the undo is being checked, and can stop it", () => {
    expect(merged("checking").status).toBe("Checking your project without this plan");
    expect(ops(merged("checking"))).toContain("stop-undo");
  });
});

describe("cancelled steps", () => {
  const cancelled = live({ status: "cancelled" });

  test("a step that can never start can be cancelled right there", () => {
    const second = live({ id: "b", goal: "second", dependencies: ["a"], waitingFor: ["a"] });
    const card = cardOf(plan({ status: "approved", liveTasks: [cancelled, second] }));
    expect(card).toMatchObject({ title: "Your turn", status: "A step is stuck" });
    expect(card.steps[1]!.buttons).toMatchObject([{ op: "cancel", label: "Cancel this step", taskId: "b" }]);
  });

  test("the work is over when every step was cancelled", () => {
    const card = cardOf(plan({ status: "approved", liveTasks: [cancelled], final: final("not_finished") }));
    expect(card).toMatchObject({ title: "Cancelled", tone: "quiet" });
  });
});

describe("plan mode", () => {
  const written = () => proposes({ planId: null, draft: "What you get\n- A list" });

  test("shows the written plan, and only the user has something made of it", () => {
    const [card] = cardsOf(chat(written()));
    expect(card).toMatchObject({ title: "The plan", draft: "What you get\n- A list", tone: "waits" });
    expect(card!.buttons.map(({ op, label }) => [op, label])).toEqual([
      ["retry-plan", "Use this plan"],
      ["change", "Change something"],
    ]);
  });

  test("only the newest written plan can be used", () => {
    const [older, newer] = cardsOf(chat(written(), written()));
    expect(older).toMatchObject({ status: "Replaced by a newer version below", buttons: [] });
    expect(ops(newer!)).toContain("retry-plan");
  });

  test("a plan that is ready to start can still be started while a newer one is only written down", () => {
    expect(ops(cardsOf(chat(proposes(), written()), plan())[0]!)).toContain("start-plan");
  });

  test("stays as the last message was sent, until the user presses the switch", () => {
    const planned = chat(turn({ planMode: true }));
    expect(isPlanMode(undefined, planned)).toBe(true);
    expect(isPlanMode(false, planned)).toBe(false);
    expect(isPlanMode(undefined, chat(turn()))).toBe(false);
    expect(isPlanMode(undefined, null)).toBe(false);
  });
});
