/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by these tests */
// The user gives a step to another agent after the plan has started. Fake programs only.
import { saveAutoPick } from "../storage/auto-pick.ts";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { claudeAdapter } from "../agents/claude-adapter.ts";
import type { AgentRegistry } from "../agents/registry.ts";
import { ofAnotherCompany, readyRegistry } from "../agents/test-helpers.ts";
import { agentChange, type SeenTask } from "../storage/agent-change.ts";
import { goOnAnyway, recordReadings } from "../storage/allowance.ts";
import { latestTaskEvent, listEvents, type EventType } from "../storage/events.ts";
import { taskPause } from "../storage/pauses.ts";
import { blockedSecrets } from "../storage/secrets.ts";
import {
  approvedCommit,
  changeTaskStatus,
  checksPassed,
  getTask,
  insertTask,
  latestSubmission,
  listLockingTasks,
  recordApproval,
  submittedCommit,
} from "../storage/tasks.ts";
import { usageSummary } from "../storage/usage.ts";
import { refusal, REVIEWER, WAIT, World, type ReviewAction } from "./plan-test-helpers.ts";
import { blockTasksFromLastRun, type TaskRunner } from "./task-runner.ts";

const HAIKU = "claude-haiku";
const SONNET = "claude-sonnet";
const FILE = "src/alpha.txt";

let world: World;
beforeEach(() => {
  world = new World();
  // These are about a step that stays with its agent; hand-over.test.ts has the handing on.
  saveAutoPick(world.db, false);
});
afterEach(() => world.close());

const builderDoes = (...actions: ReviewAction[]) =>
  writeFileSync(world.at("builder.json"), JSON.stringify(actions));
const log = () => world.at("builds.log");
const prompts = (): string[] =>
  existsSync(log())
    ? readFileSync(log(), "utf8")
        .trim()
        .split("\n")
        .map((line) => (JSON.parse(line) as { prompt: string }).prompt)
    : [];
const works = (goal = "alpha", text = "whole\n"): ReviewAction => ({
  ...{ match: ["You are a builder", `test ${goal}`], log: log() },
  write: { [`src/${goal}.txt`]: text },
});
const wrongFile = (goal = "alpha"): ReviewAction => ({ ...works(goal), write: { "extra.txt": "no" } });
const hangs = (goal = "alpha"): ReviewAction => ({ ...works(goal), hang: true });

const task = (id: string) => getTask(world.db, id)!;
const events = (id: string, type: EventType) =>
  listEvents(world.db, { taskId: id, limit: 10_000 }).filter((event) => event.type === type);
const seen = (id: string): SeenTask => ({
  agent: task(id).assignedAgent,
  status: task(id).status,
  commit: submittedCommit(world.db, id),
});
const give = (runner: TaskRunner, id: string, agent = SONNET) => runner.giveTo(id, agent, seen(id));
const isBlocked = (id: string) => expect.poll(() => world.status(id), WAIT).toBe("blocked");
const idle = (runner: TaskRunner) => expect.poll(() => runner.running(), WAIT).toEqual([]);
const isFinished = (runner: TaskRunner, id: string) =>
  expect.poll(() => runner.reviewState(task(id)), WAIT).toBe("waiting_for_approval");
const inAnHour = () => new Date(Date.now() + 60 * 60_000).toISOString();
// The user's Claude allowance: everything waits.
const isLow = () =>
  recordReadings(world.db, { agentId: "x" }, [
    { window: "five_hour", percent: 95, rejected: false, resetsAt: inAnHour() },
  ]);
// Who really worked in each try.
const workers = (id: string) =>
  events(id, "usage_recorded")
    .map(({ agentId }) => agentId)
    .filter((agentId) => agentId !== "reviewer");

function setUp(agents?: AgentRegistry, ...actions: ReviewAction[]) {
  const runner = world.runner({ builderActions: actions, agents });
  const planId = world.plan();
  return { runner, planId, id: world.task(planId, "alpha") };
}
async function failed(agents?: AgentRegistry) {
  const setup = setUp(agents, wrongFile());
  setup.runner.start(setup.planId);
  await isBlocked(setup.id);
  await idle(setup.runner);
  return setup;
}

describe("a step that has not begun", () => {
  it("gets the new agent, which then does it in the first try", async () => {
    const { runner, planId, id } = setUp(undefined, works());
    const before = task(id);
    expect(give(runner, id)).toEqual({ ok: true, startsAnew: false });
    const { goal, allowedFiles, acceptanceTest, dependencies, role } = before;
    expect(task(id)).toMatchObject({
      ...{ goal, allowedFiles, acceptanceTest, dependencies, role },
      ...{ status: "todo", assignedAgent: SONNET, assignmentReason: "Chosen by you." },
    });
    expect(events(id, "agent_changed").map(({ payload }) => payload)).toEqual([
      { from: HAIKU, to: SONNET, status: "todo", text: "The user gave this step to Claude Sonnet." },
    ]);
    expect(events(id, "task_blocked")).toEqual([]);

    runner.start(planId);
    await isFinished(runner, id);
    expect(workers(id)).toEqual([SONNET]);
    expect(events(id, "task_started").map(({ agentId, payload }) => [agentId, payload.try])).toEqual([
      [SONNET, 1],
    ]);
  });

  it("also while it waits for another step, and nothing starts too early", async () => {
    const { runner, planId, id } = setUp(undefined, hangs(), works("beta"));
    const beta = insertTask(
      world.db,
      {
        ...{ goal: "beta", allowedFiles: ["src/beta.txt"], acceptanceTest: "test beta" },
        ...{ assignedAgent: HAIKU, dependencies: [id] },
      },
      null,
      { planId },
    ).id;
    runner.start(planId);
    expect(give(runner, beta)).toEqual({ ok: true, startsAnew: false });
    expect(world.status(beta)).toBe("todo");
  });
});

describe("a step that is blocked", () => {
  it("begins anew with the new agent, which hears what was wrong and what the user asked for", async () => {
    const { runner, id } = await failed();
    builderDoes({ ...wrongFile(), log: undefined });
    expect(runner.fix(id, "only touch alpha")).toMatchObject({ ok: true });
    await expect.poll(() => events(id, "task_blocked").length, WAIT).toBe(2);
    await idle(runner);
    const tip = world.git("rev-parse", `task/${id}-2`);

    builderDoes(works());
    expect(give(runner, id)).toEqual({ ok: true, startsAnew: true, queued: false });
    await isFinished(runner, id);
    expect(task(id)).toMatchObject({ assignedAgent: SONNET, branch: `task/${id}-3`, failedReviews: 0 });
    expect(world.git("rev-parse", `task/${id}-2`)).toBe(tip);
    expect(existsSync(join(world.root, id, "extra.txt"))).toBe(true);
    expect(existsSync(join(world.root, `${id}-3`, "extra.txt"))).toBe(false);
    expect(workers(id)).toEqual([HAIKU, HAIKU, SONNET]);
    expect(prompts().at(-1)).toMatch(/The last try did not work[\s\S]*extra\.txt/);
    expect(prompts().at(-1)).toContain("only touch alpha");
    expect(prompts().at(-1)).not.toContain("gave this step");
  });

  it("because its agent is switched off: the next one is not told that as a failure", async () => {
    const agents = await readyRegistry();
    agents.setSwitch(HAIKU, false);
    const { runner, planId, id } = setUp(agents, works());
    runner.start(planId);
    await isBlocked(id);
    await idle(runner);
    expect(give(runner, id)).toEqual({ ok: true, startsAnew: true, queued: false });
    await isFinished(runner, id);
    expect(prompts()).toHaveLength(1);
    expect(prompts()[0]).not.toContain("The last try did not work");
    expect(workers(id)).toEqual([SONNET]);
  });

  it("starts its three fix rounds again from 0", async () => {
    const { runner, id } = setUp(undefined, works());
    for (const to of ["claimed", "working", "review", "working", "blocked"] as const)
      changeTaskStatus(world.db, id, to);
    expect(task(id).failedReviews).toBe(1);
    give(runner, id);
    await isFinished(runner, id);
    expect(task(id).failedReviews).toBe(0);
    expect(events(id, "task_unblocked")[0]!.payload).toMatchObject({ failedReviewsReset: 1 });
  });

  it("a possible password in the old work: the new agent gets no output of it, and the old work is gone", async () => {
    // In parts, so that this file holds nothing that looks like a key.
    const key = ["ghp", "q8Zr2Lw9Tn4Vb7Ks3Hd6Jf1Mx5Pc0GyRtUe"].join("_");
    const { runner, planId, id } = setUp(undefined, works("alpha", `${key}\n`));
    runner.start(planId);
    await isBlocked(id);
    await idle(runner);
    const finding = blockedSecrets(world.db, task(id));
    expect(finding).not.toBeNull();
    isLow();
    builderDoes(works());
    expect(give(runner, id)).toMatchObject({ ok: true, startsAnew: true, queued: true });
    expect(blockedSecrets(world.db, task(id))).toBeNull();
    expect(runner.allowSecrets(id, finding!.id)).toEqual(refusal(/not blocked because of a key/));
    goOnAnyway(world.db);
    await isFinished(runner, id);
    expect(prompts().at(-1)).toMatch(/The last try did not work[\s\S]*nothing was committed/);
    expect(prompts().at(-1)).not.toContain(key);
  });

  it("while its new try waits for a place, it can be given on, and only the last one works", async () => {
    const { runner, id } = await failed();
    const three = world.plan();
    for (const goal of ["b", "c", "d"]) world.task(three, goal);
    builderDoes(works(), hangs("b"), hangs("c"), hangs("d"));
    const { started } = runner.start(three) as { started: string[] };
    expect(started).toHaveLength(3);
    expect(runner.retry(id)).toMatchObject({ ok: true, queued: true });
    expect(give(runner, id, "claude-opus")).toMatchObject({ ok: true, startsAnew: true, queued: true });
    expect(give(runner, id)).toMatchObject({ ok: true, startsAnew: true, queued: true });
    expect(runner.isRetryWaiting(id)).toBe(true);
    runner.stop(started[0]!);
    await isFinished(runner, id);
    expect(workers(id)).toEqual([HAIKU, SONNET]);
    expect(events(id, "task_started")).toHaveLength(2);
    expect(prompts().at(-1)).toMatch(/extra\.txt/);
  });
});

describe("a step whose agent was paused in the middle", () => {
  async function pausedHalfway(agents?: AgentRegistry) {
    const setup = setUp(agents, { ...hangs(), write: { [FILE]: "half\n" } });
    setup.runner.start(setup.planId);
    await expect.poll(() => existsSync(join(world.root, setup.id, FILE)), WAIT).toBe(true);
    isLow();
    await expect.poll(() => taskPause(world.db, task(setup.id)), WAIT).not.toBeNull();
    await idle(setup.runner);
    return setup;
  }

  it("the new agent never goes on in the old folder, and begins when the pause is over", async () => {
    const { runner, id } = await pausedHalfway();
    builderDoes(works());
    expect(give(runner, id)).toMatchObject({ startsAnew: true, queued: true, waitsFor: expect.any(String) });
    expect(taskPause(world.db, task(id))).toBeNull();
    // Its half-done work holds no files any more.
    expect(listLockingTasks(world.db, world.repo, null)).toEqual([]);
    goOnAnyway(world.db);
    await isFinished(runner, id);
    expect(task(id).branch).toBe(`task/${id}-2`);
    expect(prompts().at(-1)).not.toContain("You were paused");
    expect(readFileSync(join(world.root, id, FILE), "utf8")).toBe("half\n");
  });

  it("after a restart nothing goes on in the old folder either: Try again begins anew", async () => {
    const { runner, id } = await pausedHalfway();
    give(runner, id);
    await runner.stopRunning();
    blockTasksFromLastRun(world.db, world.root);
    const next = world.runner({ builderActions: [works()] });
    expect(task(id)).toMatchObject({ status: "blocked", assignedAgent: SONNET });
    expect(agentChange(world.db, id)).toMatchObject({ from: HAIKU, to: SONNET, hasBegun: false });
    goOnAnyway(world.db);
    expect(next.continueAll()).toMatchObject({ goingOn: [], cannot: [] });
    expect(next.check(id)).toEqual(refusal(/no work to check/));
    expect(next.retry(id)).toEqual({ ok: true, queued: false });
    await isFinished(next, id);
    expect(task(id).branch).toBe(`task/${id}-2`);
    expect(agentChange(world.db, id)).toMatchObject({ from: HAIKU, to: SONNET, hasBegun: true });
  });

  it("because its tool of another company was switched off", async () => {
    const agents = await readyRegistry([ofAnotherCompany(claudeAdapter)]);
    const { runner, id } = await pausedHalfway(agents);
    agents.setSwitch(HAIKU, false);
    builderDoes(works());
    goOnAnyway(world.db);
    await expect
      .poll(() => runner.pausedView(task(id))?.why, WAIT)
      .toMatch(/no more code is sent.*give the step to another agent, or switch it on again/);
    expect(give(runner, id)).toEqual({ ok: true, startsAnew: true, queued: false });
    await isFinished(runner, id);
    expect(workers(id).at(-1)).toBe(SONNET);
  });
});

describe("finished work that waits for the user", () => {
  it("is given up: its passed checks and its commit do not count for the new agent", async () => {
    const { runner, planId, id } = setUp(undefined, works());
    runner.start(planId);
    await isFinished(runner, id);
    const commit = submittedCommit(world.db, id)!;
    expect(checksPassed(world.db, id)).toBe(true);
    builderDoes({ ...works("alpha", "other\n"), hang: true });
    expect(give(runner, id)).toEqual({ ok: true, startsAnew: true, queued: false });
    expect(submittedCommit(world.db, id)).toBeNull();
    expect(checksPassed(world.db, id)).toBe(false);
    expect(runner.approve(id, commit)).toMatchObject({ ok: false });
    await expect.poll(() => prompts().length, WAIT).toBe(2);
    expect(prompts()[1]).toMatch(/The last try did not work[\s\S]*the user did not take/);
    // The old work stays on its branch.
    expect(world.git("rev-parse", `task/${id}`)).toBe(commit);
  });

  it("not once it is approved: it may be in the plan already", async () => {
    const { runner, planId, id } = setUp(undefined, works());
    runner.start(planId);
    await isFinished(runner, id);
    const commit = submittedCommit(world.db, id)!;
    // Approved, and the app died before it was collected.
    recordApproval(world.db, id, latestSubmission(world.db, id)!);
    expect(approvedCommit(world.db, id)).toBe(commit);
    expect(give(runner, id)).toEqual(refusal(/approved already/));
    expect(task(id).assignedAgent).toBe(HAIKU);
  });
});

describe("it is refused", () => {
  it("while an agent, the checks or the reviewer work on it", async () => {
    const { runner, planId, id } = setUp(undefined, hangs());
    runner.start(planId);
    expect(world.status(id)).toBe("claimed");
    expect(give(runner, id)).toEqual(refusal(/stop it first/));
    await expect.poll(() => world.status(id), WAIT).toBe("working");
    expect(give(runner, id)).toEqual(refusal(/stop it first/));
    runner.stop(id);
    await isBlocked(id);
    await idle(runner);

    writeFileSync(world.at("gate-waits"), "");
    builderDoes(works());
    runner.retry(id);
    await expect.poll(() => runner.reviewState(task(id)), WAIT).toBe("checking");
    expect(give(runner, id)).toEqual(refusal(/stop it first/));
    writeFileSync(world.at("reviewer.json"), JSON.stringify([{ match: REVIEWER, hang: true }]));
    rmSync(world.at("gate-waits"));
    await expect.poll(() => runner.reviewState(task(id)), WAIT).toBe("reviewing");
    expect(give(runner, id)).toEqual(refusal(/stop it first/));
    expect(events(id, "agent_changed")).toEqual([]);
    expect(task(id).assignedAgent).toBe(HAIKU);
  });

  it("for a step that is over, an unknown one, and a plan that has ended", async () => {
    const { runner, id } = setUp();
    expect(runner.giveTo("00000000-0000-0000-0000-000000000000", SONNET, seen(id))).toEqual({
      ...{ ok: false, kind: "not_found" },
    });
    changeTaskStatus(world.db, id, "cancelled");
    expect(give(runner, id)).toEqual(refusal(/is cancelled/));
    const done = world.finished();
    const [alpha] = listEvents(world.db, { type: "merged" });
    expect(done).toBeTruthy();
    expect(give(runner, alpha!.taskId!)).toEqual(refusal(/is done/));
  });

  it("for an agent that is off, unknown or the one it has", async () => {
    const agents = await readyRegistry();
    const { runner, id } = setUp(agents);
    agents.setSwitch(SONNET, false);
    expect(give(runner, id)).toEqual(refusal(/claude-sonnet cannot be used: it is switched off/));
    expect(give(runner, id, "codex")).toEqual(refusal(/not connected/));
    expect(give(runner, id, HAIKU)).toEqual(refusal(/has this agent already/));
    expect(task(id).assignedAgent).toBe(HAIKU);
    expect(events(id, "agent_changed")).toEqual([]);
  });

  it("when another window was quicker, or the step moved on since the user looked", async () => {
    const { runner, planId, id } = setUp(undefined, hangs());
    const looked = seen(id);
    expect(runner.giveTo(id, SONNET, looked)).toMatchObject({ ok: true });
    expect(runner.giveTo(id, "claude-opus", looked)).toEqual(refusal(/changed since you looked/));
    expect(task(id).assignedAgent).toBe(SONNET);
    const now = seen(id);
    runner.start(planId); // the same moment: it is claimed before anything else can happen
    expect(runner.giveTo(id, "claude-opus", now)).toEqual(refusal(/stop it first/));
    runner.stop(id);
    await isBlocked(id);
    await idle(runner);
    expect(runner.giveTo(id, "claude-opus", now)).toEqual(refusal(/changed since you looked/));
  });

  it("when the project cannot be used: then nothing is changed", async () => {
    const { runner, id } = await failed();
    world.git("checkout", "-q", "--orphan", "empty");
    expect(give(runner, id)).toMatchObject({ ok: false, kind: "refused" });
    expect(task(id).assignedAgent).toBe(HAIKU);
    expect(events(id, "agent_changed")).toEqual([]);
  });

  it("while the app closes", async () => {
    const { runner, id } = setUp();
    await runner.stopRunning();
    expect(give(runner, id)).toEqual(refusal(/shutting down/));
  });
});

it("an agent that is switched off before its try begins blocks the step again, and it can be given on", async () => {
  const agents = await readyRegistry();
  const { runner, id } = await failed(agents);
  builderDoes(works());
  give(runner, id);
  agents.setSwitch(SONNET, false); // the try begins after this
  await isBlocked(id);
  await idle(runner);
  expect(latestTaskEvent(world.db, id, "task_blocked")?.payload.reason).toMatch(
    /claude-sonnet cannot be used/,
  );
  expect(give(runner, id, "claude-opus")).toMatchObject({ ok: true, startsAnew: true });
  await isFinished(runner, id);
  expect(prompts().at(-1)).toMatch(/extra\.txt/); // still what was wrong with the work
  const { byAgent } = usageSummary(world.db, { since: "2000", until: "2999" });
  expect(byAgent.map(({ agentId }) => agentId).toSorted()).toEqual(
    [HAIKU, "claude-opus", "reviewer"].toSorted(),
  );
});
