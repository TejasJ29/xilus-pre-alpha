/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by this test */
// The app repairs small problems itself, a limited number of times, and leaves the user's matters to the
// user. Every agent here is the pretend one.
import { existsSync, readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readyRegistry } from "../agents/test-helpers.ts";
import { handOvers } from "../storage/agent-change.ts";
import { listEvents } from "../storage/events.ts";
import { getTask, latestBlockedReason } from "../storage/tasks.ts";
import { ruleFor } from "./reasons.ts";
import { blockTasksFromLastRun } from "./task-runner.ts";
import { REVIEWER, WAIT, World } from "./plan-test-helpers.ts";

const repair = { waitsMs: [20, 20] };
const DECIDES = "did not get through, and it will be tried again";

let world: World;
let planId: string;
let id: string;
beforeEach(() => {
  world = new World();
  planId = world.plan();
  id = world.task(planId, "alpha");
});
afterEach(async () => {
  await world.close();
});

const task = () => getTask(world.db, id)!;
const lines = (name: string) =>
  existsSync(world.at(name)) ? readFileSync(world.at(name), "utf8").trim().split("\n").filter(Boolean) : [];
const good = { match: "alpha", write: { "src/alpha.txt": "good\n" } };
const builds = () => lines("builds.log").map((line) => (JSON.parse(line) as { prompt: string }).prompt);
const crashes = (extra: object = {}) => ({ match: "alpha", exit: 1, log: world.at("builds.log"), ...extra });
const isApprovable = (runner: ReturnType<World["runner"]>) =>
  expect.poll(() => runner.reviewState(task()), WAIT).toBe("waiting_for_approval");
const isLeft = async (runner: ReturnType<World["runner"]>) => {
  await expect.poll(() => world.status(id), WAIT).toBe("blocked");
  await new Promise((r) => setTimeout(r, 300));
  await expect.poll(() => [runner.running(), runner.repairing(task())], WAIT).toEqual([[], null]);
  expect(world.status(id)).toBe("blocked");
};

describe("a step that did not get through", () => {
  it("is tried again by itself, told what went wrong", async () => {
    const actions = [crashes({ once: world.at("first") }), { ...good, log: world.at("builds.log") }];
    const runner = world.runner({ repair, builderActions: actions });
    runner.start(planId);
    await isApprovable(runner);
    expect(builds()).toHaveLength(2);
    expect(builds()[1]).toContain("did not finish cleanly");
  }, 60_000);

  it("is looked at by the Lead the second time, goes to stronger agents, and then to the user", async () => {
    const agents = await readyRegistry();
    const lead = [{ match: DECIDES, answer: "Write the file in one go." }];
    const runner = world.runner({ repair, agents, lead, builderActions: [crashes()] });
    runner.start(planId);
    await expect.poll(() => handOvers(world.db, id), WAIT).toBe(2);
    await isLeft(runner);
    // Two repairs, then each of the two stronger agents once: no endless loop.
    expect(builds()).toHaveLength(5);
    expect(builds()[2]).toContain("What the Lead advises");
    expect(builds()[2]).toContain("Write the file in one go.");
    expect(task().assignedAgent).toBe("claude-opus");
    expect(latestBlockedReason(world.db, id)).toMatch(/did not finish cleanly/);
  }, 120_000);

  it("stops after two repairs when there is nobody stronger", async () => {
    const agents = await readyRegistry();
    agents.setSwitch("claude-sonnet", false);
    agents.setSwitch("claude-opus", false);
    const runner = world.runner({ repair, agents, builderActions: [crashes()] });
    runner.start(planId);
    await expect.poll(() => builds().length, WAIT).toBe(3);
    await isLeft(runner);
    expect(builds()).toHaveLength(3);
  }, 60_000);

  it("goes on with a planned repair after a restart", async () => {
    const slow = { waitsMs: [1500] };
    const actions = [crashes({ once: world.at("first") }), { ...good, log: world.at("builds.log") }];
    const first = world.runner({ repair: slow, builderActions: actions });
    first.start(planId);
    await expect.poll(() => first.repairing(task()), WAIT).toContain("did not finish cleanly");
    await first.stopRunning();
    expect(builds()).toHaveLength(1);

    blockTasksFromLastRun(world.db, world.root);
    const next = world.runner({ repair: slow, builderActions: actions });
    next.resume();
    await isApprovable(next);
    expect(builds()).toHaveLength(2);
  }, 60_000);

  it("stays where the user stops it, also after a restart", async () => {
    const slow = { waitsMs: [30_000] };
    const first = world.runner({ repair: slow, builderActions: [crashes()] });
    first.start(planId);
    await expect.poll(() => first.repairing(task()), WAIT).not.toBeNull();
    expect(first.stop(id)).toEqual({ ok: true });
    expect(latestBlockedReason(world.db, id)).toMatch(/the user stopped/);
    await first.stopRunning();
    const next = world.runner({ repair, builderActions: [crashes()] });
    next.resume();
    await isLeft(next);
    expect(builds()).toHaveLength(1);
  }, 60_000);
});

describe("what no builder can change", () => {
  it("a reviewer without an answer: the same work is checked again, nothing is built twice", async () => {
    const reviewer = [{ match: REVIEWER, answer: "Looks good!", log: world.at("reviews.log") }];
    const actions = [{ ...good, log: world.at("builds.log") }];
    const runner = world.runner({ repair, reviewer, builderActions: actions });
    runner.start(planId);
    // Each check asks the reviewer twice: the first check and two repairs.
    await expect.poll(() => lines("reviews.log").length, WAIT).toBe(6);
    await isLeft(runner);
    expect(lines("reviews.log")).toHaveLength(6);
    expect(builds()).toHaveLength(1);
    expect(listEvents(world.db, { taskId: id, type: "task_approved" })).toEqual([]);
  }, 90_000);

  it("packages that cannot be installed: checked again twice, then the user is asked", async () => {
    const install = { command: process.execPath, args: ["-e", "process.exit(1)"] };
    const runner = world.runner({
      repair,
      gate: { command: process.execPath, args: ["check.mjs"], install },
      builderActions: [{ ...good, log: world.at("builds.log") }],
    });
    runner.start(planId);
    await expect.poll(() => listEvents(world.db, { taskId: id, type: "gate_result" }).length, WAIT).toBe(3);
    await isLeft(runner);
    expect(builds()).toHaveLength(1);
  }, 60_000);
});

describe("what is the user's", () => {
  it.each([
    ["a possible key or password", "there seems to be a real key or password in a.txt line 1"],
    ["a step the user stopped", "the user stopped the builder"],
    ["broken limits", "the builder had tools it must not have: Bash"],
    ["something still running", "the app was restarted, something may still be running"],
    ["a sign-in", "the agent is not signed in"],
    ["a switched-off agent", "the agent codex cannot be used: it is switched off"],
    ["package.json", "the project's package.json cannot be read as JSON, so no check can be added"],
    ["the project's git", "the plan's branch plan/x was changed by something else; put it back at commit y"],
    ["a restart", "the server restarted while this task was running"],
    ["something unknown", "a thing nobody has thought of"],
  ])("%s is never repaired", (_name, reason) => {
    expect(ruleFor(reason).how).toBe("user");
  });

  it.each([
    ["the builder did not finish cleanly", "rebuild"],
    ["the builder ran out of time", "rebuild"],
    ["the builder made no changes", "rebuild"],
    ["the builder changed files outside its allowed files: b.txt", "rebuild"],
    ["the work cannot be added to what the plan collected so far: both changed a", "rebuild"],
    ["the task's branch was changed by something else", "rebuild"],
    ["the reviewer gave no usable answer, twice: it ran out of time", "recheck"],
    ["the project's checks ran out of time", "recheck"],
    ["the project's packages could not be installed, so its checks could not run", "recheck"],
  ])("%s is the app's to repair", (reason, how) => {
    expect(ruleFor(reason).how).toBe(how);
  });

  it("a key in the work blocks the step and nothing is tried again", async () => {
    const key = "ghp_" + "a1B2".repeat(9);
    const runner = world.runner({
      repair,
      builderActions: [
        { match: "alpha", write: { "src/alpha.txt": `${key}\n` }, log: world.at("builds.log") },
      ],
    });
    runner.start(planId);
    await expect.poll(() => world.status(id), WAIT).toBe("blocked");
    await isLeft(runner);
    expect(builds()).toHaveLength(1);
  }, 60_000);

  it("a final check of a whole plan that could not run is run again by itself", async () => {
    const other = world.finished();
    const reviewer = [
      { match: REVIEWER, once: world.at("one"), answer: "hm" },
      { match: REVIEWER, once: world.at("two"), answer: "hm" },
      { match: REVIEWER, answer: "PASS" },
    ];
    const runner = world.runner({ repair, reviewer });
    expect(runner.final.check(other)).toEqual({ ok: true, inMain: false });
    await expect.poll(() => runner.final.view(other)!.state, WAIT).toBe("waiting_for_ok");
  }, 60_000);
});
