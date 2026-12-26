/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by these tests */
// What happens to tasks and plan checks when the user's Claude allowance runs low, and how they go on.
// Fake programs only.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  goOnAnyway,
  readAllowance,
  recordReadings,
  saveLimits,
  type WindowReading,
} from "../storage/allowance.ts";
import { replaceGitFile } from "../gate/test-helpers.ts";
import { latestTaskEvent, listEvents, saveEvent, type EventType } from "../storage/events.ts";
import { taskPause } from "../storage/pauses.ts";
import { closeProposedPlan, createPlan, markPlanProposed } from "../storage/plans.ts";
import {
  countRetries,
  getTask,
  insertTask,
  latestBlockedReason,
  listLockingTasks,
  submittedCommit,
} from "../storage/tasks.ts";
import { claudeAdapter } from "../agents/claude-adapter.ts";
import type { AgentRegistry } from "../agents/registry.ts";
import { ofAnotherCompany, readyRegistry } from "../agents/test-helpers.ts";
import { refusal, REVIEWER, WAIT, World } from "./plan-test-helpers.ts";
import { START_AFTER } from "./pausing.ts";
import { blockTasksFromLastRun, type TaskRunner } from "./task-runner.ts";

// Windows may have ended it together with the program that started it. Any other error still counts.
function endIfAlive(pid: number) {
  try {
    process.kill(pid, "SIGKILL");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ESRCH") throw err;
  }
}

function isAlive(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

let world: World;
beforeEach(() => void (world = new World()));
const startAfter = START_AFTER.ms;
afterEach(async () => {
  START_AFTER.ms = startAfter;
  const sharer = world.at("sharer.pid");
  if (existsSync(sharer)) endIfAlive(Number(readFileSync(sharer, "utf8")));
  await world.close();
});

type Action = Record<string, unknown>;
const HOUR = 60 * 60_000;
const inFuture = (ms: number) => new Date(Date.now() + ms).toISOString();

function report(percent: number | null, over: Partial<WindowReading> = {}): string {
  const reading = { window: "five_hour" as const, percent, rejected: false, resetsAt: inFuture(3 * HOUR) };
  const given = { ...reading, ...over };
  recordReadings(world.db, { agentId: "another" }, [given]);
  return given.resetsAt;
}

// The fakes read these files at the start of every run, so they can change in between.
const builderDoes = (...actions: Action[]) =>
  writeFileSync(world.at("builder.json"), JSON.stringify(actions));
const reviewerDoes = (...actions: Action[]) =>
  writeFileSync(world.at("reviewer.json"), JSON.stringify(actions.map((a) => ({ match: REVIEWER, ...a }))));
const runsIn = (file: string): { cwd: string; prompt: string }[] =>
  existsSync(world.at(file))
    ? readFileSync(world.at(file), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { cwd: string; prompt: string })
    : [];
const builds = () => runsIn("builds.log");
const reviews = () => runsIn("reviews.log");
const gates = () => {
  if (!existsSync(world.at("gates.log"))) return 0;
  return readFileSync(world.at("gates.log"), "utf8").trim().split("\n").length;
};
const events = (id: string, type: EventType) =>
  listEvents(world.db, { taskId: id, limit: 10_000 }).filter((event) => event.type === type);

const FILE = "src/alpha.txt";
const log = () => world.at("builds.log");
const reviewLog = () => world.at("reviews.log");
// The first run writes half of the work and hangs; every later one finishes it.
const halfThenWhole = () =>
  builderDoes(
    { match: "alpha", once: world.at("half"), log: log(), write: { [FILE]: "half\n" }, hang: true },
    { match: "alpha", log: log(), write: { [FILE]: "whole\n" } },
  );

const SAID = "I wrote the first half, now the second";
// The usual output of the fake builder, and one sentence of its own.
function talkingRunner(agents?: AgentRegistry): TaskRunner {
  const lines = readFileSync(join(import.meta.dirname, "..", "runner", "fixtures", "builder.jsonl"), "utf8");
  const [init, ...rest] = lines.trim().split(/\r?\n/);
  const said = JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: SAID }] } });
  const builderPrints = world.at("talks.jsonl");
  writeFileSync(builderPrints, [init, said, ...rest].join("\n"));
  return world.runner({ builderPrints, agents });
}

function setUp(agents?: AgentRegistry) {
  const runner = talkingRunner(agents);
  reviewerDoes({ log: reviewLog() });
  const planId = world.plan();
  const id = world.task(planId, "alpha");
  return { runner, planId, id };
}
const task = (id: string) => getTask(world.db, id)!;
const view = (runner: TaskRunner, id: string) => runner.pausedView(task(id));
const folder = (id: string) => join(world.root, id);
const isPaused = (id: string) => expect.poll(() => taskPause(world.db, task(id)), WAIT).not.toBeNull();
const idle = (runner: TaskRunner) => expect.poll(() => runner.running(), WAIT).toEqual([]);
const isFinished = (runner: TaskRunner, id: string) =>
  expect.poll(() => runner.reviewState(task(id)), WAIT).toBe("waiting_for_approval");

// A task whose builder wrote half of its work and was then paused.
async function pausedHalfway(agents?: AgentRegistry) {
  const setup = setUp(agents);
  halfThenWhole();
  setup.runner.start(setup.planId);
  await expect.poll(() => existsSync(join(folder(setup.id), FILE)), WAIT).toBe(true);
  // The proof of its limits comes with its first line of output.
  await expect.poll(() => events(setup.id, "agent_message").length, WAIT).toBeGreaterThan(0);
  const until = report(91);
  await isPaused(setup.id);
  await idle(setup.runner);
  return { ...setup, until };
}

describe("a builder is paused", () => {
  it("keeps its files, its locks and its try, and says why and until when", async () => {
    const { runner, planId, id, until } = await pausedHalfway();
    expect(readFileSync(join(folder(id), FILE), "utf8")).toBe("half\n");
    const time = until.slice(0, 16).replace("T", " ");
    expect(latestBlockedReason(world.db, id)).toBe(
      `paused: 91% of your 5-hour Claude allowance is used; it starts anew at ${time} UTC`,
    );
    expect(view(runner, id)).toEqual({
      ...{ window: "five_hour", percent: 91, limit: 90, until },
      ...{ goesOn: "by_itself", why: null },
    });
    expect(task(id).status).toBe("blocked");
    expect(listLockingTasks(world.db, world.repo, "another plan").map((t) => t.id)).toEqual([id]);
    // A second look: nothing is started, whatever is pressed.
    expect(runner.startReady()).toEqual([]);
    expect(runner.start(planId)).toMatchObject({ ok: false });
    expect(builds()).toHaveLength(1);
  });

  it("goes on by itself in the same folder, with its last words, and is checked as usual", async () => {
    const { runner, id } = await pausedHalfway();
    const before = latestTaskEvent(world.db, id, "task_started")!;
    expect(goOnAnyway(world.db)).toBe(true);
    await isFinished(runner, id);

    const [first, second] = builds();
    expect(builds()).toHaveLength(2);
    expect(second!.cwd).toBe(first!.cwd);
    expect(first!.prompt).not.toContain("You were paused");
    expect(second!.prompt).toContain("## You were paused");
    expect(second!.prompt).toContain("do not start over");
    expect(second!.prompt).toMatch(/Message 1:\n<<<DATA-[0-9a-f]+\n/);
    expect(second!.prompt).toContain(SAID);
    // No new try, and the same start.
    expect(countRetries(world.db, id)).toBe(0);
    expect(latestTaskEvent(world.db, id, "task_started")!.id).toBe(before.id);
    expect(events(id, "task_submitted")[0]!.payload.baseCommit).toBe(before.payload.baseCommit);
    expect(world.git("show", `task/${id}:${FILE}`)).toBe("whole");
    expect(view(runner, id)).toBeNull();
  });

  it("works when the run reports the number itself: the whole process tree is ended", async () => {
    const { runner, planId, id } = setUp();
    const child = world.at("child.pid");
    builderDoes({ match: "alpha", log: log(), child, allowance: { five_hour: 0.93 }, hang: true });
    runner.start(planId);
    await isPaused(id);
    await idle(runner);
    expect(view(runner, id)).toMatchObject({ percent: 93, goesOn: "by_itself" });
    const pid = Number(readFileSync(child, "utf8"));
    await expect
      .poll(() => {
        try {
          return process.kill(pid, 0);
        } catch {
          return false;
        }
      }, WAIT)
      .toBe(false);
  });

  it("several times in a row", async () => {
    const { runner, id } = await pausedHalfway();
    rmSync(world.at("half")); // the next run hangs too
    goOnAnyway(world.db);
    await expect.poll(() => builds().length, WAIT).toBe(2);
    report(92, { window: "seven_day" }); // below 95: nothing happens
    report(97, { window: "seven_day" });
    await isPaused(id);
    expect(view(runner, id)).toMatchObject({ window: "seven_day", percent: 97 });
    goOnAnyway(world.db);
    await isFinished(runner, id);
    expect(builds()).toHaveLength(3);
    expect(new Set(builds().map((run) => run.cwd)).size).toBe(1);
    expect(countRetries(world.db, id)).toBe(0);
  });

  it("goes on although its agent was switched off meanwhile, because it has begun", async () => {
    const agents = await readyRegistry();
    const { runner, id } = await pausedHalfway(agents);
    agents.setSwitch("claude-haiku", false);
    goOnAnyway(world.db);
    await isFinished(runner, id);
    expect(builds()).toHaveLength(2);
    expect(countRetries(world.db, id)).toBe(0);
  });

  it("does not start with an agent that was switched off before it began", async () => {
    const agents = await readyRegistry();
    const { runner, planId, id } = setUp(agents);
    builderDoes({ match: "alpha", log: log(), write: { [FILE]: "whole\n" } });
    runner.start(planId);
    report(91); // before the job really begins
    await isPaused(id);
    await idle(runner);
    agents.setSwitch("claude-haiku", false);
    goOnAnyway(world.db);
    await expect
      .poll(() => view(runner, id), WAIT)
      .toMatchObject({
        goesOn: "on_continue",
        why: "the agent claude-haiku cannot be used: it is switched off",
      });
    expect(builds()).toEqual([]);
  });

  it("waits when the user has taken its tool of another company back, and goes on after a new yes", async () => {
    const agents = await readyRegistry([ofAnotherCompany(claudeAdapter)]);
    const { runner, id } = await pausedHalfway(agents);
    agents.setSwitch("claude", false);
    goOnAnyway(world.db);
    await expect
      .poll(() => view(runner, id), WAIT)
      .toMatchObject({ goesOn: "on_continue", why: expect.stringMatching(/no more code is sent/) });
    expect(runner.continueAll()).toMatchObject({ goingOn: [], cannot: [{ id }] });
    expect(builds()).toHaveLength(1);
    expect(readFileSync(join(folder(id), FILE), "utf8")).toBe("half\n");

    agents.setSwitch("claude", true);
    expect(runner.continueAll()).toMatchObject({ goingOn: [id], cannot: [] });
    await isFinished(runner, id);
    expect(countRetries(world.db, id)).toBe(0);
  });

  it("before it has a folder: it starts like new", async () => {
    const { runner, planId, id } = setUp();
    builderDoes({ match: "alpha", log: log(), write: { [FILE]: "whole\n" } });
    expect(runner.start(planId)).toMatchObject({ started: [id] });
    report(91); // before the job really begins
    await isPaused(id);
    expect(existsSync(folder(id))).toBe(false);
    goOnAnyway(world.db);
    await isFinished(runner, id);
    expect(builds()).toHaveLength(1);
    expect(builds()[0]!.prompt).not.toContain("You were paused");
    expect(events(id, "task_started")[0]!.payload.try).toBe(1);
  });

  it("goes on with the skills its try started with, without a new pick", async () => {
    const { runner } = setUp();
    halfThenWhole();
    const { db } = world;
    const plan = createPlan(db, { goal: "g", projectDir: world.repo, model: "opus", template: "web-dev" });
    markPlanProposed(db, plan.id, []);
    closeProposedPlan(db, plan.id, 1, "approved");
    const input = { goal: "alpha", allowedFiles: [FILE], acceptanceTest: "x", role: "frontend" };
    const { id } = insertTask(db, { ...input, assignedAgent: "claude-haiku" }, null, { planId: plan.id });
    runner.start(plan.id);
    await expect.poll(() => events(id, "agent_message").length, WAIT).toBeGreaterThan(0);
    report(91);
    await isPaused(id);
    goOnAnyway(db);
    await isFinished(runner, id);
    const advice = builds().map(({ prompt }) =>
      /## Advice[^]*?(?=\n## The task)/.exec(prompt)?.[0].replace(/DATA-[0-9a-f]+/g, "DATA"),
    );
    expect(advice[0]).toBeTruthy();
    expect(advice[1]).toBe(advice[0]);
    expect(events(id, "task_started")).toHaveLength(1);
  });
});

describe("Claude refuses in the middle of a run", () => {
  const refusedRun = { log: "", allowance: { five_hour: 1, status: "rejected" }, exit: 1 };

  it("a builder counts as paused, and is not started again and again", async () => {
    const { runner, planId, id } = setUp();
    saveLimits(world.db, { five_hour: null, seven_day: null });
    builderDoes({ ...refusedRun, match: "alpha", log: log() });
    runner.start(planId);
    await isPaused(id);
    expect(latestBlockedReason(world.db, id)).toMatch(
      /^paused: Claude refused to go on, because your 5-hour/,
    );
    // Another model is allowed now: that is not enough. Only a press on "go on anyway" is.
    report(50);
    await new Promise((r) => setTimeout(r, 200));
    expect(builds()).toHaveLength(1);
    report(100, { rejected: true });
    goOnAnyway(world.db);
    await expect.poll(() => builds().length, WAIT).toBe(2);
    await isPaused(id);
    await new Promise((r) => setTimeout(r, 300));
    expect(builds()).toHaveLength(2);
    expect(view(runner, id)).toMatchObject({ goesOn: "by_itself" });
  });

  // The clock of this computer is fast, or Claude starts the new window a moment late.
  it("just after the reset: paused too, with everything that waits, and nothing is burnt", async () => {
    const { runner, planId } = setUp();
    const ids = [
      ...world.db
        .prepare("SELECT id FROM tasks")
        .all()
        .map((row) => String(row.id)),
    ];
    for (const name of ["beta", "gamma", "delta", "epsilon"]) ids.push(world.task(planId, name));
    const late = { log: log(), allowance: { five_hour: 1, status: "rejected", resetsIn: -5 }, exit: 1 };
    builderDoes({ ...late, match: "" });
    runner.start(planId);
    await expect.poll(() => builds().length, WAIT).toBeGreaterThan(0);
    await idle(runner);
    await new Promise((r) => setTimeout(r, 300));
    expect(builds().length).toBeLessThanOrEqual(3);
    const blocked = ids.filter((id) => task(id).status === "blocked");
    expect(blocked.length).toBeGreaterThan(0);
    expect(blocked.every((id) => taskPause(world.db, task(id)) !== null)).toBe(true);
    expect(ids.filter((id) => task(id).status === "todo")).toHaveLength(ids.length - blocked.length);
  });

  it("a reviewer just after the reset is asked once", async () => {
    const { runner, planId, id } = setUp();
    builderDoes({ match: "alpha", log: log(), write: { [FILE]: "whole\n" } });
    reviewerDoes({
      ...refusedRun,
      allowance: { status: "rejected", five_hour: 1, resetsIn: -5 },
      log: reviewLog(),
    });
    runner.start(planId);
    await isPaused(id);
    expect(reviews()).toHaveLength(1);
  });

  it("the log says that the app stopped the builder for a pause, not the user", async () => {
    const { id } = await pausedHalfway();
    const stops = events(id, "error").filter((e) => e.payload.kind === "stopped");
    expect(stops.map((e) => e.payload.reason)).toEqual([expect.stringMatching(/^paused: 91%/)]);
  });

  it("the user's own stop stays what it is", async () => {
    const { runner, planId, id } = setUp();
    const beta = world.task(planId, "beta");
    const hang = { log: log(), hang: true };
    builderDoes({ ...hang, match: "alpha" }, { ...hang, match: "beta" });
    runner.start(planId);
    await expect.poll(() => builds().length, WAIT).toBe(2);
    expect(runner.stop(id)).toEqual({ ok: true });
    report(91);
    await isPaused(beta);
    await idle(runner);
    expect(taskPause(world.db, task(id))).toBeNull();
    expect(latestBlockedReason(world.db, id)).toBe("the user stopped the builder");
  });

  // `tools`: what the agent says it has; without it, it never says so.
  async function pausedWithTools(tools: string[] | null) {
    const init = { type: "system", subtype: "init", tools, mcp_servers: [] };
    const used = { type: "tool_use", id: "t1", name: "Write", input: { file_path: "x" } };
    const lines = [...(tools ? [init] : []), { type: "assistant", message: { content: [used] } }];
    const builderPrints = world.at("prints.jsonl");
    writeFileSync(builderPrints, lines.map((line) => JSON.stringify(line)).join("\n"));
    const runner = world.runner({ builderPrints });
    builderDoes({ match: "alpha", log: log(), hang: true });
    const planId = world.plan();
    const id = world.task(planId, "alpha");
    runner.start(planId);
    await expect.poll(() => events(id, "tool_called").length, WAIT).toBe(1);
    report(91);
    await expect.poll(() => task(id).status, WAIT).toBe("blocked");
    await idle(runner);
    return { runner, id };
  }

  it("an agent with tools it must not have never goes on", async () => {
    const { id } = await pausedWithTools(["Write", "Bash"]);
    expect(taskPause(world.db, task(id))).toBeNull();
    expect(latestBlockedReason(world.db, id)).toMatch(/tools it must not have: Bash/);
  });

  it("nobody goes on with the files of an agent that did not prove its limits", async () => {
    const { runner, id } = await pausedWithTools(null);
    expect(view(runner, id)).toMatchObject({
      goesOn: "try_again",
      why: expect.stringMatching(/before it proved its limits/) as unknown,
    });
    goOnAnyway(world.db);
    await new Promise((r) => setTimeout(r, 200));
    expect(builds()).toHaveLength(1);
  });

  it("a reviewer is not asked twice, and the round is not counted", async () => {
    const { runner, planId, id } = setUp();
    builderDoes({ match: "alpha", log: log(), write: { [FILE]: "whole\n" } });
    reviewerDoes({ ...refusedRun, once: world.at("refused"), log: reviewLog() }, { log: reviewLog() });
    runner.start(planId);
    await isPaused(id);
    expect(reviews()).toHaveLength(1);
    expect(task(id).failedReviews).toBe(0);
    goOnAnyway(world.db);
    await isFinished(runner, id);
    expect(builds()).toHaveLength(1);
    expect(reviews()).toHaveLength(2);
  });
});

it("a reviewer that is refused at its second try did not answer badly twice", async () => {
  const { runner, planId, id } = setUp();
  builderDoes({ match: "alpha", log: log(), write: { [FILE]: "whole\n" } });
  const refused = { allowance: { five_hour: 1, status: "rejected" }, exit: 1 };
  reviewerDoes({ once: world.at("first"), log: reviewLog(), answer: "hm" }, { ...refused, log: reviewLog() });
  runner.start(planId);
  await isPaused(id);
  expect(reviews()).toHaveLength(2);
  expect(view(runner, id)).toMatchObject({ goesOn: "by_itself" });
});

describe("work that was handed in", () => {
  const works = () => builderDoes({ match: "alpha", log: log(), write: { [FILE]: "whole\n" } });

  it("a reviewer that reports a full window itself may finish, and its PASS counts", async () => {
    const { runner, planId, id } = setUp();
    works();
    reviewerDoes({ log: reviewLog(), allowance: { five_hour: 0.93 } });
    runner.start(planId);
    await isFinished(runner, id);
    // Deciding is not paused, and neither is reading.
    const commit = submittedCommit(world.db, id)!;
    expect(runner.sendBack(id, commit, "change it")).toMatchObject(refusal(/^paused: 93% of your 5-hour/));
    expect(runner.check(id)).toMatchObject({ ok: false, pausedUntil: expect.any(String) as unknown });
    expect(runner.difference(id)).toMatchObject({ ok: true });
    expect(runner.approve(id, commit)).toMatchObject({ ok: true });
  });

  it("waits for its reviewer: the project's checks go on, no reviewer starts, nothing is counted", async () => {
    const { runner, planId, id } = setUp();
    works();
    writeFileSync(world.at("gate-waits"), "");
    runner.start(planId);
    await expect.poll(gates, WAIT).toBe(1);
    report(91);
    await new Promise((r) => setTimeout(r, 100));
    expect(task(id).status).toBe("review"); // the checks were not stopped
    rmSync(world.at("gate-waits"));
    await isPaused(id);
    await idle(runner);
    expect(events(id, "gate_result")[0]!.payload.passed).toBe(true);
    expect([reviews().length, task(id).failedReviews]).toEqual([0, 0]);
    expect(events(id, "review_result")).toEqual([]);
    goOnAnyway(world.db);
    await isFinished(runner, id);
    expect([builds().length, reviews().length, gates()]).toEqual([1, 1, 2]);
  });

  it("a fix round that could not start keeps its findings and is counted once", async () => {
    const { runner, planId, id } = setUp();
    builderDoes(
      { match: ["alpha", "Fix round 1"], log: log(), write: { [FILE]: "whole\n" } },
      { match: "alpha", log: log(), write: { [FILE]: "broken\n" } },
    );
    writeFileSync(world.at("gate-waits"), "");
    runner.start(planId);
    await expect.poll(gates, WAIT).toBe(1);
    report(91);
    rmSync(world.at("gate-waits"));
    await isPaused(id);
    expect(task(id).failedReviews).toBe(1);
    expect(taskPause(world.db, task(id))!.goOnWith).toMatchObject({ kind: "fix", round: 1, from: "checks" });
    goOnAnyway(world.db);
    await isFinished(runner, id);
    expect(builds()).toHaveLength(2);
    expect(builds()[1]!.prompt).toContain("CHECK SAYS NO");
    expect(task(id).failedReviews).toBe(1);
    expect(countRetries(world.db, id)).toBe(0);
  });

  it("a pause in the middle of the user's fix round goes on with the user's note", async () => {
    const { runner, planId, id } = setUp();
    works();
    runner.start(planId);
    await isFinished(runner, id);
    await idle(runner);
    halfThenWhole();
    builderDoes(
      { match: "alpha", once: world.at("half"), log: log(), write: { [FILE]: "half\n" }, hang: true },
      { match: "alpha", log: log(), write: { [FILE]: "better\n" } },
    );
    expect(runner.sendBack(id, submittedCommit(world.db, id)!, "make it better")).toEqual({ ok: true });
    await expect.poll(() => builds().length, WAIT).toBe(2);
    report(91);
    await isPaused(id);
    // Still the work the user looked at; the new one is not handed in.
    expect(submittedCommit(world.db, id)).not.toBeNull();
    goOnAnyway(world.db);
    await isFinished(runner, id);
    const last = builds()[2]!.prompt;
    expect(last).toContain("make it better");
    expect(last).toContain("## You were paused\nYou were already working on this correction");
    expect(world.git("show", `task/${id}:${FILE}`)).toBe("better");
  });
});

describe("the end of a pause", () => {
  it("comes by itself at the time Claude gave, also for what was pressed meanwhile", async () => {
    START_AFTER.ms = 300;
    const { runner, planId, id } = setUp();
    builderDoes({ match: "alpha", log: log(), write: { [FILE]: "whole\n" } });
    const until = report(91, { resetsAt: inFuture(1500) });
    const answer = runner.start(planId);
    expect(answer).toMatchObject({ ok: true, started: [], queued: [id], pausedUntil: until });
    expect(answer).toMatchObject({ waitsFor: expect.stringMatching(/^paused: 91%/) as unknown });
    expect(runner.start(planId)).toMatchObject({ ...refusal(/^paused: 91%/), pausedUntil: until });
    await new Promise((r) => setTimeout(r, 200));
    expect(task(id).status).toBe("todo");
    await isFinished(runner, id);
    expect(Date.now()).toBeGreaterThanOrEqual(Date.parse(until));
  });

  it("does not come with a number just below the limit, but go on anyway works then", async () => {
    const { runner, id } = await pausedHalfway();
    report(89);
    await new Promise((r) => setTimeout(r, 200));
    expect(builds()).toHaveLength(1);
    expect(view(runner, id)).toMatchObject({ percent: 91, goesOn: "by_itself" });
    expect(readAllowance(world.db).pause).toMatchObject({ percent: 91 }); // the page says the same
    expect(runner.continueAll()).toMatchObject(refusal(/^paused: 91%/));
    expect(goOnAnyway(world.db)).toBe(true);
    await isFinished(runner, id);
  });

  it("comes with a higher limit", async () => {
    const { runner, id } = await pausedHalfway();
    saveLimits(world.db, { five_hour: 95, seven_day: 95 });
    await isFinished(runner, id);
  });

  it("Continue is refused before it, with the reason and the time", async () => {
    const { runner, until } = await pausedHalfway();
    expect(runner.continueAll()).toMatchObject({ ...refusal(/^paused: 91%/), pausedUntil: until });
    expect(builds()).toHaveLength(1);
  });
});

describe("what the user can do with a paused task", () => {
  it("Stop makes it an ordinary blocked task that does not go on", async () => {
    const { runner, id } = await pausedHalfway();
    expect(runner.stop(id)).toEqual({ ok: true });
    expect(view(runner, id)).toBeNull();
    expect(latestBlockedReason(world.db, id)).toBe("the user stopped the task while it was paused");
    expect(listLockingTasks(world.db, world.repo, null)).toEqual([]);
    goOnAnyway(world.db);
    expect(runner.continueAll()).toMatchObject({ goingOn: [] });
    await new Promise((r) => setTimeout(r, 200));
    expect(builds()).toHaveLength(1);
    expect(runner.retry(id)).toEqual({ ok: true, queued: false });
    await isFinished(runner, id);
  });

  it("Cancel ends it and removes its folder", async () => {
    const { runner, id } = await pausedHalfway();
    expect(await runner.cancel(id)).toEqual({ ok: true, folderLeftBehind: false });
    expect(existsSync(folder(id))).toBe(false);
    goOnAnyway(world.db);
    await new Promise((r) => setTimeout(r, 100));
    expect(task(id).status).toBe("cancelled");
  });

  it("Try again builds it anew in a new folder when the pause is over", async () => {
    const { runner, id, until } = await pausedHalfway();
    expect(runner.retry(id)).toMatchObject({ ok: true, queued: true, pausedUntil: until });
    expect(view(runner, id)).toMatchObject({ goesOn: "by_itself" });
    goOnAnyway(world.db);
    await isFinished(runner, id);
    expect(builds()[1]!.cwd).toBe(`${builds()[0]!.cwd}-2`);
    expect(builds()[1]!.prompt).not.toContain("You were paused");
    expect(countRetries(world.db, id)).toBe(1);
  });
});

describe("a folder that is not safe to go on in", () => {
  it.each([
    ["a changed .git file", (at: string) => replaceGitFile(at, "gitdir: /elsewhere\n"), /\.git file/],
    ["a repository inside it", (at: string) => mkdirSync(join(at, "src", ".git")), /git repository inside/],
    ["no folder", (at: string) => rmSync(at, { recursive: true }), /\.git file was removed/],
  ])("%s: needs Try again, and says so", async (_, spoil, why) => {
    const { runner, id } = await pausedHalfway();
    spoil(folder(id));
    goOnAnyway(world.db);
    await expect.poll(() => view(runner, id)?.goesOn, WAIT).toBe("try_again");
    expect(view(runner, id)!.why).toMatch(why);
    expect(view(runner, id)!.why).toMatch(/press Try again/);
    const answer = runner.continueAll();
    expect(answer).toMatchObject({ goingOn: [], cannot: [{ id, kind: "task" }] });
    expect(builds()).toHaveLength(1);
    expect(runner.retry(id)).toMatchObject({ ok: true });
    await isFinished(runner, id);
  });

  it("a branch that something moved", async () => {
    const { runner, id } = await pausedHalfway();
    const other = world.git("commit-tree", "-m", "something else", "HEAD^{tree}");
    world.git("update-ref", `refs/heads/task/${id}`, other);
    goOnAnyway(world.db);
    await expect.poll(() => view(runner, id)?.why, WAIT).toMatch(/branch was changed by something else/);
    expect(builds()).toHaveLength(1);
  });

  it("something may still run there: nothing is started, and Cancel keeps the folder", async () => {
    const { runner, id } = await pausedHalfway();
    saveEvent(world.db, { type: "gate_result", taskId: id, payload: { mayStillRun: true } });
    expect(view(runner, id)).toMatchObject({ goesOn: "try_again" });
    goOnAnyway(world.db);
    await new Promise((r) => setTimeout(r, 200));
    expect(builds()).toHaveLength(1);
    expect(await runner.cancel(id)).toEqual({ ok: true, folderLeftBehind: true });
  });

  // It holds the builder's output open, so nobody can say that everything has ended.
  it("a program that outlives a builder that ended by itself", async () => {
    const { runner, planId, id } = setUp();
    const sharer = world.at("sharer.pid");
    builderDoes({ match: "alpha", log: log(), sharer, exit: 1 });
    runner.start(planId);
    await expect.poll(() => events(id, "usage_recorded").length, WAIT).toBeGreaterThan(0);
    await new Promise((r) => setTimeout(r, 500)); // well after the exit, before the app gives up on its output
    report(100, { rejected: true });
    await isPaused(id);
    const pid = Number(readFileSync(sharer, "utf8"));
    expect(isAlive(pid)).toBe(true);
    await idle(runner);
    expect(view(runner, id)).toMatchObject({ goesOn: "try_again" });
    goOnAnyway(world.db);
    await new Promise((r) => setTimeout(r, 200));
    expect(builds()).toHaveLength(1);
  });

  // In a process group of its own, so on Linux and macOS it outlives the stop. Windows goes by who
  // started it, and ends it with the builder: then nothing is left, and the folder is safe.
  it("a program that the builder started, when the pause stops the builder", async () => {
    const isWindows = process.platform === "win32";
    const { runner, planId, id } = setUp();
    const sharer = world.at("sharer.pid");
    const refused = { allowance: { five_hour: 1, status: "rejected" }, hang: true };
    builderDoes(
      { match: "alpha", once: world.at("first"), log: log(), sharer, ...refused },
      { match: "alpha", log: log(), write: { [FILE]: "whole\n" } },
    );
    runner.start(planId);
    await isPaused(id);
    const pid = Number(readFileSync(sharer, "utf8"));
    await expect.poll(() => isAlive(pid), WAIT).toBe(!isWindows);
    await idle(runner);
    expect(view(runner, id)).toMatchObject({ goesOn: isWindows ? "by_itself" : "try_again" });
    goOnAnyway(world.db);
    if (isWindows) await isFinished(runner, id);
    else await new Promise((r) => setTimeout(r, 200));
    expect(builds()).toHaveLength(isWindows ? 2 : 1);
  });
});

describe("after a restart of the app", () => {
  // The same database and folders, as the next run of the app sees them.
  function restart(): TaskRunner {
    const next = talkingRunner();
    reviewerDoes({ log: reviewLog() });
    builderDoes({ match: "alpha", log: log(), write: { [FILE]: "whole\n" } });
    blockTasksFromLastRun(world.db, world.root);
    return next;
  }

  it("a paused builder is still paused, waits for Continue, and then goes on", async () => {
    const { runner, id } = await pausedHalfway();
    await runner.stopRunning();
    const next = restart();
    expect(view(next, id)).toMatchObject({ percent: 91, goesOn: "on_continue", why: null });
    goOnAnyway(world.db);
    await new Promise((r) => setTimeout(r, 200));
    expect(builds()).toHaveLength(1); // not by itself
    expect(next.continueAll()).toEqual({ ok: true, goingOn: [id], plans: [], cannot: [] });
    await isFinished(next, id);
    expect(builds()[1]!.cwd).toBe(builds()[0]!.cwd);
  });

  it("work that waited for its reviewer is not turned into something else", async () => {
    const { runner, planId, id } = setUp();
    builderDoes({ match: "alpha", log: log(), write: { [FILE]: "whole\n" } });
    writeFileSync(world.at("gate-waits"), "");
    runner.start(planId);
    await expect.poll(gates, WAIT).toBe(1);
    report(91);
    rmSync(world.at("gate-waits"));
    await isPaused(id);
    await runner.stopRunning();
    const next = restart();
    expect(events(id, "error").filter((e) => e.payload.kind === "checks_interrupted")).toEqual([]);
    expect(view(next, id)).toMatchObject({ goesOn: "on_continue" });
    goOnAnyway(world.db);
    expect(next.continueAll()).toMatchObject({ goingOn: [id], cannot: [] });
    await isFinished(next, id);
    expect(builds()).toHaveLength(1);
  });

  it("closing the app while it is pausing leaves a paused task", async () => {
    const { runner, planId, id } = setUp();
    halfThenWhole();
    runner.start(planId);
    await expect.poll(() => events(id, "agent_message").length, WAIT).toBeGreaterThan(0);
    report(91);
    await runner.stopRunning(); // before the app could act on the number
    const next = restart();
    expect(view(next, id)).toMatchObject({ goesOn: "on_continue" });
  });

  it("the app died while a paused task was going on: nobody knows if its agent still works", async () => {
    const { runner, id } = await pausedHalfway();
    rmSync(world.at("half"));
    goOnAnyway(world.db);
    await expect.poll(() => builds().length, WAIT).toBe(2);
    // As the log is then: 'working', with nobody who follows it.
    expect(task(id).status).toBe("working");
    const next = restart();
    expect(view(next, id)).toBeNull();
    expect(next.continueAll()).toMatchObject({ goingOn: [], cannot: [] });
    expect(getTask(world.db, id)).toMatchObject({ status: "blocked", statusBeforeBlock: "working" });
    expect(builds()).toHaveLength(2);
    await runner.stopRunning();
  });
});

describe("a plan's checks", () => {
  const planEvents = (planId: string, type: EventType) => world.events(planId, type);

  // Its hard checks ran, and then the reviewer could not start.
  async function pausedCheck() {
    const planId = world.finished();
    const runner = world.runner();
    reviewerDoes({ log: reviewLog() });
    writeFileSync(world.at("gate-waits"), "");
    const before = gates();
    expect(runner.final.check(planId)).toMatchObject({ ok: true });
    await expect.poll(gates, WAIT).toBe(before + 1);
    report(91);
    rmSync(world.at("gate-waits"));
    await expect.poll(() => runner.final.view(planId)?.paused, WAIT).toBeTruthy();
    await idle(runner);
    return { planId, runner };
  }

  it("wait without a pass or a failure, and run again by themselves", async () => {
    const { planId, runner } = await pausedCheck();
    expect(runner.final.view(planId)).toMatchObject({
      state: "needs_check",
      reason: expect.stringMatching(/^paused: 91%/) as unknown,
      paused: { window: "five_hour", percent: 91, goesOn: "by_itself" },
    });
    expect(planEvents(planId, "plan_check_failed")).toEqual([]);
    expect(reviews()).toEqual([]);
    expect(world.candidateRefs()).toBe("");
    expect(runner.final.check(planId)).toMatchObject(refusal(/^paused/));
    goOnAnyway(world.db);
    await expect.poll(() => runner.final.view(planId)!.state, WAIT).toBe("waiting_for_ok");
    expect(runner.final.view(planId)!.paused).toBeNull();
    report(99); // merging uses no allowance
    const { candidate } = runner.final.view(planId)!;
    expect(runner.final.merge(planId, candidate!)).toMatchObject({ ok: true });
  });

  it("say why they could not go on", async () => {
    const { planId, runner } = await pausedCheck();
    const tree = world.git("commit-tree", "-m", "something else", "HEAD^{tree}");
    world.git("update-ref", `refs/heads/plan/${planId}`, tree);
    goOnAnyway(world.db);
    await expect
      .poll(() => runner.final.view(planId)!.reason, WAIT)
      .toMatch(/^the checks could not go on after the pause: ./);
    expect(runner.final.view(planId)!.paused).toMatchObject({
      goesOn: "on_continue",
      why: expect.any(String) as unknown,
    });
  });

  it("wait for Continue after a restart", async () => {
    const { planId, runner } = await pausedCheck();
    await runner.stopRunning();
    const next = world.runner();
    next.final.recover();
    expect(next.final.view(planId)!.paused).toMatchObject({ goesOn: "on_continue" });
    goOnAnyway(world.db);
    await new Promise((r) => setTimeout(r, 100));
    expect(next.final.view(planId)!.state).toBe("needs_check");
    expect(next.continueAll()).toEqual({ ok: true, goingOn: [], plans: [planId], cannot: [] });
    await expect.poll(() => next.final.view(planId)!.state, WAIT).toBe("waiting_for_ok");
  });

  it("do not go on after the user's Stop", async () => {
    const { planId, runner } = await pausedCheck();
    expect(runner.final.stopCheck(planId)).toEqual({ ok: true });
    expect(runner.final.view(planId)).toMatchObject({ state: "failed", paused: null });
    goOnAnyway(world.db);
    await new Promise((r) => setTimeout(r, 100));
    expect(runner.final.view(planId)).toMatchObject({ state: "failed" });
  });
});
