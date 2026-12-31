// The words of the decision log. The events are saved by the same functions as in the running app wherever
// there is one, so that a change there cannot make the log silent.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CLAUDE_IDS } from "../agents/test-helpers.ts";
import { approvePlan, editPlan, rejectPlan } from "../plan/plan-decision.ts";
import type { PlanTask } from "../plan/validate-plan.ts";
import { fixTask } from "../run/fix-plan.ts";
import { changeAgent } from "../storage/agent-change.ts";
import { saveAgentSwitch, saveAgreedSwitch } from "../storage/agent-switches.ts";
import { goOnAnyway, recordReadings, saveLimits } from "../storage/allowance.ts";
import { saveApprovalMode } from "../storage/approval-mode.ts";
import { saveAutoPick } from "../storage/auto-pick.ts";
import { openDatabase, type Database } from "../storage/db.ts";
import { DECISION_EVENTS } from "../storage/decisions.ts";
import { saveEvent, type EventType } from "../storage/events.ts";
import {
  recordPlanCheckFailed,
  recordPlanDropped,
  recordPlanMerged,
  recordPlanMergedByHand,
} from "../storage/plan-final.ts";
import { recordUndoChecked, recordUndone, recordUndoStarted } from "../storage/plan-undo.ts";
import { createPlan, getPlan, markPlanProposed } from "../storage/plans.ts";
import { resetRepairs, saveAdvice, savePlanned } from "../storage/repairs.ts";
import { recordResumed, recordRetryWaiting } from "../storage/resume.ts";
import { insertTask, listPlanTasks, recordApproval, saveUserNote } from "../storage/tasks.ts";
import { saveDecision } from "../team/lead-decision.ts";
import type { Decision } from "./decision.ts";
import { createDecisionReader } from "./read-decisions.ts";

let db: Database;
beforeEach(() => void (db = openDatabase(":memory:")));
afterEach(() => db.close());

const planned = (id: string, goal: string, more: Partial<PlanTask> = {}): PlanTask => ({
  ...{ id, goal, allowed_files: [`${id}.ts`], acceptance_test: "It works", dependencies: [] },
  ...{ role: "builder", assigned_agent: "claude-sonnet", assignment_reason: "Usual building work.", ...more },
});
const TASKS = [planned("t1", "The menu page\nA list of dishes"), planned("t2", "The footer")];

function propose(goal = "A menu for my shop"): string {
  const { id } = createPlan(db, { goal, projectDir: "/p", model: "opus" });
  markPlanProposed(db, id, TASKS);
  saveEvent(db, { type: "plan_proposed", agentId: "lead", payload: { planId: id, taskCount: 2 } });
  return id;
}
// The id of the plan, and of its first step.
function start(): { planId: string; taskId: string } {
  const planId = propose();
  approvePlan(db, planId, 1, CLAUDE_IDS);
  return { planId, taskId: listPlanTasks(db, planId).find(({ goal }) => goal.startsWith("The menu"))!.id };
}

const read = (): Decision[] => createDecisionReader(db)({ limit: 100 }).decisions;
// What is said newest, as [who, what, why].
const newest = (count = 1) =>
  read()
    .slice(0, count)
    .map(({ who, what, why }) => [who, what, why]);
const save = (type: EventType, taskId: string | null, payload: Record<string, unknown>) =>
  saveEvent(db, { type, taskId, payload });
const WORK = { commit: "c1", baseCommit: "c0", gitLink: "g", mayStillRun: false };
const setBlocked = (id: string) =>
  db.prepare("UPDATE tasks SET status = 'blocked', status_before_block = 'working' WHERE id = ?").run(id);

describe("a plan at its start", () => {
  it("was made by the Lead, with who got which step and why", () => {
    const planId = propose();
    expect(read()).toEqual([
      {
        ...{ id: 1, at: expect.any(String), who: "lead" },
        what: "The Lead made the plan “A menu for my shop” with 2 steps",
        ...{ why: null, about: "plan", step: null, plan: "A menu for my shop" },
        ...{ taskId: null, planId, chatId: null },
        steps: [
          { title: "The menu page", agent: "Claude Sonnet", why: "Usual building work." },
          { title: "The footer", agent: "Claude Sonnet", why: "Usual building work." },
        ],
      },
    ]);
  });

  it("only shows the steps with the event that made this version of the plan", () => {
    const planId = propose();
    editPlan(db, planId, 1, [planned("t1", "The menu page", { assigned_agent: "claude-opus" })], CLAUDE_IDS);
    approvePlan(db, planId, 2, CLAUDE_IDS);
    const [approved, edited, proposed] = read();
    expect(approved).toMatchObject({
      who: "you",
      what: "You approved the plan “A menu for my shop”",
      steps: [],
    });
    expect(edited).toMatchObject({
      ...{ who: "you", what: "You changed the plan “A menu for my shop”" },
      steps: [{ title: "The menu page", agent: "Claude Opus", why: "Chosen by you." }],
    });
    // It had two steps, and nobody knows any more which.
    expect(proposed).toMatchObject({ who: "lead", steps: [] });
  });

  it("is turned down by the user, or put aside by the app for a newer one", () => {
    rejectPlan(db, propose(), 1, "Too many steps");
    rejectPlan(db, propose(), 1);
    rejectPlan(db, propose(), 1, "replaced by a newer one in the chat"); // replaceOlderPlans
    const said = read().filter(({ what }) => !what.startsWith("The Lead"));
    expect(said.map(({ who, what, why }) => [who, what, why])).toEqual([
      ["app", "The app put the plan “A menu for my shop” aside", "There is a newer one in the same chat."],
      ["you", "You turned down the plan “A menu for my shop”", null],
      ["you", "You turned down the plan “A menu for my shop”", "Too many steps"],
    ]);
  });
});

describe("a finished step", () => {
  it("is accepted, sent back or left to the user by the Lead, with its reason", () => {
    const { planId, taskId } = start();
    saveDecision(db, taskId, "c1", { decision: "approve", text: "All five dishes are there." });
    recordApproval(db, taskId, WORK, "lead"); // the same decision, only once
    expect(read()[0]).toMatchObject({
      ...{ who: "lead", what: "The Lead accepted “The menu page”", why: "All five dishes are there." },
      ...{ about: "step", step: "The menu page", plan: "A menu for my shop", taskId, planId },
    });
    saveDecision(db, taskId, "c1", { decision: "change", text: "The prices are missing." });
    saveDecision(db, taskId, "c1", { decision: "ask", text: "Should it have pictures?" });
    expect(newest(2)).toEqual([
      ["lead", "The Lead left “The menu page” to you", "Should it have pictures?"],
      ["lead", "The Lead sent “The menu page” back", "The prices are missing."],
    ]);
  });

  it("is approved or sent back by the user", () => {
    const { taskId } = start();
    recordApproval(db, taskId, WORK);
    expect(newest()).toEqual([["you", "You approved “The menu page”", null]]);
    save("rejected", taskId, { commit: "c1", note: "Bigger letters", from: "review", to: "working" });
    expect(newest()).toEqual([["you", "You sent “The menu page” back", "Bigger letters"]]);
  });

  it("is refused by the checks, with the end of what they said and without npm's own lines", () => {
    const { taskId } = start();
    const gate = {
      ...{ passed: false, stage: "hard", filesOk: true, outsideFiles: [], moreFiles: 0, checksPassed: false },
      ...{ exitCode: 1, timedOut: false, commit: "c1", mayStillRun: false },
      outputTail:
        "\n> shop@1.0.0 check\n> node check.mjs\n\n1 of 2 passed\nFAIL menu.html: no prices\nnpm error code 1\n",
    };
    save("gate_result", taskId, gate);
    expect(newest()).toEqual([
      ["checks", "The checks refused “The menu page”", "1 of 2 passed\nFAIL menu.html: no prices"],
    ]);
    const before = read();
    save("gate_result", taskId, { ...gate, savedAgain: true }); // handed in unchanged
    save("gate_result", taskId, { ...gate, passed: true, checksPassed: true, exitCode: 0 });
    // These say nothing about the work.
    save("gate_result", taskId, { ...gate, timedOut: true });
    save("gate_result", taskId, { ...gate, exitCode: null });
    save("gate_result", taskId, { ...gate, outputTail: "install failed:\nno internet" });
    save("gate_result", taskId, { ...gate, filesOk: false, outputTail: "gate error: git is missing" });
    expect(read()).toEqual(before);
  });

  it("is refused for its files", () => {
    const { taskId } = start();
    const outsideFiles = ["a.ts", "b.ts", "c.ts", "d.ts"];
    const gate = { passed: false, filesOk: false, exitCode: null, moreFiles: 6 };
    const outputTail = "checks skipped: changed files outside allowed_files";
    save("gate_result", taskId, { ...gate, outsideFiles, outputTail });
    expect(newest()).toEqual([
      [
        "checks",
        "The checks refused “The menu page”",
        "It changed files it may not change: a.ts, b.ts, c.ts and 7 more.",
      ],
    ]);
    const key = "there seems to be a real key or password in a.ts line 3";
    save("gate_result", taskId, { ...gate, outsideFiles: [], outputTail: key });
    expect(newest()[0]![2]).toBe("There seems to be a real key or password in a.ts line 3.");
  });

  it("is refused by the reviewer, and nothing is said of the app's own notes about it", () => {
    const { taskId } = start();
    save("review_result", taskId, {
      passed: false,
      verdict: "fail",
      findings: "FAIL\n\nMUST FIX: no prices",
    });
    const refused = [["reviewer", "The reviewer refused “The menu page”", "MUST FIX: no prices"]];
    expect(newest()).toEqual(refused);
    save("review_result", taskId, { passed: true, verdict: "pass", findings: "PASS\n\nFine." });
    save("review_result", taskId, { passed: false, verdict: "unclear", findings: "" });
    save("review_result", taskId, { passed: false, round: 1, reason: "the reviewer found problems" });
    expect(newest()).toEqual(refused);
  });
});

describe("a step that is stuck", () => {
  it("is tried again by the user, with a note or without", () => {
    const { taskId } = start();
    save("task_blocked", taskId, { from: "working", to: "blocked", reason: "the builder made no changes" });
    recordRetryWaiting(db, taskId, false);
    expect(newest()).toEqual([["you", "You asked for a new try of “The menu page”", null]]);
    recordRetryWaiting(db, taskId, true);
    expect(newest()).toEqual([["you", "You asked to fix “The menu page”", null]]);
    recordRetryWaiting(db, taskId, true);
    saveUserNote(db, taskId, "Use euros");
    const all = read().filter(({ what }) => what.startsWith("You asked"));
    expect(all.map(({ what, why }) => [what, why])).toEqual([
      ["You asked to fix “The menu page”", "Use euros"], // one line for the button and the note
      ["You asked to fix “The menu page”", null],
      ["You asked for a new try of “The menu page”", null],
    ]);
  });

  it("is tried again by the app, which is said once and with its cause", () => {
    const { taskId } = start();
    save("task_blocked", taskId, { from: "working", to: "blocked", reason: "the builder made no changes" });
    savePlanned(db, taskId, { cause: "no-changes", how: "rebuild", at: 0, look: true });
    saveAdvice(db, taskId, "Begin with the list.");
    recordRetryWaiting(db, taskId, true);
    expect(newest(2)).toEqual([
      ["lead", "The Lead said how to try “The menu page” again", "Begin with the list."],
      ["app", "The app decided to try “The menu page” again", "Because the agent changed nothing."],
    ]);
    savePlanned(db, taskId, { cause: "checks-run", how: "recheck", at: 0, look: false });
    expect(newest()[0]![1]).toBe("The app decided to check “The menu page” again");
    // The user was faster than the app: it is the user's own decision then.
    resetRepairs(db, taskId);
    recordRetryWaiting(db, taskId, false);
    expect(newest()).toEqual([["you", "You asked for a new try of “The menu page”", null]]);
  });

  it("gets another agent from the user or from the app, which is said once", () => {
    const { taskId } = start();
    setBlocked(taskId);
    const seen = { agent: "claude-sonnet", status: "blocked", commit: null };
    changeAgent(db, taskId, { to: "codex", name: "Codex", seen });
    recordRetryWaiting(db, taskId, false);
    expect(newest()).toEqual([["you", "You gave “The menu page” to Codex instead of Claude Sonnet", null]]);
    // It was stopped while it waited for a free place, and that is no event.
    recordRetryWaiting(db, taskId, false);
    expect(newest()).toEqual([["you", "You asked for a new try of “The menu page”", null]]);
    setBlocked(taskId);
    changeAgent(db, taskId, {
      ...{ to: "claude-opus", name: "Claude Opus", seen: { ...seen, agent: "codex" } },
      app: { by: "app", why: "Handed over, because the same problem came back." },
    });
    recordRetryWaiting(db, taskId, true);
    expect(newest()).toEqual([
      ["app", "The app gave “The menu page” to Claude Opus instead of Codex", "The same problem came back."],
    ]);
  });

  it("was stopped, cancelled or let go on by the user", () => {
    const { taskId } = start();
    save("task_blocked", taskId, { from: "working", to: "blocked", reason: "the user stopped the builder" });
    expect(newest()).toEqual([["you", "You stopped “The menu page”", null]]);
    recordResumed(db, taskId); // by the app, after a restart
    expect(newest()[0]![1]).toBe("You stopped “The menu page”");
    recordResumed(db, taskId, true);
    save("task_cancelled", taskId, {
      from: "blocked",
      to: "cancelled",
      reason: "the user cancelled the task",
    });
    expect(newest(2)).toEqual([
      ["you", "You cancelled “The menu page”", null],
      ["you", "You let “The menu page” go on", null],
    ]);
  });

  it("holds what looks like a key, until the user says that it is none", () => {
    const { taskId } = start();
    const found = { places: [{ file: "src/a.ts", line: 3 }], more: 1, salt: "ab", marks: ["cd"] };
    save("task_blocked", taskId, { from: "working", to: "blocked", reason: "…", secrets: found });
    save("secrets_allowed", taskId, { finding: 9, ...found });
    expect(newest(2)).toEqual([
      ["you", "You said that src/a.ts line 3 and 1 more in “The menu page” is no secret", null],
      [
        "checks",
        "The checks stopped “The menu page”",
        "There seems to be a key or password in src/a.ts line 3 and 1 more.",
      ],
    ]);
    expect(JSON.stringify(read())).not.toMatch(/marks|salt|"cd"/);
  });
});

describe("a plan at its end", () => {
  const facts = { candidate: "c", mainBefore: "m", planTip: "p", branch: "main" };
  const checked = { ...{ candidate: "c", mainTip: "m", planTip: "p", branch: "main" } };

  it("is refused by the checks or the reviewer, stopped by the user, or held back", () => {
    const { planId } = start();
    const failed = (failure: Parameters<typeof recordPlanCheckFailed>[3]) => {
      recordPlanCheckFailed(db, planId, checked, failure);
      return newest()[0];
    };
    const name = "the plan “A menu for my shop”";
    const ways = "check again, or merge plan/x into main yourself with git";
    expect(
      failed({ reason: `the project's checks failed; ${ways}`, from: "checks", findings: "FAIL a" }),
    ).toEqual(["checks", `The checks refused the finished work of ${name}`, "FAIL a"]);
    expect(
      failed({ reason: `the reviewer found problems; ${ways}`, from: "reviewer", findings: "FAIL\n\nNo." }),
    ).toEqual(["reviewer", `The reviewer refused the finished work of ${name}`, "No."]);
    expect(failed({ reason: "the user stopped the checks" })).toEqual([
      ...["you", `You stopped the last check of ${name}`, null],
    ]);
    const clash = "the plan does not fit on main as it is now: both changed a.html, b.html";
    expect(failed({ reason: `${clash}; merge plan/x into main yourself with git` })).toEqual([
      ...["app", `The app held ${name} back`],
      "It does not fit on main as it is now: both changed a.html, b.html.",
    ]);
    // Nobody has decided anything here.
    const before = read();
    failed({ reason: `the project's checks ran out of time; ${ways}` });
    expect(read()).toEqual(before);
    expect(before[0]).toMatchObject({ about: "end", planId, taskId: null });
  });

  it("goes into the project, comes out again, or is dropped", () => {
    const { planId } = start();
    recordPlanMerged(db, planId, facts, []);
    recordUndoChecked(db, planId, "u", { result: "passed" });
    recordUndoChecked(db, planId, "u", { result: "failed", findings: "FAIL b" });
    const undo = { candidate: "u", mainBefore: "c", branch: "main" };
    recordUndoStarted(db, planId, { ...undo, inProject: true, despiteFailure: true });
    recordUndone(db, planId, undo);
    const other = start().planId;
    recordPlanMergedByHand(db, other, { mainTip: "m", planTip: "p", branch: "main", tasks: [] });
    recordUndone(db, other, { ...undo, candidate: "c" });
    recordPlanDropped(db, start().planId, { planTip: "p", tasks: [], maybeInMain: false });
    const ends = read().filter(({ about }) => about === "end");
    const name = "the plan “A menu for my shop”";
    expect(ends.map(({ who, what, why }) => [who, what, why])).toEqual([
      ["you", `You dropped ${name}`, null],
      ["you", `You took ${name} out of your project again, with git`, null],
      ["you", `You brought ${name} into your project yourself, with git`, null],
      ["you", `You took ${name} out of your project again, although the checks failed without it`, null],
      ["checks", `The checks refused your project without ${name}`, "FAIL b"],
      ["you", `You brought ${name} into your project`, null],
    ]);
  });

  it("gets one more step only when the user asks for it", () => {
    const { planId } = start();
    const count = read().length;
    const done = listPlanTasks(db, planId);
    insertTask(db, fixTask(done, { note: "Make it blue", findings: null }), null, { planId });
    const other = { goal: "x", allowedFiles: ["a"], acceptanceTest: "b" }; // not one the user asked for
    insertTask(db, other, null, { planId });
    expect(newest()).toEqual([
      ["you", "You asked for one more step: “Change the finished work”", "Make it blue"],
    ]);
    expect(read()).toHaveLength(count + 1);
  });

  it("of a project without a check gets one from the app, and is checked again by it", () => {
    const { planId } = start();
    save("check_added", `plan:${planId}`, { planId, commit: "a", base: "b" });
    savePlanned(db, `plan:${planId}`, { cause: "reviewer", how: "recheck", at: 0, look: false });
    expect(newest(2)).toEqual([
      [
        "app",
        "The app decided to check the plan “A menu for my shop” again",
        "Because the reviewer gave no answer.",
      ],
      ["app", "The app added a check to the plan “A menu for my shop”", "The project had none."],
    ]);
  });
});

it("says which settings the user chose", () => {
  saveApprovalMode(db, "manual");
  saveApprovalMode(db, "auto");
  saveAutoPick(db, false);
  saveAutoPick(db, true);
  for (const role of ["lead", "reviewer", "chat"]) {
    save("crew_chosen", null, { role, tool: "claude", model: "opus" });
    save("crew_chosen", null, { role, tool: "codex", model: "gpt-6" });
    save("crew_chosen", null, { role, tool: null, model: null });
  }
  saveAgentSwitch(db, "claude-haiku", false);
  saveAgreedSwitch(db, "opencode", "maker/a");
  saveLimits(db, { five_hour: 80, seven_day: null });
  const resetsAt = new Date(Date.now() + 60 * 60_000).toISOString();
  recordReadings(db, { agentId: "a" }, [{ window: "five_hour", percent: 90, rejected: false, resetsAt }]);
  goOnAnyway(db);
  const all = read();
  expect(new Set(all.map(({ who }) => who))).toEqual(new Set(["you"]));
  expect(new Set(all.map(({ about }) => about))).toEqual(new Set(["settings"]));
  expect(all.map(({ what }) => what).toReversed()).toEqual([
    "You chose to approve every finished step yourself",
    "You let the Lead approve finished steps",
    "You stopped the app from picking the AI for each step",
    "You let the app pick the AI for each step",
    "You made Claude Opus the Lead",
    "You made Codex (gpt-6) the Lead",
    "You went back to the usual Lead",
    "You made Claude Opus the reviewer",
    "You made Codex (gpt-6) the reviewer",
    "You let the reviewer follow the Lead again",
    "You chose Claude Opus for Just chat",
    "You chose Codex (gpt-6) for Just chat",
    "You let Just chat follow the Lead again",
    "You switched Claude Haiku off",
    "You switched OpenCode (maker/a) on",
    "You set your allowance limits: 5-hour 80%, weekly off",
    "You let the agents go on, although your 5-hour allowance ran low",
  ]);
});

describe("old and damaged events", () => {
  // Past saveEvent, which only writes whole objects.
  const damaged = (type: EventType, payload: string, taskId: string | null) =>
    db
      .prepare("INSERT INTO events (timestamp, task_id, type, payload) VALUES ('x', ?, ?, ?)")
      .run(taskId, type, payload);
  const isJson = (text: string) => db.prepare("SELECT json_valid(?) AS ok").get(text)?.ok === 1;
  const PAYLOADS = ["null", "5", '"text"', "true", "[]", "{}", '{"planId":', ""];
  const ODD =
    '{"fix":1,"to":7,"decision":{},"text":[],"note":null,"commit":[],"secrets":[1],"places":[null]}';

  it.each([...PAYLOADS, ODD])("the payload %s never breaks the log", (payload) => {
    const { planId, taskId } = start();
    for (const type of DECISION_EVENTS) {
      if (type.startsWith("allowance_") && !isJson(payload)) continue; // its index refuses such a row
      for (const place of [taskId, "gone", `plan:${planId}`, "plan:gone", "answer:1", null]) {
        damaged(type, payload, place);
      }
    }
    const said = read();
    expect(said.length).toBeGreaterThan(0);
    for (const { what, why } of said) {
      expect(what).toMatch(/^(You|The) /);
      expect(`${what} ${why}`).not.toMatch(/undefined|NaN|\[object|^null/);
    }
  });

  it("a reason that was not saved is not made up", () => {
    const { taskId } = start();
    save("lead_decision", taskId, { decision: "approve" });
    save("agent_changed", taskId, { to: "codex", by: "app" });
    save("rejected", taskId, { commit: "c" });
    save("repair_planned", taskId, { cause: "of-a-later-version", how: "rebuild" });
    expect(newest(4)).toEqual([
      ["app", "The app decided to try “The menu page” again", null],
      ["you", "You sent “The menu page” back", null],
      ["app", "The app gave “The menu page” to Codex", null],
      ["lead", "The Lead accepted “The menu page”", null],
    ]);
  });

  it("a step or a plan that is gone has no name", () => {
    save("lead_decision", "gone", { decision: "approve", text: "Fine." });
    save("plan_approved", null, { planId: "gone" });
    save("plan_approved", null, {});
    expect(read().map(({ what, taskId, planId }) => [what, taskId, planId])).toEqual([
      ["You approved the plan", null, null],
      ["You approved the plan", null, "gone"],
      ["The Lead accepted a step", "gone", null],
    ]);
  });

  it("a plan whose list of steps is damaged still has its name", () => {
    const planId = propose();
    db.prepare("UPDATE plans SET tasks = ? WHERE id = ?").run('[{"goal":', planId);
    expect(() => getPlan(db, planId)).toThrow(); // why the log does not use it
    expect(read()[0]).toMatchObject({ plan: "A menu for my shop", steps: [] });
    db.prepare("UPDATE plans SET tasks = ? WHERE id = ?").run('[null, 3, {}, {"goal":"Page"}]', planId);
    expect(read()[0]!.steps).toEqual([
      { title: "A step", agent: "an agent", why: null },
      { title: "Page", agent: "an agent", why: null },
    ]);
  });
});

it("cleans what others wrote: keys, and characters that show nothing", () => {
  const { taskId } = start();
  const key = `ghp_${"a1B2".repeat(9)}`; // looks like one, is none
  save("lead_decision", taskId, { decision: "approve", text: `Fine\u202e. It uses ${key}` });
  const [said] = read();
  expect(said!.why).toMatch(/^Fine\. It uses /);
  expect(said!.why).not.toContain(key);
});
