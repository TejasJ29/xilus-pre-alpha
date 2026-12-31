/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by this test */
// A step that does not get through goes to a stronger agent by itself, at most twice. Every agent here is
// the pretend one.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readyRegistry } from "../agents/test-helpers.ts";
import type { AgentRegistry } from "../agents/registry.ts";
import { agentChange, changeAgent, CHOSEN_BY_USER, handOvers } from "../storage/agent-change.ts";
import { saveAutoPick } from "../storage/auto-pick.ts";
import { listEvents } from "../storage/events.ts";
import { getTask, latestBlockedReason, submittedCommit } from "../storage/tasks.ts";
import { blockTasksFromLastRun } from "./task-runner.ts";
import { WAIT, World } from "./plan-test-helpers.ts";

let world: World;
let agents: AgentRegistry;
let planId: string;
let id: string;
beforeEach(async () => {
  world = new World();
  agents = await readyRegistry();
  planId = world.plan();
  id = world.task(planId, "alpha"); // given to claude-haiku
});
afterEach(async () => {
  await world.close();
});

const task = () => getTask(world.db, id)!;
const agentNow = () => task().assignedAgent;
// Never passes the project's checks: its fix round leaves the file as it is.
const fails = () => ({
  agents,
  builderActions: [{ match: "alpha", write: { "src/alpha.txt": "broken\n" }, log: world.at("builds.log") }],
});
// The first agent fails; the one after it gets it right.
const solvedLater = () => ({
  agents,
  builderActions: [
    { match: "alpha", once: world.at("first"), write: { "src/alpha.txt": "broken\n" } },
    { match: "CHECK SAYS NO", once: world.at("fix"), write: {} },
    { match: "alpha", write: { "src/alpha.txt": "good\n" }, log: world.at("after.log") },
  ],
});
const isStuck = () => expect.poll(() => [task().status, handOvers(world.db, id)], WAIT);

describe("a step that does not pass", () => {
  it("goes to a stronger agent, which is told what went wrong", async () => {
    const runner = world.runner(solvedLater());
    runner.start(planId);
    await expect.poll(() => runner.reviewState(task()), WAIT).toBe("waiting_for_approval");
    expect(agentNow()).toBe("claude-sonnet");
    expect(agentChange(world.db, id)).toMatchObject({
      from: "claude-haiku",
      to: "claude-sonnet",
      why: "Handed over, because it did not pass after its fix rounds.",
    });
    expect(readFileSync(world.at("after.log"), "utf8")).toContain("CHECK SAYS NO");
  }, 90_000);

  it("is handed on twice at most, then the user is asked", async () => {
    const runner = world.runner(fails());
    runner.start(planId);
    await isStuck().toEqual(["blocked", 2]);
    await expect.poll(() => runner.running(), WAIT).toEqual([]);
    expect(agentNow()).toBe("claude-opus");
    expect(latestBlockedReason(world.db, id)).toBeTruthy();
  }, 120_000);

  it("is handed on after three real fix rounds too", async () => {
    const rounds = [1, 2, 3].map((n) => ({
      match: "CHECK SAYS NO",
      once: world.at(`round-${n}`),
      write: { "src/alpha.txt": `broken ${n}\n` },
    }));
    const runner = world.runner({
      agents,
      builderActions: [
        { match: "alpha", once: world.at("first"), write: { "src/alpha.txt": "broken\n" } },
        ...rounds,
        { match: "alpha", write: { "src/alpha.txt": "good\n" } },
      ],
    });
    runner.start(planId);
    await expect.poll(() => runner.reviewState(task()), WAIT).toBe("waiting_for_approval");
    expect([agentNow(), task().failedReviews]).toEqual(["claude-sonnet", 0]);
  }, 90_000);

  it("stays with an agent the user chose", async () => {
    world.db.prepare("UPDATE tasks SET assignment_reason = ?").run(CHOSEN_BY_USER);
    const runner = world.runner(fails());
    runner.start(planId);
    await expect.poll(() => world.status(id), WAIT).toBe("blocked");
    await expect.poll(() => runner.running(), WAIT).toEqual([]);
    expect([agentNow(), handOvers(world.db, id)]).toEqual(["claude-haiku", 0]);
  }, 60_000);

  it("stays with its agent when picking by itself is switched off", async () => {
    saveAutoPick(world.db, false);
    const runner = world.runner(fails());
    runner.start(planId);
    await expect.poll(() => world.status(id), WAIT).toBe("blocked");
    await expect.poll(() => runner.running(), WAIT).toEqual([]);
    expect([agentNow(), handOvers(world.db, id)]).toEqual(["claude-haiku", 0]);
  }, 60_000);

  it("stays where it is when there is only one agent", async () => {
    agents.setSwitch("claude-sonnet", false);
    agents.setSwitch("claude-opus", false);
    const runner = world.runner(fails());
    runner.start(planId);
    await expect.poll(() => world.status(id), WAIT).toBe("blocked");
    await expect.poll(() => runner.running(), WAIT).toEqual([]);
    expect(handOvers(world.db, id)).toBe(0);
  }, 60_000);
});

describe("an agent that is switched off", () => {
  it("has its step taken over by a stronger one when the step's turn comes", async () => {
    agents.setSwitch("claude-haiku", false);
    const runner = world.runner({ agents, builder: { alpha: { "src/alpha.txt": "good\n" } } });
    runner.start(planId);
    await expect.poll(() => runner.reviewState(task()), WAIT).toBe("waiting_for_approval");
    expect(agentNow()).toBe("claude-sonnet");
    expect(agentChange(world.db, id)?.why).toContain("could not be used");
    // It is never switched on again for this.
    expect(agents.find("claude-haiku").ok).toBe(false);
  }, 60_000);

  it("does not stop a step that is under way, and a step the user stopped is left alone", async () => {
    const runner = world.runner({ agents, builderActions: [{ match: "alpha", hang: true }] });
    runner.start(planId);
    await expect.poll(() => world.status(id), WAIT).toBe("working");
    agents.setSwitch("claude-haiku", false);
    runner.stop(id);
    await expect.poll(() => world.status(id), WAIT).toBe("blocked");
    await expect.poll(() => runner.running(), WAIT).toEqual([]);
    expect([agentNow(), handOvers(world.db, id)]).toEqual(["claude-haiku", 0]);
  }, 60_000);
});

describe("closing the app around a handing over", () => {
  it("begins the new try that was not asked for yet", async () => {
    const stuck = world.runner({ agents, builderActions: [{ match: "alpha", exit: 1 }] });
    stuck.start(planId);
    await expect.poll(() => world.status(id), WAIT).toBe("blocked");
    await stuck.stopRunning();
    // As the log is when the app dies between the change and the new try.
    const seen = { agent: "claude-haiku", status: "blocked", commit: submittedCommit(world.db, id) };
    const app = { by: "app" as const, why: "Handed over, because it did not pass." };
    expect(changeAgent(world.db, id, { to: "claude-sonnet", name: "Claude Sonnet", seen, app }).ok).toBe(
      true,
    );

    blockTasksFromLastRun(world.db, world.root);
    const runner = world.runner({ agents, builder: { alpha: { "src/alpha.txt": "good\n" } } });
    runner.resume();
    await expect.poll(() => runner.reviewState(task()), WAIT).toBe("waiting_for_approval");
    expect(agentNow()).toBe("claude-sonnet");
  }, 60_000);

  it("hands over at the start what was not handed over before", async () => {
    saveAutoPick(world.db, false);
    const first = world.runner(fails());
    first.start(planId);
    await expect.poll(() => world.status(id), WAIT).toBe("blocked");
    await first.stopRunning();
    saveAutoPick(world.db, true);
    writeFileSync(world.at("builds.log"), "");

    const runner = world.runner({ agents, builder: { alpha: { "src/alpha.txt": "good\n" } } });
    runner.resume();
    await expect.poll(() => runner.reviewState(task()), WAIT).toBe("waiting_for_approval");
    expect(agentNow()).toBe("claude-sonnet");
    expect(listEvents(world.db, { taskId: id, type: "agent_changed" })).toHaveLength(1);
    expect(existsSync(world.at("builds.log")) && readFileSync(world.at("builds.log"), "utf8")).toBe("");
  }, 90_000);
});
