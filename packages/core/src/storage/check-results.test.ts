import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NOT_CHECKED, planCheckResults, taskCheckResults } from "./check-results.ts";
import { openDatabase, type Database } from "./db.ts";
import { saveEvent } from "./events.ts";
import { latestPlanCheck, recordPlanCheckFailed, recordPlanCheckStarted } from "./plan-final.ts";
import { secretsPayload } from "./secrets.ts";
import {
  changeTaskStatus,
  createTask,
  endPass,
  getTask,
  recordReviewCompared,
  recordTaskStarted,
} from "./tasks.ts";

const COMMIT = "a".repeat(40);
const NEWER = "b".repeat(40);
let db: Database;
let id: string;

beforeEach(() => {
  db = openDatabase(":memory:");
  id = createTask(db, { goal: "g", allowedFiles: ["a.ts"], acceptanceTest: "t" }).id;
  changeTaskStatus(db, id, "claimed");
  handIn(COMMIT);
});
afterEach(() => db.close());

function handIn(commit: string) {
  if (getTask(db, id)!.status !== "working") recordTaskStarted(db, id, { baseCommit: "0", gitLink: "g" });
  changeTaskStatus(db, id, "review", { details: { commit } });
}
const gate = (more: Record<string, unknown> = {}, logId = id) => {
  const passed = { passed: true, filesOk: true, exitCode: 0, timedOut: false, outputTail: "all fine" };
  saveEvent(db, { type: "gate_result", taskId: logId, payload: { ...passed, commit: COMMIT, ...more } });
};
const red = (more: Record<string, unknown> = {}) =>
  gate({ passed: false, exitCode: 1, outputTail: "CHECK SAYS NO", ...more });
const review = (verdict: string, more: Record<string, unknown> = {}, logId = id) => {
  const payload = { passed: verdict === "pass", verdict, findings: `${verdict}: words`, commit: COMMIT };
  saveEvent(db, { type: "review_result", taskId: logId, payload: { ...payload, ...more } });
};
const results = () => taskCheckResults(db, getTask(db, id)!);
const checks = () => results().checks;
const notRun = { project: "not_run", reviewer: "not_run" };

describe("what was checked of a task", () => {
  it("passed: both, and the reviewer's pass only once it was compared", () => {
    expect(results()).toEqual({ checks: NOT_CHECKED, mayStillRun: false });
    gate();
    review("pass", { toCompare: true });
    expect(checks()).toMatchObject({ project: "passed", reviewer: "not_run" });
    recordReviewCompared(db, id, COMMIT);
    expect(checks()).toEqual({ project: "passed", reviewer: "passed", from: null, findings: null });
  });

  it("failed by the checks: the end of their output, and it stays after the fix rounds ran out", () => {
    red({ outputTail: `${"x".repeat(5000)}\u202eTHE END token=hunter2secret` });
    const found = checks();
    expect(found).toMatchObject({ project: "failed", reviewer: "not_run", from: "checks" });
    expect(found.findings).toHaveLength(3500);
    expect(found.findings).toMatch(/THE END token=\[REDACTED\]$/);
    // The bookkeeping event of a fix round is no review.
    changeTaskStatus(db, id, "working", { reason: "the project's checks failed" });
    expect(checks()).toEqual(found);
    changeTaskStatus(db, id, "blocked", { reason: "gave up" });
    expect(checks()).toEqual(found);
  });

  it("failed by the reviewer", () => {
    gate();
    review("fail");
    changeTaskStatus(db, id, "working", { reason: "the reviewer found problems" });
    expect(checks()).toEqual({
      ...{ project: "passed", reviewer: "failed" },
      ...{ from: "reviewer", findings: "fail: words" },
    });
  });

  it("unclear: no verdict, or checks that did not run to their end", () => {
    gate();
    review("unclear");
    expect(checks()).toEqual({ project: "passed", reviewer: "unclear", from: null, findings: null });
    for (const trouble of [{ exitCode: null }, { filesOk: false }, { outputTail: "install failed:\n" }]) {
      red(trouble);
      expect(checks()).toMatchObject({ project: "unclear", reviewer: "not_run", findings: null });
    }
    gate({ mayStillRun: true });
    expect(results()).toMatchObject({ checks: { project: "unclear" }, mayStillRun: true });
  });

  it("stopped: out of time, by the user, or cut off", () => {
    gate();
    review("unclear", { timedOut: true });
    expect(checks().reviewer).toBe("stopped");
    review("unclear", { stopped: true });
    expect(checks().reviewer).toBe("stopped");
    red({ timedOut: true });
    expect(checks()).toMatchObject({ project: "stopped", from: null });
    red();
    changeTaskStatus(db, id, "blocked", { reason: "the user stopped the checks" });
    expect(checks()).toMatchObject({ project: "stopped", findings: null });
  });

  it("stopped: the app was closed during the checks", () => {
    red();
    saveEvent(db, { type: "error", taskId: id, payload: { kind: "checks_interrupted" } });
    expect(checks().project).toBe("stopped");
  });

  it("only the handed-in commit counts: an older or other one is not_run", () => {
    gate();
    review("pass");
    changeTaskStatus(db, id, "working", { reason: "sent back" });
    handIn(NEWER);
    expect(checks()).toEqual(NOT_CHECKED);
    gate(); // of the old commit
    review("pass");
    expect(checks()).toMatchObject(notRun);
    gate({ commit: NEWER });
    review("pass"); // the old commit again
    expect(checks()).toMatchObject({ project: "passed", reviewer: "not_run" });
    // A refusal before the checks began names no commit.
    red({ commit: null, filesOk: false });
    expect(checks().project).toBe("unclear");
  });

  it("a second try starts from nothing, also for what may still run", () => {
    red({ mayStillRun: true });
    changeTaskStatus(db, id, "blocked", { reason: "r" });
    expect(results().mayStillRun).toBe(true);
    changeTaskStatus(db, id, "claimed");
    expect(checks()).toEqual(NOT_CHECKED);
    handIn(COMMIT);
    expect(results()).toEqual({ checks: NOT_CHECKED, mayStillRun: false });
  });

  it("checking again ends what was found before", () => {
    gate();
    review("pass");
    endPass(db, id);
    expect(checks()).toEqual(NOT_CHECKED);
    red();
    changeTaskStatus(db, id, "blocked", { reason: "r" });
    changeTaskStatus(db, id, "review");
    expect(checks()).toEqual(NOT_CHECKED);
  });

  it("a key or password: no findings, also after a cancel", () => {
    red();
    const payload = secretsPayload([{ file: "a.ts", line: 1 }], ["value"], { kind: "build" });
    changeTaskStatus(db, id, "blocked", { reason: "a key", details: payload });
    const hidden = { project: "failed", from: "checks", findings: null };
    expect(checks()).toMatchObject(hidden);
    changeTaskStatus(db, id, "cancelled");
    expect(checks()).toMatchObject(hidden);
  });
});

describe("what was checked of a plan", () => {
  const plan = "p";
  const log = `plan:${plan}`;
  const facts = { candidate: COMMIT, mainTip: "1", planTip: "2", branch: "main" };
  const start = () => recordPlanCheckStarted(db, plan, { ...facts, settings: "s" });
  const of = (isRunning = false) => planCheckResults(db, plan, latestPlanCheck(db, plan), isRunning);

  it("passed, failed and unclear, only since the newest check", () => {
    expect(of()).toEqual({ checks: NOT_CHECKED, mayStillRun: false });
    start();
    gate({}, log);
    review("pass", { toCompare: true }, log);
    recordReviewCompared(db, log, COMMIT);
    expect(of().checks).toMatchObject({ project: "passed", reviewer: "passed" });
    start();
    expect(of(true).checks).toEqual(NOT_CHECKED);
    gate({}, log);
    review("fail", {}, log);
    recordPlanCheckFailed(db, plan, facts, { reason: "problems", from: "reviewer" });
    expect(of().checks).toMatchObject({ reviewer: "failed", from: "reviewer", findings: "fail: words" });
    start();
    gate({}, log);
    review("unclear", {}, log);
    expect(of(true).checks).toMatchObject({ project: "passed", reviewer: "unclear" });
  });

  it("failed by the checks, but stopped if the user stopped or nobody saved an end", () => {
    start();
    gate({ passed: false, exitCode: 1, outputTail: "NO" }, log);
    expect(of(true).checks).toMatchObject({ project: "failed", findings: "NO" });
    expect(of().checks).toMatchObject({ project: "stopped", findings: null });
    recordPlanCheckFailed(db, plan, facts, { reason: "the user stopped the checks" });
    expect(of().checks.project).toBe("stopped");
  });

  it("something left running, but nothing of an undo's checks", () => {
    start();
    gate({ undo: true, passed: false, mayStillRun: true, commit: NEWER }, log);
    expect(of()).toEqual({ checks: NOT_CHECKED, mayStillRun: false });
    gate({ mayStillRun: true }, log);
    expect(of().mayStillRun).toBe(true);
  });
});
