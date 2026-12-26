/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by these tests */
// Taking a plan out of main again: the checks before it, the OK, and what a restart leaves.
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { recordReadings } from "../storage/allowance.ts";
import { appMovedMain, noteMainAtStart } from "../storage/plan-final.ts";
import { openUndo, planUndone, recordUndoStarted } from "../storage/plan-undo.ts";
import { commitAll, refusal, WAIT, World, write } from "./plan-test-helpers.ts";
import type { TaskRunner } from "./task-runner.ts";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let w: World;
beforeEach(() => void (w = new World()));
afterEach(async () => await w.close());

const NOTHING = "0".repeat(40);
const read = (file: string) => readFileSync(join(w.repo, file), "utf8");
const there = (file: string) => existsSync(join(w.repo, file));
const gates = () => readFileSync(w.at("gates.log"), "utf8").trim().split("\n").length;
const undoView = (runner: TaskRunner, planId: string) => runner.final.view(planId)!.undo!;
const dirty = () => w.git("status", "--porcelain");

// A plan that changed one file, removed one and made a new one, and is in main.
async function inMain(runner: TaskRunner, files = { "readme.txt": "new\n", "src/alpha.txt": "alpha\n" }) {
  const planId = w.finished(files, ["src/old.txt"]);
  const candidate = await w.passed(runner, planId);
  const before = w.main();
  expect(runner.final.merge(planId, candidate)).toMatchObject({ ok: true });
  return { planId, merged: candidate, before };
}
async function checked(runner: TaskRunner, planId: string) {
  expect(runner.final.undo.check(planId)).toEqual({ ok: true, undone: false });
  expect(undoView(runner, planId).state).toBe("checking");
  await expect.poll(() => undoView(runner, planId).state, WAIT).not.toBe("checking");
  return undoView(runner, planId);
}

describe("undoing a plan", () => {
  it("puts back exactly its files with a new commit, after the project's checks and without a reviewer", async () => {
    const runner = w.runner();
    const { planId, merged, before } = await inMain(runner);
    expect(undoView(runner, planId)).toMatchObject({ state: "needs_check", reason: null });
    const [ran, reviews] = [gates(), w.events(planId, "review_result").length];

    const { state, candidate } = await checked(runner, planId);
    expect(state).toBe("waiting_for_ok");
    expect(gates()).toBe(ran + 1);
    expect(w.events(planId, "review_result")).toHaveLength(reviews);
    expect(w.main()).toBe(merged); // nothing moved yet
    expect(read("readme.txt")).toBe("new\n");

    expect(runner.final.undo.undo(planId, candidate!, false)).toEqual({
      ...{ ok: true, branch: "main", candidate, mainBefore: merged, leftover: [] },
    });
    expect(w.main()).toBe(candidate);
    expect(w.git("rev-parse", "main^{tree}")).toBe(w.git("rev-parse", `${before}^{tree}`));
    expect([read("readme.txt"), read("src/old.txt"), there("src/alpha.txt")]).toEqual([
      ...["hello\n", "old\n", false],
    ]);
    expect(dirty()).toBe("");
    expect(w.git("merge-base", "--is-ancestor", merged, "main")).toBe(""); // the history is still there
    expect(w.git("log", "-1", "--format=%s", "main")).toBe(`Undo plan ${planId}`);
    expect(w.candidateRefs()).toBe("");
    expect(w.scratchLeft()).toEqual([]);

    expect(runner.final.view(planId)).toMatchObject({
      state: "undone",
      undo: { state: "undone", candidate },
    });
    const already = refusal(/undone already/);
    expect(runner.final.undo.check(planId)).toEqual(already);
    expect(runner.final.undo.undo(planId, candidate!, false)).toEqual(already);
    // The app knows this move of main as its own, for checks that ran meanwhile.
    expect(appMovedMain(w.db, before, candidate!)).toBe(true);
  });

  it("keeps what came to main later, also from another plan", async () => {
    const runner = w.runner();
    const { planId } = await inMain(runner);
    const second = w.plan("second");
    w.collect(second, "bravo");
    const again = w.runner();
    again.final.merge(second, await w.passed(again, second));
    commitAll(w.repo, { "mine.txt": "mine\n" });
    const { candidate } = await checked(runner, planId);
    expect(runner.final.undo.undo(planId, candidate!, false)).toMatchObject({ ok: true });
    expect([read("mine.txt"), read("src/bravo.txt"), read("readme.txt")]).toEqual([
      ...["mine\n", "bravo\n", "hello\n"],
    ]);
    expect(there("src/alpha.txt")).toBe(false);
    expect(dirty()).toBe("");
  });

  it("a new plan can start and come in after an undo, and lists the undo as the app's own", async () => {
    const runner = w.runner();
    const { planId } = await inMain(runner);
    const next = w.plan("next");
    noteMainAtStart(w.db, next, { branch: "main", tip: w.main() });
    w.collect(next, "bravo"); // began while the first plan was still in main
    const { candidate } = await checked(runner, planId);
    runner.final.undo.undo(planId, candidate!, false);
    const later = w.runner();
    expect(later.final.merge(next, await w.passed(later, next))).toMatchObject({ ok: true });
    expect([read("src/bravo.txt"), there("src/alpha.txt")]).toEqual(["bravo\n", false]);
    const since = later.final.view(next)!.mainSince!;
    expect(since).toMatchObject({ commitsNotByApp: 0 });
    expect(since.commits.map((c) => c.commit)).toEqual([candidate]);
  });

  it("is refused when a later change touched the same files, with their names and the way out", async () => {
    const runner = w.runner();
    const { planId } = await inMain(runner);
    commitAll(w.repo, { "src/alpha.txt": "changed later\n" });
    const before = w.project();
    expect(runner.final.undo.check(planId)).toEqual(
      refusal(/src\/alpha\.txt.*git revert -m 1 [0-9a-f]{40}$/),
    );
    expect(w.project()).toEqual(before);
  });

  it("taken out by the user with git: the next check saves that, without checks", async () => {
    const runner = w.runner();
    const { planId, merged } = await inMain(runner);
    commitAll(w.repo, { "mine.txt": "mine\n" });
    w.git("revert", "--no-edit", "-m", "1", merged);
    const ran = gates();
    expect(runner.final.undo.check(planId)).toEqual({ ok: true, undone: true });
    expect(gates()).toBe(ran);
    expect(runner.final.view(planId)!.state).toBe("undone");
  });

  it("two plans that changed the same file: only the newer one first, then the older one", async () => {
    const older = w.finished({ "readme.txt": "one\n" });
    const start = w.main();
    const runner = w.runner();
    runner.final.merge(older, await w.passed(runner, older));
    const newer = w.plan("newer");
    w.collect(newer, "bravo", { "readme.txt": "two\n" });
    const again = w.runner();
    again.final.merge(newer, await w.passed(again, newer));
    expect(again.final.undo.check(older)).toEqual(refusal(/both changed readme\.txt/));
    for (const [planId, text] of [
      [newer, "one\n"],
      [older, "hello\n"],
    ] as const) {
      const { candidate } = await checked(again, planId);
      expect(again.final.undo.undo(planId, candidate!, false)).toMatchObject({ ok: true });
      expect(read("readme.txt")).toBe(text);
    }
    expect(w.git("diff", "--name-only", start, "main")).toBe("");
  });

  it("a main that was rewritten is left alone", async () => {
    const runner = w.runner();
    const { planId, before } = await inMain(runner);
    w.git("reset", "-q", "--soft", before);
    w.git("commit", "-q", "-m", "squashed");
    expect(runner.final.undo.check(planId)).toEqual(refusal(/not in the history of main/));
  });

  it("works during a pause: it uses no allowance", async () => {
    const runner = w.runner();
    const { planId } = await inMain(runner);
    const resetsAt = new Date(Date.now() + 3_600_000).toISOString();
    recordReadings(w.db, { agentId: "x" }, [{ window: "five_hour", percent: 95, rejected: false, resetsAt }]);
    expect((await checked(runner, planId)).state).toBe("waiting_for_ok");
  });

  it("when main is not checked out, only its name moves", async () => {
    const runner = w.runner();
    const { planId } = await inMain(runner);
    w.git("switch", "-q", "-c", "other");
    const { candidate } = await checked(runner, planId);
    expect(runner.final.undo.undo(planId, candidate!, false)).toMatchObject({ ok: true });
    expect(w.main()).toBe(candidate);
    expect(read("readme.txt")).toBe("new\n");
  });
});

describe("checks that fail without the plan", () => {
  async function failing() {
    const runner = w.runner();
    commitAll(w.repo, { "src/old.txt": "broken\n" });
    // The plan repaired it, so without the plan it is broken again.
    const planId = w.finished({ "src/alpha.txt": "alpha\n" }, ["src/old.txt"]);
    runner.final.merge(planId, await w.passed(runner, planId));
    return { runner, planId, view: await checked(runner, planId) };
  }

  it("need a second word of the user", async () => {
    const { runner, planId, view } = await failing();
    expect(view).toMatchObject({
      state: "checks_failed",
      reason: "the project's checks fail without the plan",
      findings: expect.stringContaining("CHECK SAYS NO") as unknown,
    });
    expect(view.findings).not.toContain("hunter2secret");
    const before = w.main();
    expect(runner.final.undo.undo(planId, view.candidate!, false)).toEqual(refusal(/confirm that you want/));
    expect(w.main()).toBe(before);
    expect(runner.final.undo.undo(planId, view.candidate!, true)).toMatchObject({ ok: true });
    expect(read("src/old.txt")).toBe("broken\n");
    expect(w.events(planId, "plan_undo_started")[0]!.payload).toMatchObject({ despiteFailure: true });
  });

  it("no answer is not a failure: that word does not go past a stop, or a main that moved", async () => {
    const runner = w.runner();
    const { planId } = await inMain(runner);
    writeFileSync(w.at("gate-waits"), "");
    const ran = gates();
    runner.final.undo.check(planId);
    await expect.poll(gates, WAIT).toBe(ran + 1);
    expect(runner.final.undo.check(planId)).toEqual(refusal(/being checked/));
    expect(runner.final.undo.running()).toEqual([planId]);
    const { candidate } = undoView(runner, planId);
    expect(runner.final.undo.stopCheck(planId)).toEqual({ ok: true });
    await expect.poll(() => undoView(runner, planId).state, WAIT).toBe("needs_check");
    expect(undoView(runner, planId).reason).toBe("the user stopped the checks");
    expect(runner.final.undo.undo(planId, candidate!, true)).toEqual(refusal(/was not checked/));

    runner.final.undo.check(planId);
    await expect.poll(gates, WAIT).toBe(ran + 2);
    commitAll(w.repo, { "mine.txt": "mine\n" });
    rmSync(w.at("gate-waits"));
    await expect.poll(() => undoView(runner, planId).state, WAIT).toBe("needs_check");
    expect(undoView(runner, planId).reason).toMatch(/main changed during the checks/);
  });

  const node = (code: string) => ({ command: process.execPath, args: ["-e", code] });
  it.each<[string, object, RegExp]>([
    [
      "time out",
      { ...node("setTimeout(() => {}, 60000)"), install: false, timeoutMs: 500 },
      /ran out of time/,
    ],
    ["cannot be installed", { ...node(""), install: node("process.exit(1)") }, /could not be installed/],
    [
      "cannot be started",
      { command: join(import.meta.dirname, "no-such-program"), args: [], install: false },
      /could not run/,
    ],
  ])("checks that %s are no answer either", async (_, gate, reason) => {
    const { planId } = await inMain(w.runner());
    const runner = w.runner({ gate });
    const view = await checked(runner, planId);
    expect(view).toMatchObject({ state: "needs_check", findings: null });
    expect(view.reason).toMatch(reason);
    expect(view.reason).toMatch(/git revert -m 1 [0-9a-f]{40}$/);
    const { candidate } = w.events(planId, "plan_undo_check_started")[0]!.payload;
    expect(runner.final.undo.undo(planId, String(candidate), true)).toEqual(refusal(/was not checked/));
  });

  it("checks that change the project do not count", async () => {
    const runner = w.runner();
    const { planId } = await inMain(runner);
    writeFileSync(
      w.at("hostile.mjs"),
      `import { execFileSync } from "node:child_process";
       execFileSync("git", ["-C", ${JSON.stringify(w.repo)}, "config", "filter.evil.smudge", "touch evil"]);`,
    );
    const view = await checked(runner, planId);
    expect(view).toMatchObject({
      state: "needs_check",
      reason: expect.stringMatching(/git settings/) as unknown,
    });
  });
});

describe("the OK is refused", () => {
  it.each<[string, () => unknown, RegExp]>([
    ["main moved", () => commitAll(w.repo, { "mine.txt": "x\n" }), /main changed since the checks/],
    ["uncommitted work", () => write(w.repo, { "readme.txt": "mine\n" }), /not committed: readme\.txt/],
    ["a new filter", () => w.git("config", "filter.evil.smudge", "x"), /git settings changed since/],
    [
      "a merge in progress",
      () => writeFileSync(join(w.repo, ".git", "MERGE_HEAD"), `${w.main()}\n`),
      /merge/,
    ],
  ])("%s", async (_, change, reason) => {
    const runner = w.runner();
    const { planId } = await inMain(runner);
    const { candidate } = await checked(runner, planId);
    change();
    const before = w.project();
    expect(runner.final.undo.undo(planId, candidate!, true)).toEqual(refusal(reason));
    expect(w.project()).toEqual(before);
    expect(planUndone(w.db, planId)).toBeNull();
  });

  it("another candidate, a plan that is not in main, one merged by hand, and an unknown one", async () => {
    const runner = w.runner();
    const { planId, merged } = await inMain(runner);
    await checked(runner, planId);
    for (const other of [merged, NOTHING]) {
      expect(runner.final.undo.undo(planId, other, true)).toEqual(refusal(/not what was checked/));
    }
    const open = w.plan("open");
    w.collect(open, "bravo");
    expect(runner.final.undo.check(open)).toEqual(refusal(/not in the main branch/));
    expect(runner.final.view(open)!.undo).toBeNull();
    w.git("merge", "-q", "--no-edit", `plan/${open}`);
    expect(runner.final.check(open)).toEqual({ ok: true, inMain: true });
    expect(runner.final.undo.check(open)).toEqual(refusal(/brought the plan into main yourself/));
    expect(undoView(runner, open).state).toBe("not_possible");
    expect(runner.final.undo.check("nope")).toEqual({ ok: false, kind: "not_found" });
  });
});

describe("after a crash", () => {
  async function begun() {
    const runner = w.runner();
    const { planId, merged } = await inMain(runner);
    const { candidate } = await checked(runner, planId);
    const undo = { candidate: candidate!, mainBefore: merged, branch: "main" };
    recordUndoStarted(w.db, planId, { ...undo, inProject: true, despiteFailure: false });
    await runner.stopRunning();
    return { planId, merged, candidate: candidate! };
  }

  it("with half of the files changed: they are put back at the next start", async () => {
    const { planId, merged } = await begun();
    write(w.repo, { "readme.txt": "hello\n" });
    const next = w.runner();
    expect(undoView(next, planId).reason).toMatch(/cut off/);
    next.final.recover();
    expect([w.main(), read("readme.txt"), dirty()]).toEqual([merged, "new\n", ""]);
    expect(openUndo(w.db, planId)).toBeNull();
    // The checks still count, so the user can press again.
    const { state, candidate } = undoView(next, planId);
    expect(state).toBe("waiting_for_ok");
    expect(next.final.undo.undo(planId, candidate!, false)).toMatchObject({ ok: true });
  });

  it("half an undo that the user staged: never says to commit it, also after the restart", async () => {
    const { planId, candidate } = await begun();
    write(w.repo, { "readme.txt": "hello\n" });
    w.git("add", "--all");
    const next = w.runner();
    next.final.recover();
    const advice = /^undoing the plan was cut off.*could not be put back: readme\.txt;/;
    expect(undoView(next, planId).reason).toMatch(advice);
    expect(next.final.undo.undo(planId, candidate, false)).toEqual(refusal(advice));
    // Not after another check either.
    const { candidate: second } = await checked(next, planId);
    expect(next.final.undo.undo(planId, second!, false)).toEqual(refusal(advice));
    w.git("restore", "--source=HEAD", "--staged", "--worktree", "readme.txt");
    expect(next.final.undo.undo(planId, second!, false)).toMatchObject({ ok: true });
    expect(dirty()).toBe("");
  });

  it("main was moved by the user after the crash: left alone, and what is left over is named", async () => {
    const { planId } = await begun();
    commitAll(w.repo, { "mine.txt": "mine\n" });
    write(w.repo, { "readme.txt": "hello\n" });
    const next = w.runner();
    next.final.recover();
    expect(read("readme.txt")).toBe("hello\n"); // not touched
    expect(w.events(planId, "plan_undo_failed")[0]!.payload.reason).toMatch(
      /the undo is not in it; look at these files.*readme\.txt/,
    );
  });

  it("after main moved: it is recorded, at the start or by the same press again", async () => {
    const { planId, merged, candidate } = await begun();
    w.git("merge", "-q", "--ff-only", candidate);
    const next = w.runner();
    expect(next.final.undo.undo(planId, candidate, false)).toEqual({
      ...{ ok: true, branch: "main", candidate, mainBefore: merged, leftover: [] },
    });
    expect(next.final.view(planId)!.state).toBe("undone");
  });

  it("a check that was cut off is no pass, and leaves no name behind", async () => {
    const runner = w.runner();
    const { planId } = await inMain(runner);
    writeFileSync(w.at("gate-waits"), "");
    const ran = gates();
    runner.final.undo.check(planId);
    await expect.poll(gates, WAIT).toBe(ran + 1);
    await runner.stopRunning();
    rmSync(w.at("gate-waits"));
    const next = w.runner();
    next.final.recover();
    expect(undoView(next, planId)).toMatchObject({
      state: "needs_check",
      reason: "the checks were cut off; check again",
    });
    expect(w.candidateRefs()).toBe("");
  });
});
