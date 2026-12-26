/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by this test */
// The Lead wants a correction, and the app is closed before its agent begins. The user must see that, and
// what the page says about Start must be what Start does.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it } from "vitest";
import { readyRegistry } from "../../core/src/agents/test-helpers.ts";
import { World, type ReviewAction } from "../../core/src/run/plan-test-helpers.ts";
import { blockTasksFromLastRun, type TaskRunner } from "../../core/src/run/task-runner.ts";
import { leadDecision } from "../../core/src/team/lead-decision.ts";
import { buildServer } from "./server.ts";

const agents = await readyRegistry();
const headers = { host: "127.0.0.1:4317", authorization: "Bearer secret" };
const DECIDES = "You decide, in place of the user";
const LONG = { timeout: 40_000 };

let world: World;
let app: ReturnType<typeof buildServer>;
let runner: TaskRunner;
let planId: string;
let id: string;

const runs = (name: string): number =>
  existsSync(world.at(name)) ? readFileSync(world.at(name), "utf8").trim().split("\n").length : 0;
const builds = (goal: string, more: ReviewAction): ReviewAction => ({
  match: ["You are a builder", `test ${goal}`],
  log: world.at(goal),
  ...more,
});

beforeEach(async () => {
  world = new World();
  planId = world.plan();
  id = world.task(planId, "alpha");
  for (const goal of ["b1", "b2"]) world.task(planId, goal);
  const first = world.runner({
    builderActions: [
      builds("alpha", { write: { "src/alpha.txt": "red\n" } }),
      ...["b1", "b2", "b3"].map((goal) => builds(goal, { hang: true, log: world.at("busy") })),
    ],
    lead: [
      { match: DECIDES, answer: "CHANGE\nMake it blue.", waitFor: world.at("go"), log: world.at("lead") },
    ],
  });
  first.start(planId);
  await expect.poll(() => runs("lead"), LONG).toBe(1);
  // It takes the Lead's place, so all three are taken and the correction has to wait.
  world.task(planId, "b3");
  first.start(planId);
  writeFileSync(world.at("go"), "");
  await expect.poll(() => leadDecision(world.db, id)?.decision, LONG).toBe("change");
  await expect.poll(() => runs("busy"), LONG).toBe(3);
  await first.stopRunning();
  blockTasksFromLastRun(world.db, world.root);

  runner = world.runner({
    builderActions: [builds("alpha", { write: { "src/alpha.txt": "blue\n" } })],
    lead: [{ match: DECIDES, answer: "APPROVE", log: world.at("lead") }],
  });
  const planning = { projectDir: world.repo, model: "opus" as const, agents };
  app = buildServer({ db: world.db, token: "secret", port: 4317, webDir: world.dir, planning, runner });
}, 60_000);
afterEach(async () => {
  await app.close();
  await world.close();
});

const start = () => app.inject({ method: "POST", url: `/api/plans/${planId}/start`, headers });
const step = async () => {
  const answer = await app.inject({ url: `/api/plans/${planId}`, headers });
  return (answer.json() as { liveTasks: { id: string }[] }).liveTasks[0]!;
};
const waits = {
  review: "waiting_for_approval",
  leadAsks: "The Lead wants a correction, and its agent has not begun yet:\nMake it blue.",
  correctionWaits: true,
};

it("with Auto, Start has the correction made", async () => {
  expect(await step()).toMatchObject(waits);
  expect((await start()).json()).toMatchObject({ started: [id] });
  await expect
    .poll(step, LONG)
    .toMatchObject({ status: "done", approvedBy: "lead", leadAsks: null, correctionWaits: false });
  expect(world.git("show", `${world.tip(planId)}:src/alpha.txt`)).toBe("blue");
  expect(readFileSync(world.at("alpha"), "utf8")).toContain("Make it blue.");
  // Asked about the corrected work, and not once more about the old one.
  expect([runs("alpha"), runs("lead")]).toEqual([2, 2]);
}, 60_000);

it("with Manual it is the user's, who sees the Lead's words, and Start leaves it alone", async () => {
  runner.setApprovalMode("manual");
  expect(await step()).toMatchObject(waits);
  expect((await start()).statusCode).toBe(409);
  // Also after its checks ran again.
  expect(runner.check(id)).toEqual({ ok: true });
  await expect.poll(runner.running, LONG).toEqual([]);
  expect(await step()).toMatchObject(waits);
  expect([runs("alpha"), runs("lead")]).toEqual([1, 1]);
  // Back to Auto: the same as Start.
  runner.setApprovalMode("auto");
  await expect.poll(step, LONG).toMatchObject({ status: "done", approvedBy: "lead" });
  expect([runs("alpha"), runs("lead")]).toEqual([2, 2]);
}, 60_000);
