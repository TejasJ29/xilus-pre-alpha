/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by this test */
// A project without a "check" script: the app adds one before the first step is built.
import { existsSync, readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { listEvents } from "../storage/events.ts";
import {
  changeTaskStatus,
  getTask,
  latestBlockedReason,
  latestSubmission,
  recordTaskStarted,
  setTaskWorkspace,
} from "../storage/tasks.ts";
import { addedCheck, UNREADABLE_PACKAGE, withCheck } from "./basic-check.ts";
import { NO_CHECK_SCRIPT } from "./check-steps.ts";
import { commitAll, WAIT, World } from "./plan-test-helpers.ts";

const PLACEHOLDER = 'echo "Error: no test specified" && exit 1';
const scriptsOf = (text: string) => (JSON.parse(text) as { scripts: Record<string, string> }).scripts;

describe("the line added to package.json", () => {
  it("makes a new file when there is none", () => {
    expect(scriptsOf(withCheck(null)!)).toEqual({ check: "node --test" });
  });

  it("uses real tests, but not npm's placeholder that only fails", () => {
    expect(scriptsOf(withCheck('{"scripts":{"test":"vitest run"}}')!).check).toBe("npm test");
    const placeholder = JSON.stringify({ scripts: { test: PLACEHOLDER } });
    expect(scriptsOf(withCheck(placeholder)!).check).toBe("node --test");
  });

  it("keeps everything else and its form", () => {
    const text = '{\r\n\t"name": "a",\r\n\t"scripts": {\r\n\t\t"test": "x"\r\n\t}\r\n}\r\n';
    expect(withCheck(text)).toBe(text.replace('"scripts": {', '"scripts": {\r\n\t\t"check": "npm test",'));
  });

  it("leaves a check that is there, and gives up on a file it cannot read", () => {
    expect(withCheck('{"scripts":{"check":"mine"}}')).toBeNull();
    expect(() => withCheck("{ not json")).toThrow(UNREADABLE_PACKAGE);
    expect(() => withCheck('{"scripts":{"check":""}}')).toThrow(/check/);
  });
});

describe("a plan in such a project", () => {
  let world: World;
  let planId: string;
  let id: string;
  beforeEach(() => {
    world = new World();
    world.git("rm", "-q", "package.json");
    world.git("commit", "-q", "-m", "no package.json");
    planId = world.plan();
    id = world.task(planId, "alpha");
  });
  afterEach(async () => {
    await world.close();
  });
  const task = () => getTask(world.db, id)!;
  // The real `npm run check`, which needs the script.
  const REAL_GATE = {};
  const builds = { alpha: { "src/alpha.txt": "alpha\n" } };

  it("gets the check before the first step is built, and main stays untouched until the final OK", async () => {
    const main = world.main();
    const runner = world.runner({ builder: builds, gate: REAL_GATE });
    runner.start(planId);
    await expect.poll(() => runner.reviewState(task()), WAIT).toBe("waiting_for_approval");
    const added = addedCheck(world.db, planId)!;
    expect(added.base).toBe(main);
    expect(latestSubmission(world.db, id)!.baseCommit).toBe(added.commit);
    expect(world.main()).toBe(main);
    expect(existsSync(`${world.repo}/package.json`)).toBe(false);

    runner.approve(id, latestSubmission(world.db, id)!.commit);
    const candidate = await world.passed(runner, planId);
    const view = runner.final.view(planId)!;
    expect(view.contents!.files.map((f) => [f.path, f.notFromPlan])).toEqual(
      expect.arrayContaining([
        ["package.json", false],
        ["src/alpha.txt", false],
      ]),
    );
    expect(view.contents!.commitsNotFromPlan).toBe(0);
    expect(view.contents!.checkFiles).toContain("package.json"); // the user is told that checks change
    expect(runner.final.merge(planId, candidate)).toMatchObject({ ok: true });
    expect(scriptsOf(readFileSync(`${world.repo}/package.json`, "utf8"))).toEqual({ check: "node --test" });
  }, 120_000);

  it("stops before anything is built when package.json is broken", async () => {
    commitAll(world.repo, { "package.json": "{ broken" });
    const runner = world.runner({ builder: builds });
    runner.start(planId);
    await expect.poll(() => world.status(id), WAIT).toBe("blocked");
    expect(latestBlockedReason(world.db, id)).toBe(UNREADABLE_PACKAGE);
    expect(listEvents(world.db, { taskId: id, type: "task_started" })).toEqual([]);
  }, 60_000);

  it("frees a step that was built and then stuck, without building it again", async () => {
    // As the app was: built on the commit without a check, then blocked in its checks.
    const base = world.git("rev-parse", "HEAD");
    changeTaskStatus(world.db, id, "claimed");
    const path = `${world.root}/${id}`;
    world.git("worktree", "add", "-q", "-b", `task/${id}`, path, base);
    const gitLink = readFileSync(`${path}/.git`, "utf8");
    const commit = commitAll(path, { "src/alpha.txt": "done before\n" });
    setTaskWorkspace(world.db, id, { branch: `task/${id}`, worktreePath: path });
    recordTaskStarted(world.db, id, { baseCommit: base, gitLink });
    changeTaskStatus(world.db, id, "review", { details: { commit } });
    changeTaskStatus(world.db, id, "blocked", { reason: NO_CHECK_SCRIPT });

    const runner = world.runner({ builder: builds, gate: REAL_GATE });
    expect(runner.resume().checks).toBe(1);
    await expect.poll(() => runner.reviewState(task()), WAIT).toBe("waiting_for_approval");
    const work = latestSubmission(world.db, id)!;
    expect(work.baseCommit).toBe(addedCheck(world.db, planId)!.commit);
    expect(world.git("show", `${work.commit}:src/alpha.txt`)).toBe("done before");
    expect(world.git("diff", "--name-only", work.baseCommit, work.commit)).toBe("src/alpha.txt");
  }, 90_000);
});
