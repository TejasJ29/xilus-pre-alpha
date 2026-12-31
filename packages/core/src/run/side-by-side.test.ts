/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by these tests */
// Agents of two companies on one plan: they work at the same time, and Claude's allowance holds only Claude's
// agents back. Fake programs only.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { claudeAdapter } from "../agents/claude-adapter.ts";
import { readyRegistry } from "../agents/test-helpers.ts";
import { goOnAnyway, recordReadings } from "../storage/allowance.ts";
import { taskPause } from "../storage/pauses.ts";
import { closeProposedPlan, createPlan, markPlanProposed } from "../storage/plans.ts";
import { getTask, insertTask } from "../storage/tasks.ts";
import { teamView } from "../team/team-view.ts";
import { WAIT, World } from "./plan-test-helpers.ts";
import { createTaskRunner, type TaskRunner } from "./task-runner.ts";

const OTHER = { id: "helper", name: "Helper", bestFor: "coding", model: "other" };
const agents = await readyRegistry([claudeAdapter, { ...claudeAdapter, id: "other", agents: [OTHER] }]);

let world: World;
beforeEach(() => void (world = new World()));
afterEach(() => world.close());

const task = (id: string) => getTask(world.db, id)!;
const status = (id: string) => task(id).status;
const becomes = (id: string, wanted: string) => expect.poll(() => status(id), WAIT).toBe(wanted);

// A plan with a step for each entry: its name, who does it, and which steps (by place) it waits for.
function plan(steps: [name: string, agent: string, waitsFor?: number[]][]) {
  const { id: planId } = createPlan(world.db, { goal: "g", projectDir: world.repo, model: "opus" });
  markPlanProposed(world.db, planId, []);
  closeProposedPlan(world.db, planId, 1, "approved");
  const ids: string[] = [];
  for (const [goal, assignedAgent, waitsFor = []] of steps) {
    const files = { allowedFiles: [`src/${goal}.txt`], acceptanceTest: "npm test" };
    const input = { goal, assignedAgent, ...files, dependencies: waitsFor.map((at) => ids[at]!) };
    ids.push(insertTask(world.db, input, null, { planId }).id);
  }
  return { planId, ids };
}

// Every builder says that it is there and then waits until the test lets it do its work.
const holds = (name: string) => ({
  ...{ match: `\n${name}\n`, write: { [`src/${name}.txt`]: "done\n" } },
  ...{ log: world.at(`at-${name}`), waitFor: world.at(`go-${name}`) },
});
const release = (name: string) => writeFileSync(world.at(`go-${name}`), "");
const isAtWork = (name: string) => expect.poll(() => existsSync(world.at(`at-${name}`)), WAIT).toBe(true);

const GB = 1024 ** 3;
const HUGE = { totalMemory: 64 * GB, freeMemory: 60 * GB, processors: 32 };
function automatic(names: string[]): TaskRunner {
  writeFileSync(world.at("builder.json"), JSON.stringify(names.map(holds)));
  const fixtures = join(import.meta.dirname, "..", "runner", "fixtures");
  const args = ["--fixture", join(fixtures, "builder.jsonl"), "--actions", world.at("builder.json")];
  const runner = createTaskRunner(world.db, {
    ...{ worktreesRoot: world.root, agents, command: process.execPath },
    extras: { prefixArgs: [join(fixtures, "fake-claude.mjs"), ...args] },
    emptyHooksDir: world.planRepo.emptyHooksDir,
    shadow: { command: world.at("no-shadow-agent"), extras: {} },
    agentsAtOnce: { computer: () => HUGE },
  });
  world.runners.push(runner);
  return runner;
}

function claudeIsAt(percent: number) {
  const resetsAt = new Date(Date.now() + 3 * 60 * 60_000).toISOString();
  recordReadings(world.db, { agentId: "a" }, [{ window: "five_hour", percent, rejected: false, resetsAt }]);
}

it("works beside Claude's agents when Claude's allowance leaves no place for more of those", async () => {
  const runner = automatic(["alpha", "bravo", "charlie", "delta"]);
  // Nothing is known of the allowance yet: two agents of Claude.
  const { planId, ids } = plan([
    ["alpha", "claude-haiku"],
    ["bravo", "claude-haiku"],
    ["charlie", "claude-haiku"],
    ["delta", "helper"],
  ]);
  const [alpha, bravo, charlie, delta] = ids as [string, string, string, string];
  expect(runner.start(planId)).toMatchObject({ started: [alpha, bravo, delta], queued: [charlie] });
  await isAtWork("alpha");
  await isAtWork("delta");
  expect(runner.agentsAtOnce()).toMatchObject({ now: 3, working: 3 });
  // The place of the other company's agent is not one for Claude.
  release("delta");
  await becomes(delta, "review");
  expect(status(charlie)).toBe("todo");
  expect(runner.agentsAtOnce()).toMatchObject({ now: 2, working: 2 });
  release("alpha");
  await isAtWork("charlie");
  for (const name of ["bravo", "charlie"]) release(name);
  await becomes(charlie, "review");
});

it("goes on, and begins, while Claude has to rest", async () => {
  const runner = automatic(["alpha", "bravo", "charlie"]);
  claudeIsAt(10);
  const { planId, ids } = plan([
    ["alpha", "claude-haiku"],
    ["bravo", "helper"],
  ]);
  const [alpha, bravo] = ids as [string, string];
  runner.start(planId);
  await isAtWork("alpha");
  await isAtWork("bravo");
  claudeIsAt(95);
  await becomes(alpha, "blocked");
  expect(taskPause(world.db, task(alpha))).not.toBeNull();
  expect(status(bravo)).toBe("working");

  const later = plan([
    ["charlie", "helper"],
    ["echo", "claude-haiku"],
  ]);
  expect(runner.start(later.planId)).toMatchObject({
    ...{ ok: true, started: [later.ids[0]], queued: [later.ids[1]] },
    waitsFor: expect.stringMatching(/^paused: 95%/),
  });
  for (const name of ["bravo", "charlie"]) release(name);
  await becomes(bravo, "review");
  await becomes(later.ids[0]!, "review");
  expect(status(later.ids[1]!)).toBe("todo");
});

it("a step that rests can be given to the other company, which begins at once", async () => {
  const runner = automatic(["alpha"]);
  claudeIsAt(10);
  const { planId, ids } = plan([["alpha", "claude-haiku"]]);
  const id = ids[0]!;
  runner.start(planId);
  await isAtWork("alpha");
  claudeIsAt(95);
  await becomes(id, "blocked");
  await expect.poll(() => runner.running(), WAIT).toEqual([]);
  const seen = { agent: "claude-haiku", status: "blocked" as const, commit: null };
  expect(runner.giveTo(id, "helper", seen)).toMatchObject({ ok: true, startsAnew: true, queued: false });
  release("alpha");
  await becomes(id, "review");
});

it("its finished work waits for Claude's reviewer, and goes on by itself after the rest", async () => {
  const runner = world.runner({ agents, builder: { alpha: { "src/alpha.txt": "done\n" } } });
  claudeIsAt(95);
  const { planId, ids } = plan([["alpha", "helper"]]);
  const id = ids[0]!;
  expect(runner.start(planId)).toMatchObject({ started: [id] });
  await expect.poll(() => taskPause(world.db, task(id)), WAIT).toMatchObject({ goOnWith: { kind: "check" } });
  expect(readFileSync(join(world.root, id, "src", "alpha.txt"), "utf8")).toBe("done\n");
  goOnAnyway(world.db);
  await expect.poll(() => runner.reviewState(task(id)), WAIT).toBe("waiting_for_approval");
});

it("begins with the step that most others wait for", async () => {
  const runner = automatic(["alpha", "bravo", "charlie", "delta"]);
  runner.setAgentsAtOnce(1);
  const { planId, ids } = plan([
    ["alpha", "claude-haiku"],
    ["bravo", "claude-haiku"],
    ["charlie", "claude-haiku", [1]],
    ["delta", "claude-haiku", [2]],
  ]);
  expect(runner.start(planId)).toMatchObject({ started: [ids[1]], queued: [ids[0]] });
  await isAtWork("bravo");
  // A teammate knows who works beside it, and on which files.
  expect(teamView(world.db, task(ids[0]!)).others[0]).toMatchObject({
    ...{ step: 2, files: ["src/bravo.txt"] },
    state: "being done now, at the same time as yours",
  });
  release("bravo");
});
