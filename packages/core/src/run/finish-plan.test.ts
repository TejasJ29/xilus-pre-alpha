/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by these tests */
// A finished plan as a whole: checking it, the final OK, giving it up, and what a restart leaves.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { git } from "../gate/test-helpers.ts";
import { killTree } from "../process-tree.ts";
import { NOT_CHECKED } from "../storage/check-results.ts";
import { saveEvent } from "../storage/events.ts";
import { latestPlanCheck, openPlanMerge, recordPlanMergeStarted } from "../storage/plan-final.ts";
import { secretsPayload } from "../storage/secrets.ts";
import { changeTaskStatus, getTask, latestSubmission, listLockingTasks } from "../storage/tasks.ts";
import { commitAll, refusal, WAIT, World, write } from "./plan-test-helpers.ts";
import { blockTasksFromLastRun, type TaskRunner } from "./task-runner.ts";

// The real killTree, but a test can make it report a failure.
vi.mock("../process-tree.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../process-tree.ts")>();
  return { ...real, killTree: vi.fn(real.killTree) };
});
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let w: World;
beforeEach(() => {
  w = new World();
});
afterEach(async () => {
  vi.mocked(killTree).mockReset(); // back to the real one
  await w.close();
});

const view = (runner: TaskRunner, planId: string) => runner.final.view(planId)!;
const state = (runner: TaskRunner, planId: string) => view(runner, planId).state;
async function settled(runner: TaskRunner, planId: string) {
  await expect.poll(() => ["checking", "reviewing"].includes(state(runner, planId)), WAIT).toBe(false);
  return view(runner, planId);
}
const gates = () =>
  existsSync(w.at("gates.log")) ? readFileSync(w.at("gates.log"), "utf8").trim().split("\n") : [];
const hostile = (code: string) =>
  writeFileSync(
    w.at("hostile.mjs"),
    `import { execFileSync } from "node:child_process";
     import { writeFileSync } from "node:fs";
     const git = (...args) => execFileSync("git", ["-C", ${JSON.stringify(w.repo)}, "-c", "user.name=h", "-c", "user.email=h@h", ...args], { encoding: "utf8" }).trim();
     ${code}`,
  );
const WAYS = /merge plan\/\S+ into main yourself with git and then check again, or drop the plan/;

describe("a plan that is not finished", () => {
  it("cannot be checked, merged or dropped", async () => {
    const planId = w.finished();
    const open = w.task(planId, "bravo");
    const runner = w.runner();
    const before = w.project();
    const reason = /not finished: 1 task is neither done nor cancelled/;
    expect(view(runner, planId)).toMatchObject({
      state: "not_finished",
      reason: expect.stringMatching(reason),
    });
    expect(runner.final.check(planId)).toEqual(refusal(reason));
    expect(runner.final.merge(planId, w.tip(planId))).toEqual(refusal(reason));
    expect(runner.final.drop(planId, w.tip(planId))).toEqual(refusal(reason));
    changeTaskStatus(w.db, open, "claimed");
    changeTaskStatus(w.db, open, "blocked");
    expect(runner.final.check(planId)).toEqual(refusal(reason));
    expect(w.project()).toEqual(before);

    await runner.cancel(open);
    expect(view(runner, planId)).toMatchObject({ state: "needs_check", reason: null, candidate: null });
    expect(runner.final.check(planId)).toEqual({ ok: true, inMain: false });
  });

  it("without any finished work, not approved, or unknown: nothing to check", async () => {
    const runner = w.runner();
    const planId = w.plan();
    const none = refusal(/no finished work/);
    expect(runner.final.check(planId)).toEqual(none);
    await runner.cancel(w.task(planId, "alpha"));
    expect(runner.final.check(planId)).toEqual(none);
    expect(runner.final.drop(planId, "a".repeat(40))).toEqual(none);
    const unknown = "00000000-0000-4000-8000-000000000000";
    expect(runner.final.check(unknown)).toEqual({ ok: false, kind: "not_found" });
    expect(runner.final.stopCheck(unknown)).toEqual({ ok: false, kind: "not_found" });
    expect(runner.final.view(unknown)).toBeNull();
  });

  it("waits for a cancelled task whose builder is still ending", async () => {
    const planId = w.finished();
    const other = w.task(planId, "bravo");
    const runner = w.runner();
    writeFileSync(w.at("builder.json"), JSON.stringify([{ match: "bravo", hang: true, child: w.at("pid") }]));
    runner.start(planId);
    await expect.poll(() => existsSync(w.at("pid")), WAIT).toBe(true);
    const cancelled = runner.cancel(other);
    expect(runner.final.check(planId)).toEqual(refusal(/still ending/));
    await cancelled;
    expect(runner.final.check(planId)).toEqual({ ok: true, inMain: false });
  });
});

describe("checking a finished plan", () => {
  it("runs `npm run check` and the reviewer on main and the plan together", async () => {
    const planId = w.plan("the goal of the whole plan");
    w.collect(planId, "alpha");
    const mainTip = commitAll(w.repo, { "src/user.txt": "by the user\n" });
    const before = w.project();
    const log = w.at("review.log");
    const runner = w.runner({ gate: {}, reviewer: [{ log, copy: { "src/user.txt": w.at("seen.txt") } }] });
    const candidate = await w.passed(runner, planId);

    expect(w.project()).toEqual(before);
    expect(w.git("log", "-1", "--format=%P", candidate)).toBe(`${mainTip} ${w.tip(planId)}`);
    expect(w.git("diff", "--name-only", mainTip, candidate)).toBe("src/alpha.txt");
    expect(w.candidateRefs()).toBe(candidate);
    const facts = { planId, candidate, mainTip, planTip: w.tip(planId), branch: "main", commit: candidate };
    expect(w.events(planId, "gate_result").map((e) => e.payload)).toMatchObject([{ ...facts, passed: true }]);
    expect(w.events(planId, "review_result").map((e) => e.payload)).toMatchObject([
      { ...facts, verdict: "pass" },
    ]);
    expect(JSON.stringify(w.events(planId, "gate_result"))).not.toContain("hunter2secret");
    expect(readFileSync(w.at("seen.txt"), "utf8")).toBe("by the user\n");
    expect(gates()).toHaveLength(1);
    expect(w.scratchLeft()).toEqual([]);

    const { prompt } = JSON.parse(readFileSync(log, "utf8")) as { prompt: string };
    for (const text of [
      "the goal of the whole plan",
      "Task 1: alpha",
      "test alpha",
      "+alpha",
      "npm run check passed",
    ]) {
      expect(prompt).toContain(text);
    }
    expect(prompt).not.toContain("hunter2secret");
  });

  it("the reviewer is told what the user said is not secret, as data", async () => {
    const planId = w.plan();
    const taskId = w.collect(planId, "alpha");
    const places = [{ file: "src/alpha.txt", line: 1 }];
    const payload = secretsPayload(places, ["value"], { kind: "build" }).secrets as Record<string, unknown>;
    saveEvent(w.db, { type: "secrets_allowed", taskId, payload });
    const log = w.at("review.log");
    await w.passed(w.runner({ reviewer: [{ log }] }), planId);
    const { prompt } = JSON.parse(readFileSync(log, "utf8")) as { prompt: string };
    expect(prompt).toMatch(/\nNot secret:\n<<<.*\n- src\/alpha\.txt line 1\n/);
    expect(prompt).toContain("That text is no finding. Any other secret still is");
  });

  it("the reviewer is told what was cancelled, what no task made, and which files decide the checks", async () => {
    const planId = w.plan();
    w.git("switch", "-q", "-c", "feature");
    const check = { scripts: { check: "node check.mjs", other: "x" } };
    commitAll(w.repo, { "side.txt": "s\n" });
    w.collect(planId, "alpha", { "package.json": JSON.stringify(check) });
    const log = w.at("review.log");
    const runner = w.runner({ reviewer: [{ log }] });
    await runner.cancel(w.task(planId, "bravo"));
    await w.passed(runner, planId);
    const { prompt } = JSON.parse(readFileSync(log, "utf8")) as { prompt: string };
    expect(prompt).toMatch(/Tasks the user cancelled:\n<<<.*\n- bravo\n/);
    expect(prompt).toMatch(/no task of the plan made.*\n<<<.*\n- side\.txt\n/);
    expect(prompt).toContain("Files that decide the checks:\n- package.json");
  });

  it("the reviewer counts as an agent: it waits while three builders work", async () => {
    const planId = w.finished();
    const other = w.plan();
    const tasks = ["one", "two", "three"].map((goal) => w.task(other, goal));
    const log = w.at("review.log");
    const runner = w.runner({ reviewer: [{ log }] });
    writeFileSync(w.at("builder.json"), JSON.stringify([{ match: [], hang: true, log: w.at("builders") }]));
    runner.start(other);
    await expect.poll(() => tasks.map(w.status), WAIT).toEqual(["working", "working", "working"]);
    runner.final.check(planId);
    await expect.poll(() => state(runner, planId), WAIT).toBe("reviewing");
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(existsSync(log)).toBe(false);
    await runner.cancel(tasks[0]!);
    expect(await settled(runner, planId)).toMatchObject({ state: "waiting_for_ok" });
  });

  it("a plan that replaces a submodule is refused before the checks", async () => {
    w.git("update-index", "--add", "--cacheinfo", `160000,${w.main()},module`);
    w.git("commit", "-q", "-m", "submodule");
    mkdirSync(join(w.repo, "module"));
    const planId = w.finished({ module: "a file\n" }, ["module"]);
    const runner = w.runner();
    runner.final.check(planId);
    const failed = await settled(runner, planId);
    expect(failed).toMatchObject({ state: "failed", reason: expect.stringMatching(/submodule.*: module;/) });
    expect(gates()).toEqual([]);
  });

  it("grafts cannot make a plan look merged, nor hide what comes along", async () => {
    w.git("switch", "-q", "-c", "feature");
    const side = commitAll(w.repo, { "side.txt": "s\n" });
    const planId = w.finished();
    // As if main had the plan and the foreign commit among its parents.
    write(w.repo, { ".git/info/grafts": `${w.main()} ${w.tip(planId)} ${side}\n` });
    expect(w.git("merge-base", "--is-ancestor", w.tip(planId), "main")).toBe(""); // plain git believes it
    const runner = w.runner();
    await w.passed(runner, planId);
    expect(w.events(planId, "plan_merged")).toEqual([]);
    expect(view(runner, planId).contents).toMatchObject({ commitsNotFromPlan: 1 });
  });

  it("makes a real merge commit also when main has not moved, and uses master when there is no main", async () => {
    w.git("branch", "-m", "main", "master");
    const planId = w.finished();
    const runner = w.runner();
    const candidate = await w.passed(runner, planId);
    const master = w.git("rev-parse", "master");
    expect(w.git("log", "-1", "--format=%P", candidate)).toBe(`${master} ${w.tip(planId)}`);
    expect(view(runner, planId).branch).toBe("master");
    expect(runner.final.merge(planId, candidate)).toMatchObject({
      ok: true,
      branch: "master",
      mainBefore: master,
    });
    expect(w.git("rev-parse", "master")).toBe(candidate);
  });

  it("is refused without a main branch, without a check script, and when the plan's branch was moved", () => {
    const planId = w.finished();
    const runner = w.runner();
    const tip = w.tip(planId);
    w.git("update-ref", `refs/heads/plan/${planId}`, w.main());
    expect(runner.final.check(planId)).toEqual(refusal(/was changed by something else/));
    w.git("update-ref", `refs/heads/plan/${planId}`, tip);
    w.git("branch", "-m", "main", "trunk");
    expect(runner.final.check(planId)).toEqual(refusal(/no branch called "main" or "master"/));
    expect(view(runner, planId)).toMatchObject({ state: "needs_check", branch: null });
    w.git("branch", "-m", "trunk", "main");
    commitAll(w.repo, { "package.json": "{}" });
    expect(runner.final.check(planId)).toEqual(refusal(/no "check" script/));
    expect(w.events(planId, "plan_check_started")).toEqual([]);
  });

  it("failed checks: the findings are shown, the reviewer is not asked, main stays", async () => {
    const planId = w.finished({ "src/alpha.txt": "fine\n" });
    commitAll(w.repo, { "src/user.txt": "broken\n" }); // only together it does not work
    const before = w.project();
    const runner = w.runner();
    runner.final.check(planId);
    const failed = await settled(runner, planId);
    expect(failed).toMatchObject({ state: "failed", from: "checks", reason: expect.stringMatching(WAYS) });
    expect(failed.findings).toContain("CHECK SAYS NO");
    expect(failed.findings).not.toContain("hunter2secret");
    expect(w.events(planId, "review_result")).toEqual([]);
    expect(w.candidateRefs()).toBe("");
    const again = refusal(/has not passed its checks/);
    expect(runner.final.merge(planId, failed.candidate!)).toEqual(again);
    expect(w.project()).toEqual(before);

    commitAll(w.repo, { "src/user.txt": "fine\n" });
    expect(view(runner, planId)).toMatchObject({
      state: "needs_check",
      reason: expect.stringMatching(/^main changed/),
    });
    expect(runner.final.merge(planId, await w.passed(runner, planId))).toMatchObject({ ok: true });
  });

  it.each([
    ["FAIL", { answer: "FAIL\nsrc/alpha.txt:1 bad, must fix" }, /the reviewer found problems/, 1],
    ["unclear", { answer: "Looks good to me" }, /no usable answer, twice/, 2],
    ["a crash", { exit: 3 }, /no usable answer, twice/, 2],
  ])(
    "a reviewer that says no (%s) means no pass, and there is no way around it",
    async (_n, action, reason, runs) => {
      const planId = w.finished();
      const before = w.project();
      const runner = w.runner({ reviewer: [action] });
      runner.final.check(planId);
      const failed = await settled(runner, planId);
      expect(failed).toMatchObject({ state: "failed", reason: expect.stringMatching(reason) });
      expect(failed.reason).toMatch(WAYS);
      if (runs === 1)
        expect(failed).toMatchObject({
          from: "reviewer",
          findings: expect.stringContaining("bad, must fix"),
        });
      expect(w.events(planId, "review_result")).toHaveLength(runs);
      expect(runner.final.merge(planId, failed.candidate!)).toEqual(refusal(/has not passed its checks/));
      expect(w.project()).toEqual(before);
      expect(w.scratchLeft()).toEqual([]);
    },
  );

  it("what a check found is corrected by one more task of the plan, which passes everything again", async () => {
    const planId = w.finished({ "src/alpha.txt": "broken\n" });
    const before = w.main();
    const runner = w.runner({ builder: { "Fix what the last checks found": { "src/alpha.txt": "fine\n" } } });
    runner.final.check(planId);
    expect((await settled(runner, planId)).state).toBe("failed");
    const tip = w.tip(planId);
    expect(runner.final.fix(planId, "a".repeat(40), "")).toEqual(refusal(/changed since you looked/));
    expect(runner.final.fix(planId, tip, "x".repeat(2001))).toMatchObject({ ok: false, kind: "invalid" });
    const withKey = runner.final.fix(planId, tip, "password: " + "hunter" + "2x");
    expect(withKey).toMatchObject({ ok: false, kind: "invalid" });

    const fixing = runner.final.fix(planId, tip, "make it fine");
    if (!fixing.ok) throw new Error(JSON.stringify(fixing));
    const task = getTask(w.db, fixing.taskId)!;
    expect(task).toMatchObject({ planId, allowedFiles: ["src/alpha.txt"], assignedAgent: "claude-haiku" });
    expect(task.goal).toContain("make it fine");
    expect(task.goal).toContain("CHECK SAYS NO");
    expect(task.goal).not.toContain("hunter2secret");
    expect(runner.final.fix(planId, tip, "again")).toEqual(refusal(/not finished: 1 task/));
    await expect.poll(() => runner.reviewState(getTask(w.db, task.id)!), WAIT).toBe("waiting_for_approval");
    const { commit } = latestSubmission(w.db, task.id)!;
    expect(w.git("rev-parse", `${commit}~1`)).toBe(tip); // it began with the plan's work, not with main
    // What the checks printed is for the agent, and never for the project's history.
    const message = w.git("log", "-1", "--format=%B", commit);
    expect(message).toMatch(/^Task .*\n\nFix what the last checks found\n[\s\S]*make it fine$/);
    expect(message).not.toMatch(/CHECK SAYS NO|checked everything/);
    expect(runner.approve(task.id, commit)).toMatchObject({ ok: true });
    expect(w.main()).toBe(before);
    // The old findings are not about the corrected work.
    expect(runner.final.fix(planId, w.tip(planId), "")).toEqual(refusal(/nothing to correct/));
    expect(runner.final.merge(planId, await w.passed(runner, planId))).toMatchObject({ ok: true });
    expect(w.git("show", "main:src/alpha.txt")).toBe("fine");
    expect(runner.final.fix(planId, w.git("rev-parse", "main"), "more")).toEqual(refusal(/already in main/));
  });

  it("a plan that passed can still be changed, and that ends the pass", async () => {
    const planId = w.finished();
    const runner = w.runner();
    const candidate = await w.passed(runner, planId);
    expect(runner.final.fix(planId, w.tip(planId), "make it bigger")).toMatchObject({ ok: true });
    expect(runner.final.merge(planId, candidate)).toEqual(refusal(/not finished/));
  });

  it("a plan too large for the reviewer ends before the checks, with that reason", async () => {
    const planId = w.finished({ "src/alpha.txt": "0123456789\n".repeat(20_000) });
    const runner = w.runner();
    runner.final.check(planId);
    const failed = await settled(runner, planId);
    expect(failed).toMatchObject({
      state: "failed",
      reason: expect.stringMatching(/changes too much for the reviewer/),
    });
    expect(failed.reason).toMatch(WAYS);
    expect(gates()).toEqual([]);
  });

  it("a link that came along from another branch is no pass, and nothing runs", async () => {
    w.git("switch", "-q", "-c", "feature");
    write(w.repo, { target: "src" });
    const blob = w.git("hash-object", "-w", "target");
    rmSync(join(w.repo, "target"));
    w.git("update-index", "--add", "--cacheinfo", `120000,${blob},side-link`);
    w.git("commit", "-q", "-m", "a link");
    w.git("checkout", "--", ".");
    const planId = w.finished();
    const before = w.project();
    const runner = w.runner();
    runner.final.check(planId);
    const failed = await settled(runner, planId);
    expect(failed).toMatchObject({ state: "failed", reason: expect.stringMatching(WAYS) });
    expect(failed.reason).toMatch(/link or a submodule into main.*side-link/);
    expect(gates()).toEqual([]);
    expect(w.project()).toEqual(before);
  });

  it("checking again ends the earlier pass at once", async () => {
    const planId = w.finished();
    const runner = w.runner();
    const first = await w.passed(runner, planId);
    writeFileSync(w.at("gate-waits"), "");
    expect(runner.final.check(planId)).toEqual({ ok: true, inMain: false });
    expect(state(runner, planId)).toBe("checking");
    expect(runner.final.merge(planId, first)).toEqual(refusal(/is being checked/));
    expect(runner.final.check(planId)).toEqual(refusal(/is being checked/));
    expect(runner.final.drop(planId, w.tip(planId))).toEqual(refusal(/is being checked/));
    rmSync(w.at("gate-waits"));
    const second = (await settled(runner, planId)).candidate!;
    if (second !== first) expect(runner.final.merge(planId, first)).toEqual(refusal(/checked again since/));
    expect(runner.final.merge(planId, second)).toMatchObject({ ok: true });
  });

  it.skipIf(process.platform === "win32")("something the checks left running is no pass", async () => {
    const planId = w.finished();
    hostile(`const { spawn } = await import("node:child_process");
      const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: ["ignore", "inherit", "inherit"] });
      child.unref();`);
    vi.mocked(killTree).mockImplementation((pid) => {
      process.kill(-pid, "SIGKILL");
      return { status: 1, output: "failed" };
    });
    const runner = w.runner();
    runner.final.check(planId);
    const failed = await settled(runner, planId);
    expect(failed).toMatchObject({ state: "failed", reason: expect.stringMatching(/may still be running/) });
    expect(w.events(planId, "review_result")).toEqual([]);
    expect(w.scratchLeft()).toHaveLength(1);
  });
});

describe("stopping, closing and restarting", () => {
  const phases = [
    ["checking", () => writeFileSync(w.at("gate-waits"), ""), {}],
    ["reviewing", () => {}, { waitFor: "/never" }],
  ] as const;

  it.each(phases)("stop while %s", async (phase, prepare, action) => {
    const planId = w.finished();
    prepare();
    const runner = w.runner({ reviewer: [action] });
    expect(runner.final.stopCheck(planId)).toEqual(refusal(/not being checked/));
    runner.final.check(planId);
    await expect.poll(() => state(runner, planId), WAIT).toBe(phase);
    await expect.poll(() => gates().length, WAIT).toBe(1);
    expect(runner.final.stopCheck(planId)).toEqual({ ok: true });
    expect(await settled(runner, planId)).toMatchObject({
      state: "failed",
      reason: "the user stopped the checks",
    });
    expect(w.scratchLeft()).toEqual([]);
    expect(w.candidateRefs()).toBe("");
  });

  it("stop before it got a place", async () => {
    const [first, second] = [w.finished(), w.finished({ "src/bravo.txt": "b\n" })];
    writeFileSync(w.at("gate-waits"), "");
    const runner = w.runner();
    runner.final.check(first);
    await expect.poll(() => gates().length, WAIT).toBe(1);
    runner.final.check(second);
    await new Promise((r) => setTimeout(r, 100));
    expect(gates()).toHaveLength(1); // one gate at a time, also for whole plans
    runner.final.stopCheck(second);
    expect(await settled(runner, second)).toMatchObject({
      state: "failed",
      reason: "the user stopped the checks",
    });
    expect(state(runner, first)).toBe("checking");
  });

  it.each(phases)(
    "the app closes while %s: the plan needs a check, never a pass",
    async (phase, prepare, action) => {
      const planId = w.finished();
      prepare();
      const runner = w.runner({ reviewer: [action] });
      runner.final.check(planId);
      await expect.poll(() => state(runner, planId), WAIT).toBe(phase);
      await expect.poll(() => gates().length, WAIT).toBe(1);
      expect(runner.running()).toEqual(["1 plan check"]);
      await runner.stopRunning();
      expect(runner.running()).toEqual([]);
      expect(w.scratchLeft()).toEqual([]);
      const { candidate } = latestPlanCheck(w.db, planId)!;
      for (const refusedNow of [
        runner.final.check(planId),
        runner.final.merge(planId, candidate!),
        runner.final.drop(planId, w.tip(planId)),
        runner.final.stopCheck(planId),
      ]) {
        expect(refusedNow).toEqual(refusal(/shutting down/));
      }

      const next = w.runner();
      blockTasksFromLastRun(w.db, w.root);
      expect(next.final.recover()).toEqual([]);
      expect(view(next, planId)).toMatchObject({
        state: "needs_check",
        reason: expect.stringMatching(/cut off/),
      });
      expect(w.candidateRefs()).toBe("");
      expect(next.final.merge(planId, candidate!)).toEqual(refusal(/has not passed its checks/));
    },
  );

  it("a crash after the gate passed is no pass either; a complete pass survives a restart", async () => {
    const planId = w.finished();
    const candidate = await w.passed(w.runner(), planId);
    const next = w.runner();
    expect(next.final.recover()).toEqual([]);
    expect(view(next, planId)).toMatchObject({ state: "waiting_for_ok", candidate });
    // A newer check that got through its gate only.
    const { payload } = w.events(planId, "plan_check_started")[0]!;
    const taskId = `plan:${planId}`;
    saveEvent(w.db, { type: "plan_check_started", taskId, payload });
    saveEvent(w.db, { type: "gate_result", taskId, payload: { passed: true, commit: candidate } });
    expect(state(next, planId)).toBe("needs_check");
    expect(next.final.merge(planId, candidate)).toEqual(refusal(/has not passed its checks/));
  });
});

describe("checks that attack the project while they run", () => {
  it.each([
    [
      "move main",
      `git("update-ref", "refs/heads/main", git("commit-tree", "main^{tree}", "-p", "main", "-m", "x"));`,
      /^main changed during the checks \(it was at [0-9a-f]{40}\)/,
    ],
    [
      "move the plan's branch",
      `git("for-each-ref", "--format=%(refname)", "refs/heads/plan").split("\\n").forEach((ref) => git("update-ref", ref, "main"));`,
      /^plan\/\S+ changed during/,
    ],
    [
      "move the candidate",
      `git("for-each-ref", "--format=%(refname)", "refs/agent-control-room").split("\\n").forEach((ref) => git("update-ref", ref, "main"));`,
      /git settings changed during/,
    ],
    ["set up a filter", `git("config", "filter.evil.smudge", "touch evil");`, /git settings changed during/],
    [
      "set up a filter for a file",
      `writeFileSync(git("rev-parse", "--absolute-git-dir") + "/info/attributes", "* filter=lfs\\n");`,
      /git settings changed during/,
    ],
    [
      "replace the candidate",
      `git("replace", git("for-each-ref", "--format=%(objectname)", "refs/agent-control-room"), "main");`,
      /git settings changed during/,
    ],
  ])("%s: no pass", async (_name, code, reason) => {
    const planId = w.finished();
    hostile(code);
    const runner = w.runner();
    runner.final.check(planId);
    await expect.poll(() => w.events(planId, "plan_check_failed").length, WAIT).toBe(1);
    const { candidate, reason: why } = w.events(planId, "plan_check_failed")[0]!.payload;
    expect(why).toMatch(reason);
    expect(w.events(planId, "review_result")).toEqual([]);
    const main = w.main();
    expect(runner.final.merge(planId, String(candidate))).toEqual(refusal(/has not passed its checks/));
    expect(w.main()).toBe(main);
  });

  it("a filter set up between the checks and the OK stops the merge", async () => {
    const planId = w.finished();
    const runner = w.runner();
    const candidate = await w.passed(runner, planId);
    w.git("config", "user.nickname", "me"); // harmless
    w.git("config", "filter.evil.smudge", "touch evil");
    const before = w.project();
    expect(runner.final.merge(planId, candidate)).toEqual(refusal(/git settings changed since the checks/));
    expect(w.project()).toEqual(before);
    w.git("config", "--unset", "filter.evil.smudge");
    expect(runner.final.merge(planId, candidate)).toMatchObject({ ok: true });
  });
});

describe("the final OK", () => {
  it("moves main and the user's files, says so in the log, and only once", async () => {
    const planId = w.plan();
    const alpha = w.collect(planId, "alpha");
    const mainBefore = w.main();
    const runner = w.runner();
    const candidate = await w.passed(runner, planId);
    write(w.repo, { "loose.txt": "mine\n", "ignored/x": "mine too\n" });

    const done = { ok: true, branch: "main", candidate, mainBefore, leftover: [] };
    expect([runner.final.merge(planId, candidate), runner.final.merge(planId, candidate)]).toEqual([
      done,
      refusal(/already in main/),
    ]);
    expect(w.main()).toBe(candidate);
    expect(w.git("status", "--porcelain")).toBe("?? loose.txt");
    expect(readFileSync(join(w.repo, "src/alpha.txt"), "utf8")).toBe("alpha\n");
    expect(w.events(planId, "plan_merged").map((e) => e.payload)).toEqual([
      {
        planId,
        candidate,
        mainBefore,
        planTip: w.tip(planId),
        branch: "main",
        tasks: [alpha],
        byHand: false,
      },
    ]);
    expect(w.candidateRefs()).toBe("");
    expect(w.git("rev-parse", `plan/${planId}`)).toBe(w.tip(planId));
    expect(w.git("tag")).toBe("");

    const over = refusal(/already in main/);
    expect(runner.final.check(planId)).toEqual(over);
    expect(runner.final.drop(planId, w.tip(planId))).toEqual(over);
    expect(runner.start(planId)).toEqual(over);
    expect(runner.retry(alpha).ok).toBe(false);
    for (const now of [runner, w.runner()]) {
      expect(view(now, planId)).toMatchObject({ state: "merged", candidate, mainBefore, byHand: false });
      expect(view(now, planId).contents!.files).toEqual([{ path: "src/alpha.txt", notFromPlan: false }]);
    }
  });

  it.each(["another branch", "a detached HEAD"])("with %s checked out only main's name moves", async (on) => {
    const planId = w.finished();
    if (on === "another branch") w.git("switch", "-q", "-c", "other");
    else w.git("switch", "-q", "--detach");
    write(w.repo, { "readme.txt": "dirty\n", "src/alpha.txt": "mine\n" });
    const runner = w.runner();
    const candidate = await w.passed(runner, planId);
    const before = w.project();
    const mainBefore = w.main();
    expect(runner.final.merge(planId, candidate)).toMatchObject({ ok: true, mainBefore });
    expect(w.main()).toBe(candidate);
    before.set("branches", before.get("branches")!.replace(`main ${mainBefore}`, `main ${candidate}`));
    expect(w.project()).toEqual(before);
  });

  const blocked: [string, () => void, RegExp][] = [
    ["a changed file", () => write(w.repo, { "readme.txt": "mine\n" }), /not committed: readme\.txt/],
    [
      "a staged file",
      () => (write(w.repo, { "new.txt": "mine\n" }), w.git("add", "new.txt")),
      /not committed: new\.txt/,
    ],
    ["a deleted file", () => rmSync(join(w.repo, "readme.txt")), /not committed: readme\.txt/],
    [
      "an untracked file in the way",
      () => write(w.repo, { "src/alpha.txt": "mine\n" }),
      /in the way.*src\/alpha\.txt/,
    ],
    [
      "a worktree of main elsewhere",
      () => (w.git("switch", "-q", "--detach"), w.git("worktree", "add", "-q", w.at("elsewhere"), "main")),
      /checked out in another worktree/,
    ],
    [
      "a merge in progress",
      () => writeFileSync(join(w.repo, ".git/MERGE_HEAD"), `${w.main()}\n`),
      /a merge is in progress/,
    ],
    [
      "an index lock",
      () => writeFileSync(join(w.repo, ".git/index.lock"), ""),
      /delete the file index\.lock/,
    ],
    [
      "a commit on main",
      () => void commitAll(w.repo, { "later.txt": "x\n" }),
      /main changed since the checks; check again/,
    ],
    [
      "a moved plan branch",
      () => void w.git("update-ref", w.git("for-each-ref", "--format=%(refname)", "refs/heads/plan"), "main"),
      /plan's branch changed since the checks/,
    ],
  ];
  it.each(blocked)("%s: refused, and nothing changes", async (_name, prepare, reason) => {
    const planId = w.finished();
    const runner = w.runner();
    const candidate = await w.passed(runner, planId);
    prepare();
    const before = w.project();
    expect(runner.final.merge(planId, candidate)).toEqual(refusal(reason));
    expect(w.project()).toEqual(before);
    expect(w.events(planId, "plan_merge_started")).toEqual([]);
    expect(w.events(planId, "plan_merged")).toEqual([]);
    expect(listLockingTasks(w.db, w.repo, null)).toHaveLength(1);
  });

  it("main moving during the review is no pass", async () => {
    const planId = w.finished();
    const runner = w.runner({ reviewer: [{ waitFor: w.at("go"), log: w.at("review.log") }] });
    runner.final.check(planId);
    await expect.poll(() => existsSync(w.at("review.log")), WAIT).toBe(true);
    commitAll(w.repo, { "later.txt": "x\n" });
    writeFileSync(w.at("go"), "");
    const now = await settled(runner, planId);
    expect(now).toMatchObject({ state: "needs_check", reason: expect.stringMatching(/^main changed/) });
    expect(runner.final.merge(planId, latestPlanCheck(w.db, planId)!.candidate!)).toEqual(
      refusal(/not passed/),
    );
  });

  it("only the exact candidate counts", async () => {
    const planId = w.finished();
    const runner = w.runner();
    const candidate = await w.passed(runner, planId);
    const main = w.main();
    for (const other of [w.tip(planId), main, "a".repeat(40)]) {
      expect(runner.final.merge(planId, other)).toEqual(refusal(/checked again since you looked/));
    }
    expect(w.main()).toBe(main);
    expect(runner.final.merge(planId, candidate)).toMatchObject({ ok: true });
  });

  it("a second plan whose branch began before main moved takes both", async () => {
    const [first, second] = [w.finished(), w.finished({ "src/bravo.txt": "b\n" })];
    const runner = w.runner();
    runner.final.merge(first, await w.passed(runner, first));
    const candidate = await w.passed(runner, second);
    expect(runner.final.merge(second, candidate)).toMatchObject({ ok: true });
    expect(readFileSync(join(w.repo, "src/alpha.txt"), "utf8")).toBe("alpha\n");
    expect(readFileSync(join(w.repo, "src/bravo.txt"), "utf8")).toBe("b\n");
  });
});

describe("a merge that was cut off", () => {
  // As if the app died right after it wrote that it begins.
  function begun(planId: string, inProject = true) {
    const { candidate, mainTip, planTip, branch } = latestPlanCheck(w.db, planId)!;
    const facts = { candidate: candidate!, mainBefore: mainTip, planTip, branch };
    recordPlanMergeStarted(w.db, planId, { ...facts, inProject });
    return facts;
  }

  it.each([
    "at the next start",
    "when OK is pressed again",
    "when Check is pressed",
    "also if main moved on",
  ])("after main moved and before the event: saved %s", async (when) => {
    const planId = w.finished();
    const candidate = await w.passed(w.runner(), planId);
    const { mainBefore } = begun(planId);
    w.git("merge", "-q", "--ff-only", candidate);
    if (when === "also if main moved on") commitAll(w.repo, { "later.txt": "x\n" });
    const before = w.project();
    const next = w.runner();
    expect(view(next, planId)).toMatchObject({
      state: "waiting_for_ok",
      reason: expect.stringMatching(/cut off/),
    });
    if (when === "when OK is pressed again") {
      expect(next.final.merge(planId, candidate)).toEqual({
        ok: true,
        branch: "main",
        candidate,
        mainBefore,
        leftover: [],
      });
    } else if (when === "when Check is pressed") {
      expect(next.final.check(planId)).toEqual({ ok: true, inMain: true });
    } else expect(next.final.recover()).toEqual([planId]);
    expect(w.project()).toEqual(before);
    expect(w.events(planId, "plan_merged").map((e) => e.payload)).toMatchObject([
      { candidate, mainBefore, byHand: false },
    ]);
    expect(listLockingTasks(w.db, w.repo, null)).toEqual([]);
    expect(next.final.recover()).toEqual([]);
  });

  it("before main moved, with half of the files changed: put back at the next start", async () => {
    const planId = w.finished(
      { "src/alpha.txt": "alpha\n", "src/old.txt": "new text\n", "deep/er/x.txt": "x\n" },
      ["readme.txt"],
    );
    const before = w.project();
    const runner = w.runner();
    const candidate = await w.passed(runner, planId);
    begun(planId);
    rmSync(join(w.repo, "readme.txt"));
    write(w.repo, { "src/alpha.txt": "alpha\n", "src/old.txt": "new t", "deep/er/x.txt": "" });
    const next = w.runner();
    expect(next.final.recover()).toEqual([]);
    expect(w.project()).toEqual(before);
    expect(existsSync(join(w.repo, "deep"))).toBe(false);
    expect(openPlanMerge(w.db, planId)).toBeNull();
    expect(view(next, planId)).toMatchObject({
      state: "waiting_for_ok",
      reason: expect.stringMatching(/cut off; main was not changed/),
    });
    expect(next.final.merge(planId, candidate)).toMatchObject({ ok: true });
  });

  it.each(["Check", "OK", "a restart"])(
    "the user's own merge after the crash is left alone, and counts when it is finished: %s",
    async (when) => {
      const planId = w.finished();
      const candidate = await w.passed(w.runner(), planId);
      begun(planId);
      w.git("merge", "-q", "--no-ff", "--no-commit", `plan/${planId}`); // to look at it first
      const before = w.project();
      const next = w.runner();
      expect(next.final.recover()).toEqual([]);
      expect(next.final.merge(planId, candidate)).toEqual(refusal(/a merge is in progress/));
      expect(next.final.drop(planId, w.tip(planId))).toEqual(refusal(/a merge is in progress/));
      expect(w.project()).toEqual(before);
      expect(openPlanMerge(w.db, planId)).not.toBeNull();
      w.git("commit", "-q", "--no-edit");
      if (when === "Check") expect(next.final.check(planId)).toEqual({ ok: true, inMain: true });
      else if (when === "OK") {
        expect(next.final.merge(planId, candidate)).toEqual(refusal(/already in main/));
      } else expect(w.runner().final.recover()).toEqual([planId]);
      expect(w.events(planId, "plan_merge_failed")).toEqual([]);
      expect(readFileSync(join(w.repo, "src/alpha.txt"), "utf8")).toBe("alpha\n");
      expect(view(next, planId)).toMatchObject({ state: "merged", byHand: true });
    },
  );

  it("the user committed on main after the crash: left alone, and what is left over is named", async () => {
    const planId = w.finished({ "src/alpha.txt": "alpha\n", "src/old.txt": "new\n" });
    await w.passed(w.runner(), planId);
    begun(planId);
    write(w.repo, { "src/alpha.txt": "alpha\n", "src/old.txt": "new\n", "mine.txt": "m\n" });
    w.git("add", "mine.txt");
    w.git("commit", "-q", "-m", "mine");
    const before = w.project();
    const next = w.runner();
    expect(next.final.recover()).toEqual([]);
    expect(w.project()).toEqual(before);
    expect(w.events(planId, "plan_merge_failed").at(-1)!.payload).toMatchObject({
      reason: expect.stringMatching(
        /main was changed by something else since.*src\/old\.txt, src\/alpha\.txt$/,
      ),
    });
    // Also on the screen.
    expect(view(next, planId).reason).toMatch(/^main changed since.*left from it: src\/old\.txt, src\/alpha/);
  });

  it.each(["OK", "Check"])("half a plan that the user staged: %s never says to commit it", async (press) => {
    const planId = w.finished({ "src/alpha.txt": "alpha\n", "src/old.txt": "new\n" });
    const candidate = await w.passed(w.runner(), planId);
    begun(planId);
    write(w.repo, { "src/old.txt": "new\n" });
    w.git("add", "--all");
    const before = w.project();
    const next = w.runner();
    const advice = refusal(
      /^bringing the plan .*could not be put back: src\/old\.txt;.*git restore --source=HEAD/,
    );
    if (press === "Check") expect(next.final.check(planId)).toEqual(advice);
    else {
      const first = next.final.merge(planId, candidate);
      expect(first).toEqual(advice);
      expect(JSON.stringify(first)).not.toMatch(/commit or stash/);
      expect(next.final.merge(planId, candidate)).toEqual(advice); // the log says it is settled now
    }
    expect(w.project()).toEqual(before);
    w.git("restore", "--source=HEAD", "--staged", "--worktree", "src/old.txt");
    expect(next.final.merge(planId, candidate)).toMatchObject({ ok: true });
  });

  it("while git may still be at work: nothing is touched until its lock is gone", async () => {
    const planId = w.finished();
    const candidate = await w.passed(w.runner(), planId);
    begun(planId);
    write(w.repo, { "src/alpha.txt": "alpha\n" });
    writeFileSync(join(w.repo, ".git/index.lock"), "");
    const before = w.project();
    const next = w.runner();
    expect(next.final.recover()).toEqual([]);
    expect(next.final.merge(planId, candidate)).toEqual(refusal(/delete the file index\.lock/));
    expect(w.project()).toEqual(before);
    rmSync(join(w.repo, ".git/index.lock"));
    expect(next.final.merge(planId, candidate)).toMatchObject({ ok: true });
    expect(w.git("status", "--porcelain")).toBe("");
  });

  it("an event that cannot be saved: main holds the plan, and pressing OK again saves it", async () => {
    const planId = w.finished();
    const runner = w.runner();
    const candidate = await w.passed(runner, planId);
    w.db.exec(
      "CREATE TRIGGER no BEFORE INSERT ON events WHEN NEW.type = 'plan_merged' BEGIN SELECT RAISE(ABORT, 'disk full'); END",
    );
    expect(runner.final.merge(planId, candidate)).toEqual(
      refusal(/holds the plan now, but that could not be saved/),
    );
    expect(w.main()).toBe(candidate);
    expect(listLockingTasks(w.db, w.repo, null)).toHaveLength(1);
    w.db.exec("DROP TRIGGER no");
    expect(runner.final.merge(planId, candidate)).toMatchObject({ ok: true, candidate });
    expect(w.events(planId, "plan_merged")).toHaveLength(1);
  });

  it("if it cannot even be written that it begins, nothing moves", async () => {
    const planId = w.finished();
    const runner = w.runner();
    const candidate = await w.passed(runner, planId);
    w.db.exec(
      "CREATE TRIGGER no BEFORE INSERT ON events WHEN NEW.type = 'plan_merge_started' BEGIN SELECT RAISE(ABORT, 'disk full'); END",
    );
    const before = w.project();
    expect(runner.final.merge(planId, candidate)).toEqual(refusal(/disk full/));
    expect(w.project()).toEqual(before);
  });

  it("a project that is gone does not stop the app from starting", async () => {
    const planId = w.finished();
    const runner = w.runner();
    await w.passed(runner, planId);
    begun(planId);
    rmSync(w.repo, { recursive: true });
    const next = w.runner();
    expect(next.final.recover()).toEqual([]);
    expect(view(next, planId).state).toBe("waiting_for_ok");
    // Nobody can see how the merge ended, so the answer and the log say that.
    expect(next.final.drop(planId, w.tip(planId))).toMatchObject({ ok: true, maybeInMain: true });
    expect(w.events(planId, "plan_dropped")[0]!.payload).toMatchObject({ maybeInMain: true });
  });
});

it("a project that was cloned anew does not have the plan's commits: it can still be dropped", () => {
  const planId = w.finished();
  const runner = w.runner();
  const again = w.at("again");
  git(w.dir, "clone", "-q", "--single-branch", "--no-local", w.repo, again);
  rmSync(w.repo, { recursive: true });
  renameSync(again, w.repo);
  expect(runner.final.check(planId)).toMatchObject({ ok: false });
  expect(runner.final.drop(planId, w.tip(planId))).toMatchObject({ ok: true, maybeInMain: false });
  expect(listLockingTasks(w.db, w.repo, null)).toEqual([]);
});

describe("a plan that does not fit on main any more", () => {
  function clashing() {
    const planId = w.finished();
    commitAll(w.repo, { "src/alpha.txt": "the user's\n" });
    return planId;
  }

  it("says what clashes and names both ways out", () => {
    const planId = clashing();
    const before = w.project();
    const runner = w.runner();
    const reason = /does not fit on main as it is now: both changed src\/alpha\.txt; merge plan\//;
    expect(runner.final.check(planId)).toEqual(refusal(reason));
    expect(view(runner, planId)).toMatchObject({
      state: "failed",
      candidate: null,
      reason: expect.stringMatching(WAYS),
    });
    expect(w.project()).toEqual(before);
    expect(w.candidateRefs()).toBe("");
  });

  it("merged by hand: the next check saves that, without checks", () => {
    const planId = clashing();
    const runner = w.runner();
    runner.final.check(planId);
    w.git("merge", "-q", "-X", "ours", "--no-edit", `plan/${planId}`);
    expect(runner.final.drop(planId, w.tip(planId))).toEqual(refusal(/already in main; press Check/));
    w.git("branch", "-D", `plan/${planId}`); // many people tidy up right after a merge
    const mainTip = w.main();
    expect(runner.final.check(planId)).toEqual({ ok: true, inMain: true });
    expect(w.events(planId, "plan_merged").map((e) => e.payload)).toMatchObject([
      { byHand: true, candidate: null, mainBefore: null, mainTip, planTip: w.tip(planId) },
    ]);
    expect(gates()).toEqual([]);
    expect(view(runner, planId)).toMatchObject({ state: "merged", byHand: true });
    expect(listLockingTasks(w.db, w.repo, null)).toEqual([]);
  });

  it("dropped: exactly the work on screen, the branch stays, and it is final", () => {
    const planId = clashing();
    const runner = w.runner();
    const before = w.project();
    expect(runner.final.drop(planId, w.main())).toEqual(refusal(/changed since you looked/));
    expect(listLockingTasks(w.db, w.repo, null)).toHaveLength(1);
    const tip = w.tip(planId);
    expect(runner.final.drop(planId, tip)).toEqual({
      ok: true,
      branch: `plan/${planId}`,
      maybeInMain: false,
    });
    expect(w.project()).toEqual(before);
    expect(listLockingTasks(w.db, w.repo, null)).toEqual([]);
    for (const again of [
      runner.final.check(planId),
      runner.final.merge(planId, tip),
      runner.final.drop(planId, tip),
      runner.start(planId),
    ]) {
      expect(again).toEqual(refusal(/the plan was dropped/));
    }
    expect(view(w.runner(), planId)).toMatchObject({ state: "dropped", planTip: tip });
  });
});

describe("tasks of other plans that want the same file", () => {
  it.each(["merge", "drop"])("start by themselves after the %s, not before", async (how) => {
    const planId = w.finished();
    const other = w.plan("another plan");
    const waiting = w.task(other, "bravo", ["src/alpha.txt"]);
    const runner = w.runner({ builder: { bravo: { "src/alpha.txt": "by bravo\n" } } });
    expect(runner.start(other)).toMatchObject({ ok: true, started: [], queued: [waiting] });
    const candidate = await w.passed(runner, planId);
    expect(w.status(waiting)).toBe("todo");
    if (how === "merge") expect(runner.final.merge(planId, candidate).ok).toBe(true);
    else expect(runner.final.drop(planId, w.tip(planId)).ok).toBe(true);
    await expect.poll(() => w.status(waiting), WAIT).toBe("review");
    const base = w.git("rev-parse", `${getTask(w.db, waiting)!.branch}~1`);
    expect(base).toBe(w.git("rev-parse", "HEAD")); // the new main after a merge
    expect(base === candidate).toBe(how === "merge");
  });
});

describe("what the view says was checked", () => {
  const checked = async (options: Parameters<World["runner"]>[0] = {}, files?: Record<string, string>) => {
    const planId = w.finished(files);
    const runner = w.runner(options);
    expect(view(runner, planId)).toMatchObject({ checks: NOT_CHECKED, mayStillRun: false });
    runner.final.check(planId);
    await settled(runner, planId);
    return { planId, runner };
  };
  const passed = { project: "passed", reviewer: "passed", from: null, findings: null };

  it("passed: also after it went in, but not once main moved", async () => {
    const { planId, runner } = await checked();
    expect(view(runner, planId)).toMatchObject({ checks: passed, mayStillRun: false });
    const main = w.main();
    commitAll(w.repo, { "src/user.txt": "x\n" });
    expect(view(runner, planId).checks).toEqual(NOT_CHECKED);
    w.git("reset", "-q", "--hard", main);
    runner.final.merge(planId, view(runner, planId).candidate!);
    expect(view(runner, planId)).toMatchObject({ state: "merged", checks: passed });
  });

  it("failed checks", async () => {
    const { planId, runner } = await checked({}, { "src/alpha.txt": "broken\n" });
    expect(view(runner, planId).checks).toMatchObject({
      ...{ project: "failed", reviewer: "not_run", from: "checks" },
      findings: expect.stringContaining("CHECK SAYS NO"),
    });
  });

  it.each([
    ["failed", { answer: "FAIL\nbad, must fix" }, "reviewer"],
    ["unclear", { answer: "Looks good to me" }, null],
  ])("reviewer %s", async (result, action, from) => {
    const { planId, runner } = await checked({ reviewer: [action] });
    expect(view(runner, planId).checks).toMatchObject({ project: "passed", reviewer: result, from });
  });

  it("stopped by the user", async () => {
    const planId = w.finished();
    writeFileSync(w.at("gate-waits"), "");
    const runner = w.runner();
    runner.final.check(planId);
    await expect.poll(() => gates().length, WAIT).toBe(1);
    runner.final.stopCheck(planId);
    await settled(runner, planId);
    expect(view(runner, planId).checks).toMatchObject({ project: "stopped", reviewer: "not_run" });
  });

  it.skipIf(process.platform === "win32")("something the checks left running", async () => {
    hostile(`const { spawn } = await import("node:child_process");
      const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: ["ignore", "inherit", "inherit"] });
      child.unref();`);
    vi.mocked(killTree).mockImplementation((pid) => {
      process.kill(-pid, "SIGKILL");
      return { status: 1, output: "failed" };
    });
    const { planId, runner } = await checked();
    expect(view(runner, planId)).toMatchObject({ checks: { project: "unclear" }, mayStillRun: true });
  });
});
