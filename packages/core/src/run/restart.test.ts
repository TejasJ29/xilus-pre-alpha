/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by this test */
// Closing the app and starting it again: what was running goes on, with the files already written still
// there. Every agent here is the pretend one.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { listEvents } from "../storage/events.ts";
import { HELD_STEP } from "../storage/resume.ts";
import { getTask, latestBlockedReason, latestSubmission, recordCheckRun } from "../storage/tasks.ts";
import { blockTasksFromLastRun, type TaskRunner } from "./task-runner.ts";
import type { CrashSettings } from "./crash-app.test-helper.ts";
import { REVIEWER, WAIT, World, type ReviewAction } from "./plan-test-helpers.ts";

let world: World;
let planId: string;
let id: string;
beforeEach(() => {
  world = new World({ onDisk: true });
  planId = world.plan();
  id = world.task(planId, "alpha", ["src/alpha.txt", "src/more.txt"]);
});
afterEach(async () => {
  await world.close();
});

const task = () => getTask(world.db, id)!;
const folder = (name: string) => join(world.root, id, name);
const written = (name: string) => expect.poll(() => existsSync(folder(name)), WAIT).toBe(true);
const prompts = (log: string) =>
  existsSync(world.at(log))
    ? readFileSync(world.at(log), "utf8")
        .trim()
        .split("\n")
        .map((line) => (JSON.parse(line) as { prompt: string }).prompt)
    : [];

// The first run writes half and stays; every later one finishes the work.
const half = (): ReviewAction => ({
  match: "alpha",
  once: world.at("half-done"),
  write: { "src/alpha.txt": "half\n" },
  log: world.at("builds.log"),
  hang: true,
});
const whole: ReviewAction = { match: "alpha", write: { "src/more.txt": "more\n" } };
const builders = (first: ReviewAction) => [first, { ...whole, log: world.at("builds.log") }];

// As main.ts does it at a start.
function restart(options: Parameters<World["runner"]>[0]) {
  blockTasksFromLastRun(world.db, world.root);
  const runner = world.runner(options);
  const found = runner.resume();
  return { runner, found };
}

const isFinished = (runner: TaskRunner) =>
  expect.poll(() => runner.reviewState(task()), WAIT).toBe("waiting_for_approval");
const committed = (name: string) => world.git("show", `${latestSubmission(world.db, id)!.commit}:${name}`);

describe("after the app was closed", () => {
  it("a build goes on in its folder, with what was written still there", async () => {
    const options = { builderActions: builders(half()) };
    const first = world.runner(options);
    first.start(planId);
    await written("src/alpha.txt");
    await first.stopRunning();
    expect(task()).toMatchObject({ status: "blocked", statusBeforeBlock: "working" });

    const { runner, found } = restart(options);
    expect(found).toMatchObject({ steps: 1, held: 0 });
    expect(runner.cutOffView(task())?.goesOn ?? "by_itself").toBe("by_itself");
    await isFinished(runner);
    expect(committed("src/alpha.txt")).toBe("half");
    expect(committed("src/more.txt")).toBe("more");
    expect(listEvents(world.db, { taskId: id, type: "task_started" })).toHaveLength(1); // no new folder
    expect(prompts("builds.log")).toHaveLength(2);
  }, 60_000);

  it("twice in a row changes nothing about that", async () => {
    const again = {
      match: "alpha",
      once: world.at("again"),
      write: { "src/alpha.txt": "half 2\n" },
      hang: true,
    };
    const options = { builderActions: [half(), again, whole] };
    const first = world.runner(options);
    first.start(planId);
    await written("src/alpha.txt");
    await first.stopRunning();
    const second = restart(options).runner;
    await expect.poll(() => readFileSync(folder("src/alpha.txt"), "utf8"), WAIT).toBe("half 2\n");
    await second.stopRunning();
    const third = restart(options);
    expect(third.found.steps).toBe(1);
    await isFinished(third.runner);
    expect(committed("src/alpha.txt")).toBe("half 2");
  }, 60_000);

  it("stops after being cut off several times without getting further, until the user says Go on", async () => {
    // Writes nothing and uses no tool: the file_changed line of the fixture is left out.
    const quiet = world.at("quiet.jsonl");
    const lines = readFileSync(
      join(import.meta.dirname, "..", "runner", "fixtures", "builder.jsonl"),
      "utf8",
    );
    writeFileSync(
      quiet,
      lines
        .split("\n")
        .filter((line) => !line.includes("tool_use"))
        .join("\n"),
    );
    const waits = {
      match: "alpha",
      log: world.at("builds.log"),
      waitFor: world.at("go"),
      write: whole.write,
    };
    const options = { builderActions: [waits], builderPrints: quiet };

    let runner = world.runner(options);
    runner.start(planId);
    for (let run = 1; run <= 3; run++) {
      await expect.poll(() => prompts("builds.log").length, WAIT).toBe(run);
      await runner.stopRunning();
      const next = restart(options);
      expect(next.found).toMatchObject({ steps: 1, held: 0 });
      runner = next.runner;
    }
    await expect.poll(() => prompts("builds.log").length, WAIT).toBe(4);
    await runner.stopRunning();

    const held = restart(options);
    expect(held.found).toMatchObject({ steps: 0, held: 1 });
    expect(held.runner.cutOffView(task())).toEqual({ goesOn: "on_go_on", why: HELD_STEP });
    await new Promise((r) => setTimeout(r, 200));
    expect(prompts("builds.log")).toHaveLength(4);
    writeFileSync(world.at("go"), "");
    expect(held.runner.goOn(id)).toEqual({ ok: true });
    await isFinished(held.runner);
  }, 90_000);

  it("checks that were cut off run again, and a failing one still goes back to the same agent", async () => {
    writeFileSync(world.at("gate-waits"), "");
    const fixes = { match: "CHECK SAYS NO", write: { "src/alpha.txt": "fixed\n" } };
    const options = { builderActions: [fixes, { match: "alpha", write: { "src/alpha.txt": "broken\n" } }] };
    const first = world.runner(options);
    first.start(planId);
    await expect.poll(() => existsSync(world.at("gates.log")), WAIT).toBe(true);
    await first.stopRunning();
    expect(task().status).toBe("review");
    rmSync(world.at("gate-waits"));

    const { runner, found } = restart(options);
    expect(found).toMatchObject({ checks: 1, steps: 0 });
    await isFinished(runner);
    expect(committed("src/alpha.txt")).toBe("fixed");
    expect(task().failedReviews).toBe(1);
  }, 60_000);

  it("a review that was cut off is done again, and nothing passes without it", async () => {
    const reviewer = [
      { match: REVIEWER, once: world.at("reviewed"), hang: true, child: world.at("reviewing") },
    ];
    const options = { builderActions: [whole], reviewer };
    const first = world.runner(options);
    first.start(planId);
    await expect.poll(() => existsSync(world.at("reviewing")), WAIT).toBe(true);
    await first.stopRunning();
    expect(first.reviewState(task())).toBe("needs_check");

    const { runner, found } = restart(options);
    expect(found.checks).toBe(1);
    await isFinished(runner);
  }, 60_000);

  it("a fix round goes on with what the checks found", async () => {
    const fixing = {
      match: "CHECK SAYS NO",
      once: world.at("fix-begun"),
      write: { "src/more.txt": "half a fix\n" },
      hang: true,
    };
    const done = {
      match: "CHECK SAYS NO",
      write: { "src/alpha.txt": "fixed\n" },
      log: world.at("fixes.log"),
    };
    const start = { match: "alpha", write: { "src/alpha.txt": "broken\n" } };
    const options = { builderActions: [fixing, done, start] };
    const first = world.runner(options);
    first.start(planId);
    await written("src/more.txt");
    await first.stopRunning();
    expect(task()).toMatchObject({ status: "blocked", failedReviews: 1 });

    const { runner } = restart(options);
    await isFinished(runner);
    expect(prompts("fixes.log")).toHaveLength(1);
    expect(committed("src/alpha.txt")).toBe("fixed");
    expect(committed("src/more.txt")).toBe("half a fix");
    expect(task().failedReviews).toBe(1); // the same round, not a new one
  }, 60_000);

  it("a step the user stopped stays stopped, and a cancelled one stays cancelled", async () => {
    const other = world.task(planId, "beta");
    const options = {
      builderActions: [
        { match: "alpha", hang: true },
        { match: "beta", hang: true },
      ],
    };
    const first = world.runner(options);
    first.start(planId);
    await expect.poll(() => [world.status(id), world.status(other)], WAIT).toEqual(["working", "working"]);
    expect(first.stop(id)).toEqual({ ok: true });
    await first.cancel(other);
    await expect.poll(() => world.status(id), WAIT).toBe("blocked");
    await first.stopRunning();

    const { runner, found } = restart(options);
    expect(found).toEqual({ steps: 0, checks: 0, plans: 0, held: 0 });
    expect(runner.cutOffView(task())).toBeNull();
    await new Promise((r) => setTimeout(r, 200));
    expect([world.status(id), world.status(other)]).toEqual(["blocked", "cancelled"]);
    expect(runner.running()).toEqual([]);
  }, 60_000);

  it("a step that waited for a free place starts", async () => {
    const [b, c, d] = ["b", "c", "d"].map((goal) => world.task(planId, goal)) as [string, string, string];
    const first = world.runner({
      builderActions: ["alpha", "b", "c"].map((match) => ({ match, hang: true })),
    });
    first.start(planId);
    await expect.poll(() => [id, b, c].map(world.status), WAIT).toEqual(["working", "working", "working"]);
    expect(world.status(d)).toBe("todo"); // three places
    await first.stopRunning();

    const { runner } = restart({ builderActions: [] });
    await expect.poll(() => world.status(d), WAIT).not.toBe("todo");
    await expect.poll(() => runner.running(), WAIT).toEqual([]);
  }, 60_000);

  it("a Try again that waited for a place runs after the restart, told what was wrong", async () => {
    const [b, c, d] = ["b", "c", "d"].map((goal) => world.task(planId, goal)) as [string, string, string];
    const others = ["b", "c", "d"].map((match) => ({ match, hang: true }));
    const first = world.runner({
      builderActions: [{ match: "alpha", once: world.at("x"), exit: 1 }, ...others],
    });
    first.start(planId);
    await expect
      .poll(() => [id, b, c, d].map(world.status), WAIT)
      .toEqual(["blocked", "working", "working", "working"]);
    expect(first.fix(id, "")).toMatchObject({ ok: true, queued: true });
    await first.stopRunning();

    restart({ builderActions: [{ ...whole, log: world.at("builds.log") }] });
    await expect
      .poll(() => prompts("builds.log").filter((p) => p.includes("src/more.txt")).length, WAIT)
      .toBeGreaterThan(0);
    await expect.poll(() => world.status(id), WAIT).toBe("review");
  }, 60_000);

  it("the check of a whole plan that was cut off runs again", async () => {
    const other = world.finished();
    writeFileSync(world.at("gate-waits"), "");
    const first = world.runner();
    expect(first.final.check(other)).toEqual({ ok: true, inMain: false });
    await expect.poll(() => existsSync(world.at("gates.log")), WAIT).toBe(true);
    await first.stopRunning();
    rmSync(world.at("gate-waits"));

    const { runner, found } = restart({});
    expect(found.plans).toBe(1);
    await expect.poll(() => runner.final.view(other)!.state, WAIT).toBe("waiting_for_ok");
  }, 60_000);

  it("work that the Lead was looking at is handed to the Lead again", async () => {
    const decides = "You decide, in place of the user";
    const hangs = {
      builderActions: [whole],
      lead: [{ match: decides, hang: true, child: world.at("looks") }],
    };
    const first = world.runner(hangs);
    first.start(planId);
    await expect.poll(() => existsSync(world.at("looks")), WAIT).toBe(true);
    await first.stopRunning();

    restart({ builderActions: [whole], lead: [{ match: decides, answer: "APPROVE" }] });
    await expect.poll(() => world.status(id), WAIT).toBe("done");
  }, 60_000);
});

describe("after the app was killed", () => {
  it("runs cut-off checks again, but does not let the agent back into a folder it cannot prove quiet", async () => {
    writeFileSync(world.at("gate-waits"), "");
    const options = { builderActions: [{ match: "alpha", write: { "src/alpha.txt": "broken\n" } }] };
    const first = world.runner(options);
    first.start(planId);
    await expect.poll(() => existsSync(world.at("gates.log")), WAIT).toBe(true);
    await first.stopRunning();
    recordCheckRun(world.db, id, "running"); // as after a kill: nothing says that the checks were ended
    rmSync(world.at("gate-waits"));

    const { found } = restart(options);
    expect(found.checks).toBe(1);
    await expect.poll(() => world.status(id), WAIT).toBe("blocked");
    expect(latestBlockedReason(world.db, id)).toMatch(/app was restarted/);
    expect(existsSync(folder("src/alpha.txt"))).toBe(true);
  }, 60_000);

  it("ends the builder that still runs and goes on in its folder", async () => {
    const actions = world.at("crash.json");
    writeFileSync(
      actions,
      JSON.stringify([{ match: "alpha", write: { "src/alpha.txt": "half\n" }, hang: true }]),
    );
    const settings: CrashSettings = {
      database: world.at("app.db"),
      worktreesRoot: world.root,
      scratchDir: world.scratch,
      emptyHooksDir: world.planRepo.emptyHooksDir,
      fixture: join(import.meta.dirname, "..", "runner", "fixtures", "builder.jsonl"),
      actions,
      planId,
    };
    writeFileSync(world.at("crash-settings.json"), JSON.stringify(settings));
    const script = join(import.meta.dirname, "crash-app.test-helper.ts");
    const app = spawn(process.execPath, [script, world.at("crash-settings.json")], { stdio: "ignore" });
    const ended = new Promise((resolve) => app.on("exit", resolve));
    const builder = () => listEvents(world.db, { taskId: id, type: "builder_process" })[0]?.payload.pid;
    try {
      await written("src/alpha.txt");
      await expect.poll(builder, WAIT).toBeDefined();
      // Its limits are noted while it runs, so that a kill does not leave them unknown.
      const proven = () => listEvents(world.db, { taskId: id, type: "builder_limits" }).length;
      await expect.poll(proven, WAIT).toBe(1);
    } finally {
      app.kill("SIGKILL");
    }
    await ended;
    expect(task().status).toBe("working");

    const { runner, found } = restart({ builderActions: [whole] });
    expect(found.steps).toBe(1);
    await isFinished(runner);
    expect(committed("src/alpha.txt")).toBe("half");
    expect(committed("src/more.txt")).toBe("more");
  }, 60_000);
});
