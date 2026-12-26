// The steps that checking one task (check-work.ts) and checking a whole plan (check-plan.ts) share:
// what a gate's result means, and how the reviewer is asked. The rules are the same for both.
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { HardGateResult } from "../gate/hard-gate.ts";
import { folderMark, removeInstructions } from "../review/own-copy.ts";
import type { ReviewResult } from "../review/run-review.ts";
import type { GoOnWith } from "../storage/pauses.ts";
import { addDetachedWorktree, discardWorktree } from "../worktree.ts";
import { stopText, type BuildControl } from "./build-task.ts";
import { plainText, shortReason } from "./findings.ts";
import { AllowancePaused, passGate } from "./pausing.ts";
import type { PlanRepo } from "./plan-branch.ts";

const FINDINGS_CHARS = 3500;
const SUMMARY_CHARS = 1500;
const REVIEW_TRIES = 2;
export const CHECKS_FAILED = "the project's checks failed";
export const NO_CHECK_SCRIPT =
  'the project has no "check" script in its package.json, so its work cannot be checked';

export type Failure = { from: "checks" | "reviewer"; findings: string };

// Called first after every gate and review. If something may live on, nothing more is started: a task
// is blocked, or stays in 'review' without a pass when the app is closing; a plan's check has failed.
export function checkNothingLeft(control: BuildControl, left: string | null, cause: string | null): void {
  if (left === null) return;
  control.stillRunning = true; // a cancel then leaves the task's folders alone too
  const why = control.stopped ? stopText(control) : cause;
  throw new Error(`${why === null ? "" : `${why}; `}${left} may still be running`);
}

// Why the gate gave no answer about the work itself, or null if the checks ran to their end.
// `outputTail` can hold the task's own text; that can only turn a fix round into a blocked task.
export function gateTrouble(gate: HardGateResult): string | null {
  if (gate.timedOut) return "the project's checks ran out of time";
  if (!gate.filesOk) return `the gate refused to run the checks: ${gate.outputTail}`;
  if (gate.outputTail.startsWith("install failed")) {
    return "the project's packages could not be installed, so its checks could not run";
  }
  return gate.exitCode === null ? "the project's checks could not run to their end" : null;
}

// What a finished gate says about `commit`. Throws when it says nothing that can be trusted.
// `checkValid` throws if what is checked is not wanted or not the same any more.
export function judgeGate(
  control: BuildControl,
  gate: HardGateResult,
  { commit, otherCommit, checkValid }: { commit: string; otherCommit: string; checkValid: () => void },
): { failure: Failure | null; summary: string } {
  const left = gate.mayStillRun ? "something the project's checks started" : null;
  checkNothingLeft(control, left, gateTrouble(gate) ?? (gate.passed ? null : CHECKS_FAILED));
  checkValid();
  const trouble = gateTrouble(gate);
  if (trouble !== null) throw new Error(trouble);
  if (gate.commit !== commit) throw new Error(otherCommit);

  const output = (max: number) => plainText(gate.outputTail, max, "end");
  if (!gate.passed) return { failure: { from: "checks", findings: output(FINDINGS_CHARS) }, summary: "" };
  return { failure: null, summary: `npm run check passed. The end of its output:\n${output(SUMMARY_CHARS)}` };
}

// One reviewer run in a fresh copy of exactly the commit the gate tested, without the files that could
// instruct the reviewer: their names go to `run`. Throws if something else changed the copy meanwhile,
// for example the checks of another task: the verdict is then about something nobody committed.
// The Lead reads such a copy too (team/). `goOnWith`: what a pause just before the run goes on with.
export async function inReviewCopy<T extends { mayStillRun: boolean }>(
  control: BuildControl,
  { projectDir, emptyHooksDir }: PlanRepo,
  scratchDir: string,
  commit: string,
  run: (folder: string, removedFiles: string[]) => Promise<T>,
  goOnWith: GoOnWith = { kind: "check" },
): Promise<T> {
  const folder = join(scratchDir, `review-${randomUUID()}`);
  const place = { worktreesRoot: scratchDir, emptyHooksDir };
  let inUse = false;
  try {
    addDetachedWorktree(projectDir, folder, commit, place);
    const removedFiles = removeInstructions(folder);
    const before = await folderMark(folder);
    // Pressed meanwhile: there was no reviewer to stop yet, so none may start.
    if (control.stopped) throw new Error(stopText(control));
    passGate(control.pauseNow, goOnWith);
    const result = await run(folder, removedFiles);
    inUse = result.mayStillRun;
    // Not when it may still run: the caller has to learn that, and it never counts as a pass.
    if (!inUse && (await markOrNull(folder)) !== before) {
      throw new Error("something changed the reviewer's copy of the work during the review");
    }
    return result;
  } finally {
    // Names only this folder, so the user's own worktrees are never touched.
    if (inUse) console.error(`kept ${folder}: the reviewer, or something it started, may still use it`);
    else if (!discardWorktree(projectDir, folder, place)) {
      console.error(`could not remove the reviewer's folder ${folder}`);
    }
  }
}

// A copy that cannot be read any more was changed too.
const markOrNull = (folder: string) => folderMark(folder).catch(() => null);

// Only a clear PASS passes (null). Without a clear answer the reviewer gets one more try, but not during
// a pause: then Claude may have refused to go on, and the checks run again later.
export async function askReviewer(
  control: BuildControl,
  checkValid: () => void,
  reviewOnce: () => Promise<ReviewResult>,
): Promise<Failure | null> {
  let trouble = "";
  for (let attempt = 1; attempt <= REVIEW_TRIES; attempt++) {
    checkValid();
    let result: ReviewResult | null = null;
    try {
      result = await reviewOnce();
    } catch (err) {
      if (err instanceof AllowancePaused) throw err;
      trouble = shortReason(err);
    }
    if (result?.mayStillRun) {
      const cause = result.timedOut ? "the reviewer ran out of time" : null;
      checkNothingLeft(control, "the reviewer, or something it started,", cause);
    }
    checkValid();
    if (result === null) continue;
    const { verdict, findings, timedOut } = result;
    if (verdict === "pass") return null;
    if (verdict === "fail") return { from: "reviewer", findings: plainText(findings, FINDINGS_CHARS) };
    passGate(control.pauseNow, { kind: "check" });
    trouble = timedOut ? "it ran out of time" : "its answer was not a clear PASS or FAIL from a clean run";
  }
  throw new Error(`the reviewer gave no usable answer, twice: ${trouble}`);
}
