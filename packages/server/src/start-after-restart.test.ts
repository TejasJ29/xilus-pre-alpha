/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by this test */
// The Start button after a restart, when the only step left waits for the Lead's decision.
import { existsSync } from "node:fs";
import { afterEach, beforeEach, expect, it } from "vitest";
import { readyRegistry } from "../../core/src/agents/test-helpers.ts";
import { WAIT, World } from "../../core/src/run/plan-test-helpers.ts";
import { buildServer } from "./server.ts";

const agents = await readyRegistry();
const headers = { host: "127.0.0.1:4317", authorization: "Bearer secret" };
const DECIDES = "You decide, in place of the user";

let world: World;
let app: ReturnType<typeof buildServer>;
let planId: string;
beforeEach(async () => {
  world = new World();
  planId = world.plan();
  world.task(planId, "alpha");
  // The app closes while the Lead looks at the only step.
  const builder = { alpha: { "src/alpha.txt": "alpha\n" } };
  const looks = world.at("looks");
  const first = world.runner({ builder, lead: [{ match: DECIDES, hang: true, child: looks }] });
  first.start(planId);
  await expect.poll(() => existsSync(looks), WAIT).toBe(true);
  await first.stopRunning();

  const runner = world.runner({ builder, lead: [{ match: DECIDES, answer: "APPROVE" }] });
  const planning = { projectDir: world.repo, model: "opus" as const, agents };
  app = buildServer({ db: world.db, token: "secret", port: 4317, webDir: world.dir, planning, runner });
});
afterEach(async () => {
  await app.close();
  await world.close();
});

const start = () => app.inject({ method: "POST", url: `/api/plans/${planId}/start`, headers });
const step = async () => {
  const answer = await app.inject({ url: `/api/plans/${planId}`, headers });
  return (answer.json() as { liveTasks: { id: string }[] }).liveTasks[0]!;
};

it("Start hands the step to the Lead", async () => {
  const waiting = { status: "review", review: "waiting_for_approval", leadAsks: null };
  const before = await step();
  expect(before).toMatchObject(waiting);
  const answer = await start();
  expect(answer.statusCode).toBe(202);
  expect(answer.json()).toEqual({ started: [before.id], queued: [] });
  await expect.poll(step, WAIT).toMatchObject({ status: "done", approvedBy: "lead" });
}, 40_000);

it("but with Manual the step is the user's, and there is nothing to start", async () => {
  const manual = { method: "PUT" as const, url: "/api/approval", headers, payload: { mode: "manual" } };
  expect((await app.inject(manual)).statusCode).toBe(200);
  const answer = await start();
  expect(answer.statusCode).toBe(409);
  expect(answer.json()).toEqual({ error: "the plan has no task that is ready to start" });
  expect(await step()).toMatchObject({ review: "waiting_for_approval" });
}, 40_000);
