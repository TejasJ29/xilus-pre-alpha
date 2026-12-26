// The switch for who accepts finished tasks, and what the Lead gets to explain a waiting one.
import { afterEach, beforeEach, expect, it } from "vitest";
import { readyRegistry } from "../../core/src/agents/test-helpers.ts";
import { openDatabase, type Database } from "../../core/src/storage/db.ts";
import { saveEvent } from "../../core/src/storage/events.ts";
import { closeProposedPlan, createPlan, markPlanProposed } from "../../core/src/storage/plans.ts";
import { changeTaskStatus, insertTask } from "../../core/src/storage/tasks.ts";
import { saveDecision } from "../../core/src/team/lead-decision.ts";
import { describePlan } from "./plan-routes.ts";
import type { RunActions } from "./run-routes.ts";
import { buildServer } from "./server.ts";

const agents = await readyRegistry();
const token = "test-token-abcdefghijklmnopqrstuvwxyz";
const headers = { host: "127.0.0.1:4317", authorization: `Bearer ${token}` };

let db: Database;
let app: ReturnType<typeof buildServer>;
let mode: "auto" | "manual" | null;
beforeEach(async () => {
  db = openDatabase(":memory:");
  mode = "auto";
  const refuse = () => ({ ok: false as const, kind: "refused" as const, reason: "not in this test" });
  const runner: RunActions = {
    ...{ start: refuse, stop: refuse, retry: refuse, check: refuse, approve: refuse, sendBack: refuse },
    ...{ difference: refuse, cancel: async () => refuse(), reviewState: () => null },
    final: { check: refuse, stopCheck: refuse, merge: refuse, drop: refuse },
    approvalMode: () => mode,
    setApprovalMode: (wanted) => (mode = wanted),
  };
  const planning = { projectDir: "/unused", model: "opus" as const, agents };
  app = buildServer({ db, token, port: 4317, webDir: "/unused", planning, runner });
  await app.ready();
});
afterEach(async () => {
  await app.close();
  db.close();
});

const put = (payload: object) => app.inject({ method: "PUT", url: "/api/approval", headers, payload });

it("shows and changes who accepts finished tasks", async () => {
  const read = () => app.inject({ url: "/api/approval", headers });
  expect((await read()).json()).toEqual({ mode: "auto" });
  expect((await put({ mode: "manual" })).json()).toEqual({ mode: "manual" });
  expect((await read()).json()).toEqual({ mode: "manual" });
});

it("refuses anything else, and everybody without the token", async () => {
  for (const wrong of [{}, { mode: "always" }, { mode: "auto", more: 1 }]) {
    expect((await put(wrong)).statusCode).toBe(400);
  }
  const noToken = await app.inject({ url: "/api/approval", headers: { host: "127.0.0.1:4317" } });
  expect(noToken.statusCode).toBe(401);
  mode = null;
  expect((await put({ mode: "auto" })).statusCode).toBe(409);
});

it("gives the Lead what a waiting step changes, and why it waits", () => {
  const plan = createPlan(db, { goal: "g", projectDir: "/p", model: "opus" });
  markPlanProposed(db, plan.id, []);
  closeProposedPlan(db, plan.id, 1, "approved");
  const task = { goal: "a", allowedFiles: ["a.txt"], acceptanceTest: "t", assignedAgent: "claude-haiku" };
  const { id } = insertTask(db, task, null, { planId: plan.id });
  for (const status of ["claimed", "working"] as const) changeTaskStatus(db, id, status);
  changeTaskStatus(db, id, "review", { details: { commit: "c1" } });
  saveEvent(db, { type: "review_result", taskId: id, payload: { findings: "PASS\nFine." } });
  saveDecision(db, id, "c1", { decision: "ask", text: "Blue or red?" });
  const difference = () => ({
    ok: true as const,
    commit: "c1",
    text: "+blue",
    cutFiles: 0,
    files: ["a.txt"],
    moreFiles: 0,
  });
  const told = (state: "waiting_for_approval" | "checking") =>
    describePlan(db, { difference }, () => state, plan.id)?.tasks[0];
  expect(told("waiting_for_approval")).toMatchObject({
    leadAsks: "Blue or red?",
    work: { changes: "+blue", reviewer: "PASS\nFine." },
  });
  expect(told("checking")).not.toHaveProperty("work");
});
