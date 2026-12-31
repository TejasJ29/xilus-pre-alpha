import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openDatabase, type Database } from "../storage/db.ts";
import { saveEvent, type EventType } from "../storage/events.ts";
import { createPlan } from "../storage/plans.ts";
import { changeTaskStatus, insertTask, sendTaskBack } from "../storage/tasks.ts";
import { readJobReport, riseOf, usualStep } from "./job-report.ts";

const MINUTE = 60_000;
let db: Database;
beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-30T10:00:00Z") });
  db = openDatabase(":memory:");
});
afterEach(() => {
  db.close();
  vi.useRealTimers();
});

const wait = (minutes: number) => vi.advanceTimersByTime(minutes * MINUTE);
const save = (type: EventType, taskId: string, payload = {}, agentId: string | null = null) =>
  saveEvent(db, { type, taskId, agentId, payload });
const used = (taskId: string, agentId: string, written: number, read = 0) =>
  save("usage_recorded", taskId, { usage: { output_tokens: written, input_tokens: read } }, agentId);

function planOf(...goals: string[]) {
  const { id: planId } = createPlan(db, { goal: "A shop", projectDir: "/p", model: "opus" });
  const step = { allowedFiles: ["a.ts"], acceptanceTest: "it works", assignedAgent: "opus" };
  const steps = goals.map((goal) => insertTask(db, { goal, ...step }, null, { planId }).id);
  return { planId, steps };
}
const move = (id: string, ...to: Parameters<typeof changeTaskStatus>[2][]) => {
  for (const status of to) changeTaskStatus(db, id, status);
};

it("counts the work, the tries and who refused, for each step", () => {
  const { planId, steps } = planOf("Menu page", "Price list");
  const [menu, prices] = steps as [string, string];
  save("plan_started", `plan:${planId}`);
  move(menu, "claimed", "working");
  wait(4);
  move(menu, "review");
  save("gate_result", menu, { passed: false, exitCode: 1 });
  wait(1); // the checks are no work of the agent
  move(menu, "working");
  wait(2);
  move(menu, "review");
  save("review_result", menu, { passed: false, verdict: "fail" }, "reviewer");
  move(menu, "working");
  wait(3);
  move(menu, "review");
  sendTaskBack(db, menu, { commit: "c", note: "Bigger letters" });
  wait(1);
  move(menu, "review", "done");
  move(prices, "claimed", "working");
  wait(5);
  move(prices, "review", "done");
  used(menu, "opus", 300, 1000);
  used(menu, "reviewer", 50);
  used(prices, "opus", 100);
  used(`plan:${planId}`, "lead", 20);
  save("usage_recorded", prices, { usage: null }, "opus");
  save("plan_merged", `plan:${planId}`);

  const report = readJobReport(db, planId)!;
  expect(report).toMatchObject({
    title: "A shop",
    end: "merged",
    startedAt: "2026-12-30T10:00:00.000Z",
    endedAt: "2026-12-30T10:16:00.000Z",
    tokens: { read: 1000, written: 470 },
    runsWithoutUsage: 1,
  });
  expect(report.steps).toMatchObject([
    {
      ...{ title: "Menu page", status: "done", agents: ["Opus"], tries: 4, workedMs: 10 * MINUTE },
      written: 350,
      refusals: [
        { by: "checks", times: 1 },
        { by: "reviewer", times: 1 },
        { by: "you", times: 1 },
      ],
    },
    { title: "Price list", tries: 1, workedMs: 5 * MINUTE, written: 100, refusals: [] },
  ]);
  expect(report.workers).toMatchObject([
    { name: "Opus", isBuilder: true, runs: 3, steps: 2, firstTry: 1, written: 400 },
    { name: "The reviewer", isBuilder: false, runs: 1 },
    { name: "The Lead", isBuilder: false, runs: 1 },
  ]);
});

it("a step that was refused too often had no fifth try", () => {
  const { planId, steps } = planOf("Menu page");
  move(steps[0]!, "claimed", "working");
  for (let i = 0; i < 4; i++) {
    wait(1);
    move(steps[0]!, "review", "working");
  }
  const [step] = readJobReport(db, planId)!.steps;
  expect(step).toMatchObject({ status: "blocked", tries: 4, workedMs: 4 * MINUTE });
});

it("a job that has not begun says so, and an unknown one is not there", () => {
  const { planId } = planOf("Menu page");
  expect(readJobReport(db, planId)).toMatchObject({ end: null, startedAt: null, endedAt: null, limits: [] });
  expect(readJobReport(db, "nothing")).toBeNull();
});

it("damaged numbers spoil no sum", () => {
  const { planId, steps } = planOf("Menu page");
  for (const written of [-5, 1e300, "7", null]) {
    save("usage_recorded", steps[0]!, { usage: { output_tokens: written } }, "opus");
  }
  used(steps[0]!, "opus", 8);
  expect(readJobReport(db, planId)).toMatchObject({ tokens: { written: 8 }, runsWithoutUsage: 4 });
});

it("adds up how far a limit rose, also over a reset", () => {
  const seen = (percent: number, resetsAt: string) => ({ at: "", percent, resetsAt });
  const [first, second] = ["2026-12-30T12:00:00Z", "2026-12-30T17:00:00Z"];
  expect(riseOf([seen(80, first), seen(95, first), seen(4, second), seen(10, second)])).toBe(25);
  expect(riseOf([seen(80, first), seen(78, "2026-12-30T12:01:00Z")])).toBe(0); // rounded, not given back
  expect(riseOf([seen(80, first)])).toBeNull();
});

it("knows what a step usually takes, from the jobs that came into the project", () => {
  expect(usualStep(db)).toBeNull();
  const seen = (percent: number) =>
    saveEvent(db, {
      type: "allowance_seen",
      payload: { window: "five_hour", percent, rejected: false, resetsAt: "2026-12-30T14:00:00.000Z" },
    });
  seen(10);
  for (const minutes of [2, 6, 4]) {
    const { planId, steps } = planOf("One", "Two");
    for (const id of steps) {
      move(id, "claimed", "working");
      wait(minutes);
      move(id, "review", "done");
    }
    seen(10 + minutes);
    save("plan_merged", `plan:${planId}`);
    wait(1);
  }
  const open = planOf("Three");
  move(open.steps[0]!, "claimed", "working");
  wait(60);
  move(open.steps[0]!, "review");
  expect(usualStep(db)).toEqual({ jobs: 3, workedMs: 4 * MINUTE, fiveHour: 1 });
});
