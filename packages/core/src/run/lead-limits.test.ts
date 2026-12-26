/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by these tests */
// What the Lead may not decide, and what must never happen to finished work because the Lead looks at it:
// be blocked, stand still, or be accepted when only the user may. The agents are fake-claude.mjs.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultCheckCommand } from "../gate/run-checks.ts";
import { goOnAnyway, recordReadings } from "../storage/allowance.ts";
import { saveApprovalMode } from "../storage/approval-mode.ts";
import {
  approvedBy,
  getTask,
  insertTask,
  latestBlockedReason,
  submittedCheckFiles,
  submittedCommit,
} from "../storage/tasks.ts";
import { leadDecision } from "../team/lead-decision.ts";
import { commitAll, World, type ReviewAction } from "./plan-test-helpers.ts";
import { blockTasksFromLastRun, type TaskRunner } from "./task-runner.ts";

const DECIDES = "You decide, in place of the user";
// Several whole rounds of agents and checks run in one test.
const LONG = { timeout: 30_000 };

let world: World;
beforeEach(() => {
  world = new World();
});
afterEach(() => world.close());

const runs = (name: string): number =>
  existsSync(world.at(name)) ? readFileSync(world.at(name), "utf8").trim().split("\n").length : 0;
const builds = (more: ReviewAction = {}): ReviewAction => ({
  match: "You are a builder",
  write: { "src/alpha.txt": "alpha\n" },
  log: world.at("builder"),
  ...more,
});
const leadSays = (answer: string, more: ReviewAction = {}): ReviewAction => ({
  ...{ match: DECIDES, answer, log: world.at("lead") },
  ...more,
});
const state = (runner: TaskRunner, id: string) =>
  runner.reviewState({ id, status: world.status(id)! }) ?? world.status(id);
const reaches = (runner: TaskRunner, id: string, wanted: string) =>
  expect.poll(() => state(runner, id), LONG).toBe(wanted);
const idle = (runner: TaskRunner) => expect.poll(runner.running, LONG).toEqual([]);

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const approveByUser = (runner: TaskRunner, id: string) => {
  expect(runner.approve(id, submittedCommit(world.db, id)!)).toMatchObject({ ok: true });
  expect(approvedBy(world.db, id)).toBe("user");
};

describe("what only the user accepts, whatever the Lead says", () => {
  const long = Array.from({ length: 4000 }, (_, n) => `line ${n} ${"x".repeat(60)}\n`).join("");
  it.each<[string, Record<string, string>, RegExp]>([
    [
      "the check command itself was changed",
      { "package.json": JSON.stringify({ scripts: { check: "echo ok" } }) },
      /decide what the checks do \(package\.json\)[^]*It is fine/,
    ],
    [
      "a script that the check command names was changed",
      { "check.mjs": "console.log('ok');\n" },
      /decide what the checks do \(check\.mjs\)[^]*It is fine/,
    ],
    ["the difference did not fit", { "src/alpha.txt": long }, /not shown all of it[^]*It is fine/],
    [
      "a line was not shown because it is no text",
      { "src/alpha.txt": `alpha /* ${"\0".repeat(20)} */\n` },
      /not shown all of it[^]*It is fine/,
    ],
    [
      "it brings in a character that turns the text around",
      { "src/alpha.txt": "if (user\u202e admin) {}\n" },
      /brings in characters that a screen does not show \(<U\+202E>\)[^]*It is fine/,
    ],
    [
      "a byte order mark that is not at the start of the file",
      { "src/alpha.txt": "one\nt\ufeffwo\n" },
      /brings in characters that a screen does not show \(<U\+FEFF>\)/,
    ],
  ])(
    "%s",
    async (_, write, why) => {
      const planId = world.plan();
      const id = world.task(planId, "alpha", ["src/alpha.txt", "package.json", "check.mjs"]);
      const runner = world.runner({
        builderActions: [builds({ write })],
        lead: [leadSays("APPROVE\nIt is fine.")],
      });
      runner.start(planId);
      await idle(runner);
      expect(state(runner, id)).toBe("waiting_for_approval");
      expect(leadDecision(world.db, id)).toMatchObject({ decision: "ask" });
      expect(leadDecision(world.db, id)?.text).toMatch(why);
      approveByUser(runner, id);
    },
    40_000,
  );

  it("but the Lead may accept a file that begins with a byte order mark, as many on Windows do", async () => {
    const id = world.task(world.plan(), "alpha");
    const runner = world.runner({
      builderActions: [builds({ write: { "src/alpha.txt": "\ufeffalpha\r\n" } })],
      lead: [leadSays("APPROVE\nIt is fine.")],
    });
    runner.start(getTask(world.db, id)!.planId!);
    await reaches(runner, id, "done");
    expect(approvedBy(world.db, id)).toBe("lead");
  }, 40_000);

  it("the user is warned about a script that the check command names", async () => {
    const planId = world.plan();
    const id = world.task(planId, "alpha", ["src/alpha.txt", "check.mjs"]);
    const runner = world.runner({ builderActions: [builds({ write: { "check.mjs": "//\n" } })] });
    runner.start(planId);
    await reaches(runner, id, "waiting_for_approval");
    expect(submittedCheckFiles(world.db, id)).toEqual(["check.mjs"]);
  }, 40_000);

  it("a script that only the check of a workspace names, up to the final OK, with the real npm", async () => {
    const file = "packages/web/tools/check.mjs";
    commitAll(world.repo, {
      "package.json": JSON.stringify({
        workspaces: ["packages/*"],
        scripts: { check: "npm run check -w packages/web" },
      }),
      "packages/web/package.json": JSON.stringify({
        ...{ name: "web", version: "1.0.0" },
        scripts: { check: "node tools/check.mjs" },
      }),
      [file]: "process.exitCode = 1;\n",
    });
    const planId = world.plan();
    const id = world.task(planId, "alpha", [file]);
    const runner = world.runner({
      gate: { ...defaultCheckCommand(), install: false },
      builderActions: [builds({ write: { [file]: "console.log('ok');\n" } })],
      lead: [leadSays("APPROVE\nIt is fine.")],
    });
    runner.start(planId);
    await idle(runner);
    expect(state(runner, id)).toBe("waiting_for_approval");
    expect(leadDecision(world.db, id)?.text).toContain(`decide what the checks do (${file})`);
    expect(submittedCheckFiles(world.db, id)).toEqual([file]);
    approveByUser(runner, id);
    await world.passed(runner, planId);
    expect(runner.final.view(planId)?.contents?.checkFiles).toEqual([file]);
  }, 60_000);
});

it("asks the Lead no second time about a commit it left to the user, but about new work", async () => {
  const planId = world.plan();
  const id = world.task(planId, "alpha");
  const runner = world.runner({
    builderActions: [builds({ once: world.at("first") }), builds({ write: { "src/alpha.txt": "blue\n" } })],
    lead: [leadSays("ASK USER\nBlue?", { once: world.at("asked") }), leadSays("APPROVE")],
  });
  runner.start(planId);
  await idle(runner);
  expect(runner.check(id)).toEqual({ ok: true });
  await idle(runner);
  expect(state(runner, id)).toBe("waiting_for_approval");
  expect(leadDecision(world.db, id)).toEqual({ decision: "ask", text: "Blue?" });
  expect(runs("lead")).toBe(1);

  expect(runner.sendBack(id, submittedCommit(world.db, id)!, "Yes, blue.")).toEqual({ ok: true });
  await reaches(runner, id, "done");
  expect(approvedBy(world.db, id)).toBe("lead");
}, 100_000);

describe("work that passed is not blocked because the Lead looks at it", () => {
  const waitingLead = (answer: string) => leadSays(answer, { waitFor: world.at("go") });
  const go = () => writeFileSync(world.at("go"), "");

  it("the user commits to main meanwhile: the user decides", async () => {
    const planId = world.plan();
    const id = world.task(planId, "alpha");
    const runner = world.runner({ builderActions: [builds()], lead: [waitingLead("APPROVE\nFine.")] });
    runner.start(planId);
    await expect.poll(() => runs("lead"), LONG).toBe(1);
    world.git("commit", "-q", "--allow-empty", "-m", "mine");
    go();
    await idle(runner);
    expect(state(runner, id)).toBe("waiting_for_approval");
    expect(leadDecision(world.db, id)?.text).toMatch(/main \(it was at[^]*You decide[^]*Fine\./);
    approveByUser(runner, id);
  }, 40_000);

  it.each([
    ["the project's git settings", /git settings/, () => world.git("config", "core.pager", "evil")],
    [
      "the task's branch",
      /branch was changed/,
      (id: string) => world.git("update-ref", `refs/heads/task/${id}`, world.main()),
    ],
  ])(
    "but a change of %s still blocks it",
    async (_, reason, change) => {
      const planId = world.plan();
      const id = world.task(planId, "alpha");
      const runner = world.runner({ builderActions: [builds()], lead: [waitingLead("APPROVE")] });
      runner.start(planId);
      await expect.poll(() => runs("lead"), LONG).toBe(1);
      change(id);
      go();
      await idle(runner);
      expect(world.status(id)).toBe("blocked");
      expect(latestBlockedReason(world.db, id)).toMatch(reason);
      expect(approvedBy(world.db, id)).toBeNull();
    },
    40_000,
  );

  it("its agent changes nothing after a CHANGE: the user decides on the same commit", async () => {
    const planId = world.plan();
    const id = world.task(planId, "alpha");
    const runner = world.runner({ builderActions: [builds()], lead: [leadSays("CHANGE\nMake it blue.")] });
    runner.start(planId);
    await reaches(runner, id, "lead_deciding");
    const commit = submittedCommit(world.db, id);
    await idle(runner);
    expect(state(runner, id)).toBe("waiting_for_approval");
    expect(submittedCommit(world.db, id)).toBe(commit);
    expect(leadDecision(world.db, id)).toMatchObject({ decision: "ask" });
    expect(leadDecision(world.db, id)?.text).toMatch(/wants a correction[^]*Make it blue\./);
    expect([runs("builder"), runs("lead")]).toEqual([2, 1]);
    // The checks passed for this commit already.
    expect(readFileSync(world.at("gates.log"), "utf8").trim().split("\n")).toHaveLength(1);
    approveByUser(runner, id);
  }, 40_000);
});

describe("the switch to Manual", () => {
  it("ends the Lead's run, and the user can approve", async () => {
    const planId = world.plan();
    const id = world.task(planId, "alpha");
    const other = world.task(planId, "other");
    const pid = world.at("pid");
    const runner = world.runner({
      builderActions: [
        builds({ match: ["You are a builder", "test alpha"] }),
        builds({
          match: ["You are a builder", "test other"],
          write: { "src/other.txt": "o\n" },
          waitFor: world.at("go"),
        }),
      ],
      lead: [leadSays("APPROVE", { hang: true, child: pid })],
    });
    runner.start(planId);
    await expect.poll(() => existsSync(pid), LONG).toBe(true);
    runner.setApprovalMode("manual");
    await reaches(runner, id, "waiting_for_approval");
    await expect.poll(() => isAlive(Number(readFileSync(pid, "utf8"))), LONG).toBe(false);
    expect(leadDecision(world.db, id)).toBeNull();
    expect(world.scratchLeft()).toEqual([]);
    approveByUser(runner, id);
    // Only the Lead was ended.
    expect(world.status(other)).toBe("working");
    writeFileSync(world.at("go"), "");
    await reaches(runner, other, "waiting_for_approval");
    expect(runs("lead")).toBe(1);
  }, 60_000);

  it("counts before the second try too", async () => {
    const planId = world.plan();
    const id = world.task(planId, "alpha");
    const runner = world.runner({
      builderActions: [builds()],
      lead: [leadSays("Hm.", { waitFor: world.at("go") })],
    });
    runner.start(planId);
    await expect.poll(() => runs("lead"), LONG).toBe(1);
    // Behind the runner's back, so that nothing ends the run.
    saveApprovalMode(world.db, "manual");
    writeFileSync(world.at("go"), "");
    await idle(runner);
    expect(state(runner, id)).toBe("waiting_for_approval");
    expect([runs("lead"), leadDecision(world.db, id)]).toEqual([1, null]);
  }, 40_000);

  it("and back to Auto at once: the Lead looks again", async () => {
    const planId = world.plan();
    const id = world.task(planId, "alpha");
    const runner = world.runner({
      builderActions: [builds()],
      lead: [
        leadSays("Hm.", { once: world.at("one") }),
        leadSays("APPROVE", { once: world.at("two"), hang: true }),
        leadSays("APPROVE"),
      ],
    });
    runner.start(planId);
    await expect.poll(() => runs("lead"), LONG).toBe(2); // the last try
    runner.setApprovalMode("manual");
    runner.setApprovalMode("auto");
    await reaches(runner, id, "done");
    expect(runs("lead")).toBe(3);
  }, 40_000);

  it("shows what the Lead wanted corrected, when its agent has not begun yet", async () => {
    const planId = world.plan();
    const id = world.task(planId, "alpha");
    const busy = ["b1", "b2", "b3"];
    for (const goal of busy.slice(0, 2)) world.task(planId, goal);
    const runner = world.runner({
      builderActions: [
        builds({ match: ["You are a builder", "test alpha"] }),
        ...busy.map((_, n) =>
          builds({ match: ["You are a builder", `test b${n + 1}`], hang: true, log: world.at("busy") }),
        ),
      ],
      lead: [leadSays("CHANGE\nMake it blue.", { waitFor: world.at("go") })],
    });
    runner.start(planId);
    await expect.poll(() => runs("lead"), LONG).toBe(1);
    // It takes the Lead's place, so all three are taken and the correction has to wait.
    world.task(planId, "b3");
    expect(runner.start(planId)).toMatchObject({ ok: true, started: [] });
    writeFileSync(world.at("go"), "");
    await expect.poll(() => leadDecision(world.db, id)?.decision, LONG).toBe("change");
    await expect.poll(() => runs("busy"), LONG).toBe(3);
    expect(state(runner, id)).toBe("lead_deciding");
    runner.setApprovalMode("manual");
    await reaches(runner, id, "waiting_for_approval");
    expect(leadDecision(world.db, id)).toMatchObject({ decision: "ask" });
    expect(leadDecision(world.db, id)?.text).toMatch(/wants a correction[^]*Make it blue\./);
    expect(runs("builder")).toBe(1);
    approveByUser(runner, id);
  }, 60_000);
});

describe("a step that waits for the Lead does not stand still", () => {
  // The app is closed while the Lead decides on alpha. Beta comes after alpha.
  async function restarted(lead: ReviewAction[]) {
    const planId = world.plan();
    const id = world.task(planId, "alpha");
    const later = { goal: "beta", allowedFiles: ["src/beta.txt"], acceptanceTest: "test beta" };
    const beta = insertTask(world.db, { ...later, assignedAgent: "claude-haiku", dependencies: [id] }, null, {
      planId,
    }).id;
    const builderActions = [
      builds({ match: ["You are a builder", "test beta"], write: { "src/beta.txt": "beta\n" } }),
      builds(),
    ];
    const first = world.runner({ builderActions, lead: [leadSays("APPROVE", { hang: true })] });
    first.start(planId);
    await expect.poll(() => runs("lead"), LONG).toBe(1);
    await first.stopRunning();
    blockTasksFromLastRun(world.db, world.root);
    const runner = world.runner({ builderActions, lead });
    runner.finishCollecting();
    return { planId, id, beta, runner };
  }

  it("after a restart nothing runs by itself, and Start hands it to the Lead", async () => {
    const { planId, id, beta, runner } = await restarted([leadSays("APPROVE")]);
    runner.startReady();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect([state(runner, id), runner.running(), runs("lead")]).toEqual(["waiting_for_approval", [], 1]);
    expect(runner.start(planId)).toMatchObject({ ok: true, started: [id], queued: [] });
    await reaches(runner, beta, "done");
    expect([approvedBy(world.db, id), runs("lead")]).toEqual(["lead", 3]);
  }, 60_000);

  it("Continue does the same", async () => {
    const { id, runner } = await restarted([leadSays("APPROVE")]);
    expect(runner.continueAll()).toMatchObject({ ok: true, goingOn: [id] });
    await reaches(runner, id, "done");
  }, 60_000);

  it("Start during a pause: the Lead looks when the pause is over", async () => {
    const { planId, id, runner } = await restarted([leadSays("APPROVE")]);
    const resetsAt = new Date(Date.now() + 3 * 60 * 60_000).toISOString();
    const reading = { window: "five_hour" as const, percent: 95, rejected: false, resetsAt };
    recordReadings(world.db, { agentId: "another" }, [reading]);
    const waitsFor = expect.stringMatching(/^paused: 95%/) as unknown;
    expect(runner.start(planId)).toMatchObject({ ok: true, started: [], queued: [id], waitsFor });
    expect(runs("lead")).toBe(1);
    goOnAnyway(world.db);
    await reaches(runner, id, "done");
  }, 60_000);

  it("Start leaves to the user what is the user's: with Manual, and what the Lead asked about", async () => {
    const { planId, id, runner } = await restarted([leadSays("ASK USER\nBlue?")]);
    const nothing = { ok: false, reason: "the plan has no task that is ready to start" };
    runner.setApprovalMode("manual");
    expect(runner.start(planId)).toMatchObject(nothing);
    runner.setApprovalMode("auto");
    await expect.poll(() => leadDecision(world.db, id)?.decision, LONG).toBe("ask");
    await idle(runner);
    expect(runner.start(planId)).toMatchObject(nothing);
    expect(runner.continueAll()).toMatchObject({ goingOn: [] });
    expect([state(runner, id), runs("lead")]).toEqual(["waiting_for_approval", 2]);
  }, 60_000);
});
