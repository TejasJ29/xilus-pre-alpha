import { describe, expect, test } from "vitest";
import type { Reply } from "../../tessera/api.ts";
import type { Chat } from "../../tessera/chat.ts";
import { isWaiting, plainRefusal, noPlanBecause, requestFor, sendFix, startPlan } from "./requests.ts";
import { aFinal, aRun, aTask } from "./test-plans.ts";

const run = aRun([aTask("t1")], aFinal("failed", { planTip: "tip" }));
const plan = { ...run.plan, id: "p", revision: 3 };
const ok: Reply = { ok: true, data: {} };
const no = (status: number, error = "no"): Reply => ({ ok: false, status, error });

// Remembers what was sent, and answers with `replies` one after the other.
function recorder(...replies: Reply[]) {
  const sent: [string, unknown][] = [];
  const send = async (path: string, body?: unknown) => {
    sent.push([path, body]);
    return replies.shift() ?? ok;
  };
  return { sent, send };
}

describe("what a button sends", () => {
  test("a step", () => {
    expect(requestFor("stop", run, "t1")).toEqual({ path: "/api/tasks/t1/stop" });
    expect(requestFor("fix-task", run, "t1")).toEqual({ path: "/api/tasks/t1/fix", body: { note: "" } });
    expect(requestFor("stop", run, null)).toBeNull();
    expect(requestFor("something", run, "t1")).toBeNull();
  });
  test("the whole work names the version the user looked at", () => {
    const body = { commit: "tip", note: "" };
    expect(requestFor("fix-plan", run, null)).toEqual({ path: "/api/plans/plan-1/fix", body });
    expect(requestFor("drop-plan", run, null)).toEqual({
      path: "/api/plans/plan-1/drop",
      body: { commit: "tip" },
    });
    expect(requestFor("drop-plan", aRun([], aFinal("needs_check")), null)).toBeNull();
    expect(requestFor("reject", run, null)?.body).toEqual({ revision: 1 });
  });
});

describe("Start", () => {
  test("approves the version on the screen, then starts", async () => {
    const { sent, send } = recorder();
    expect(await startPlan(send, plan)).toEqual(ok);
    expect(sent).toEqual([
      ["/api/plans/p/approve", { revision: 3 }],
      ["/api/plans/p/start", undefined],
    ]);
  });
  test("a refused approval starts nothing", async () => {
    const { sent, send } = recorder(no(409, "the plan has changed"));
    expect(await startPlan(send, plan)).toEqual(no(409, "the plan has changed"));
    expect(sent).toHaveLength(1);
  });
  test("says in plain words why it was refused, and at which step", async () => {
    const changed = await startPlan(recorder(no(409, "the plan has changed since you saw it")).send, plan);
    expect(changed).toMatchObject({ error: expect.stringContaining("changed meanwhile, so nothing was") });
    const problem = { kind: "not_available", tasks: ["p-t1"], field: "assigned_agent" };
    const gone: Reply = { ok: false, status: 400, error: "tasks[0]…", body: { error: "", problem } };
    expect(await startPlan(recorder(gone).send, plan)).toMatchObject({
      error:
        "Step 1: This agent cannot be used right now. Pick another one. You can do that with Change the steps.",
    });
  });
  test("says so when it was approved but did not start", async () => {
    const reply = await startPlan(recorder(ok, no(409, "no free place")).send, plan);
    expect(reply).toMatchObject({
      ok: false,
      error: expect.stringContaining("approved, but it did not start"),
    });
  });
});

describe("Fix it, as the Lead proposed", () => {
  const chat = (fix: object | null) =>
    ({ turns: [{ answer: { message: "", choices: [], proposal: null, fix } }] }) as unknown as Chat;
  const fix = { planId: "plan-1", step: 1, note: "make it blue" };
  test("finished work goes back to its agent, stuck work gets a new round", async () => {
    const waiting = aRun([aTask("t1", { status: "review", submittedCommit: "c1" })]);
    const first = recorder();
    await sendFix(first.send, chat(fix), waiting, "t1");
    expect(first.sent).toEqual([["/api/tasks/t1/send-back", { commit: "c1", note: "make it blue" }]]);
    const second = recorder();
    await sendFix(second.send, chat(fix), aRun([aTask("t1", { status: "blocked" })]), "t1");
    expect(second.sent).toEqual([["/api/tasks/t1/fix", { note: "make it blue" }]]);
  });
  test("nothing is sent when the chat or the plan has moved on", async () => {
    const { sent, send } = recorder();
    expect((await sendFix(send, chat(null), run, "t1")).ok).toBe(false);
    expect((await sendFix(send, chat(fix), run, "gone")).ok).toBe(false);
    expect((await sendFix(send, chat(fix), undefined, null)).ok).toBe(false);
    expect(sent).toEqual([]);
  });
});

test("a new try that has to wait", () => {
  expect(isWaiting({ queued: true })).toBe(true);
  expect(isWaiting({ queued: false, waitsFor: "another task" })).toBe(true);
  expect(isWaiting({ queued: false })).toBe(false);
  expect(isWaiting(null)).toBe(false);
});

test("why there is no plan", () => {
  expect(noPlanBecause("tasks.0.goal: required")).toMatch(/^The steps did not pass .*required\)$/);
  expect(noPlanBecause("the lead agent did not finish cleanly")).toBe(
    "The lead agent did not finish cleanly.",
  );
  expect(noPlanBecause(null)).toBe("No reason was given.");
});

test("a refusal for developers gets plain words first, and keeps its own", () => {
  const error = "plan is invalid: tasks.0.assigned_agent: must be an agent that is available now: ";
  expect(plainRefusal(error)).toMatch(/^An agent of this plan cannot work right now\..*available now\)$/);
  expect(plainRefusal("nothing is paused")).toBe("Nothing is paused.");
});
