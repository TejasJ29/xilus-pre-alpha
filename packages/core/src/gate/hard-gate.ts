/* eslint-disable security/detect-non-literal-fs-filename -- paths come from our own task record / caller and are checked absolute */
// Hard gates 1 and 3 (SPEC section 8): plain code, no AI. Decides whether a finished
// task may move on to review. It only records the result; it never changes the task's status.
//
// It tests exactly the commit that would be merged: the task branch tip, checked out
// in a fresh scratch worktree. Nothing from the task worktree's disk is used.
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { saveEvent } from "../storage/events.ts";
import type { Database } from "../storage/db.ts";
import { allowedIn } from "../storage/secrets.ts";
import { getTask } from "../storage/tasks.ts";
import { clean, redactSecrets } from "../runner/redact.ts";
import { addDetachedWorktree, discardWorktree } from "../worktree.ts";
import { checkAllowedFiles } from "./allowed-files.ts";
import { assertSafeRef, changedFiles, uncommittedFiles } from "./changed-files.ts";
import { git } from "./git.ts";
import { findSecrets, LOG_FLAGS, secretsText } from "./secret-scan.ts";
import { npmCommand, runChecks, type CheckOptions } from "./run-checks.ts";

export type HardGateOptions = CheckOptions & {
  scratchDir: string; // absolute folder where the fresh checkout is made
  // Install step before the checks. Default: `npm ci` if the branch has a package-lock.json.
  // false = skip; a command = always run that.
  install?: false | { command: string; args: string[] };
};

export type HardGateInput = {
  taskId: string;
  baseRef: string;
  // Where git makes and removes the checkout. Without it that is the task's own worktree, whose .git
  // file the checks (the task's code) could have changed before the checkout is removed.
  projectDir?: string;
};

export type HardGateResult = {
  passed: boolean;
  stage: "hard";
  filesOk: boolean;
  outsideFiles: string[];
  moreFiles: number;
  checksPassed: boolean;
  exitCode: number | null;
  timedOut: boolean;
  outputTail: string;
  commit: string | null; // what was checked out and tested; null if it did not get that far
  // Something the checks started may still be alive in the checkout, which is then kept. This is not
  // a verdict on the work, so `passed` stays what it was; check-work.ts never accepts such a gate.
  mayStillRun: boolean;
};

const MAX_LISTED_FILES = 50;

// File names come from the task's branch, so they are untrusted: clean, shorten and cap them.
export function capFiles(files: string[]): { outsideFiles: string[]; moreFiles: number } {
  return {
    outsideFiles: files.slice(0, MAX_LISTED_FILES).map((p) => clean(redactSecrets(p), 200)),
    moreFiles: Math.max(0, files.length - MAX_LISTED_FILES),
  };
}

function failed(reason: string, extra: Partial<HardGateResult> = {}): HardGateResult {
  return {
    passed: false,
    stage: "hard",
    filesOk: false,
    outsideFiles: [],
    moreFiles: 0,
    checksPassed: false,
    exitCode: null,
    timedOut: false,
    outputTail: clean(redactSecrets(reason), 300),
    commit: null,
    mayStillRun: false,
    ...extra,
  };
}

// Links are removed first, so nothing the checks left behind can lead the delete out of the folder.
function removeScratch(repo: string, dir: string, scratchDir: string): void {
  if (discardWorktree(repo, dir, { worktreesRoot: scratchDir })) return;
  // Only a leftover: it says nothing about the work, and every run gets a folder of its own.
  console.error(`could not remove the folder of the checks ${dir}`);
}

const gateError = (error: unknown, extra: Partial<HardGateResult> = {}) =>
  // Short, cleaned reason only: the log must never hold a stack trace or a secret.
  failed(`gate error: ${error instanceof Error ? error.message : "unknown error"}`, extra);

// Installs dependencies (if needed) and runs the checks inside the fresh checkout.
async function installAndCheck(dir: string, opts: HardGateOptions): Promise<HardGateResult> {
  const timeoutMs = opts.timeoutMs;
  let install = opts.install;
  if (install === undefined && existsSync(join(dir, "package-lock.json"))) {
    // --ignore-scripts: the task's code must not run install scripts before it is reviewed.
    install = npmCommand(["ci", "--ignore-scripts", "--prefer-offline", "--no-audit", "--no-fund"]);
  }
  let leftFromInstall = false;
  if (install) {
    const done = await runChecks(dir, { ...install, timeoutMs, signal: opts.signal });
    leftFromInstall = done.mayStillRun;
    if (!done.passed) {
      return failed("install failed", {
        filesOk: true,
        exitCode: done.exitCode,
        timedOut: done.timedOut,
        mayStillRun: done.mayStillRun,
        outputTail: `install failed:\n${done.outputTail}`.slice(-4000),
      });
    }
  }
  let checks;
  try {
    checks = await runChecks(dir, opts);
  } catch (error) {
    // Not thrown on: the caller has to learn what the install left behind.
    return gateError(error, { filesOk: true, mayStillRun: leftFromInstall });
  }
  return {
    passed: checks.passed,
    stage: "hard",
    filesOk: true,
    outsideFiles: [],
    moreFiles: 0,
    checksPassed: checks.passed,
    exitCode: checks.exitCode,
    timedOut: checks.timedOut,
    outputTail: checks.outputTail,
    commit: null,
    mayStillRun: leftFromInstall || checks.mayStillRun,
  };
}

function checkScratchDir({ scratchDir }: HardGateOptions): void {
  if (!isAbsolute(scratchDir) || !existsSync(scratchDir)) throw new Error("scratch folder missing");
}

// Runs the checks on one commit (or the tip of a branch) in a fresh copy, which is removed after it.
async function testInFreshCopy(repo: string, ref: string, opts: HardGateOptions): Promise<HardGateResult> {
  const fresh = join(opts.scratchDir, randomUUID());
  let inUse = false;
  try {
    // Read before the checks run: they are the task's own code and could change it.
    const commit = git(repo, ["rev-parse", "--verify", `${ref}^{commit}`]).trim();
    addDetachedWorktree(repo, fresh, commit, { worktreesRoot: opts.scratchDir });
    const result = await installAndCheck(fresh, opts);
    inUse = result.mayStillRun;
    return { ...result, commit };
  } finally {
    if (inUse) console.error(`kept ${fresh}: something the checks started may still use it`);
    else removeScratch(repo, fresh, opts.scratchDir);
  }
}

async function evaluate(
  db: Database,
  { taskId, baseRef, projectDir }: HardGateInput,
  opts: HardGateOptions,
): Promise<HardGateResult> {
  const task = getTask(db, taskId);
  if (!task) throw new Error("task not found");
  const dir = task.worktreePath;
  if (!dir || !isAbsolute(dir) || !existsSync(dir)) return failed("task has no usable worktree path");
  if (!task.branch) return failed("task has no branch");
  assertSafeRef(task.branch);
  checkScratchDir(opts);

  // Loose changes would not be part of the merge, so they must not exist at all.
  const loose = uncommittedFiles(dir);
  if (loose.length > 0) {
    return failed("uncommitted changes in worktree", capFiles(loose));
  }

  const changed = changedFiles(dir, baseRef, task.branch);
  if (changed.special.length > 0) {
    return failed("symlink or submodule in changes", capFiles(changed.special));
  }
  const files = checkAllowedFiles(changed.files, task.allowedFiles);
  if (!files.ok) {
    const why = files.reason ?? "checks skipped: changed files outside allowed_files";
    return failed(why, capFiles(files.outsideFiles));
  }

  // Every commit of the task and not only the last state: a key that was taken out again is still there.
  const range = `${baseRef}..${task.branch}`;
  const log = ["-c", "core.quotePath=false", "log", ...LOG_FLAGS, range, "--"];
  const secrets = findSecrets(git(dir, log), allowedIn(db, taskId));
  if (secrets.length > 0) return failed(secretsText(secrets));

  return testInFreshCopy(projectDir ?? dir, task.branch, opts);
}

// Turns an error into a failed result, and saves the result with `facts` added.
async function settleGate(
  db: Database,
  logId: string,
  facts: Record<string, unknown>,
  work: () => Promise<HardGateResult>,
): Promise<HardGateResult> {
  let result: HardGateResult;
  try {
    result = await work();
  } catch (error) {
    result = gateError(error);
  }
  try {
    saveEvent(db, { type: "gate_result", taskId: logId, payload: { ...facts, ...result } });
    return result;
  } catch (error) {
    // A result that is not in the log never counts as a pass, or as a failure of the work. Not
    // thrown, because the caller has to learn about mayStillRun.
    console.error(`could not save the gate result: ${clean(redactSecrets(String(error)), 200)}`);
    const { filesOk, timedOut, commit, mayStillRun } = result;
    return failed("the gate's result could not be saved", { filesOk, timedOut, commit, mayStillRun });
  }
}

export async function runHardGate(
  db: Database,
  input: HardGateInput,
  opts: HardGateOptions,
): Promise<HardGateResult> {
  if (!getTask(db, input.taskId)) throw new Error(`no task with id ${input.taskId}`);
  return settleGate(db, input.taskId, {}, () => evaluate(db, input, opts));
}

const COMMIT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

// The same checks for one commit that belongs to no single task: a whole plan merged with main. There
// is no list of allowed files here; every task of the plan went through runHardGate with its own.
// `logId` and `facts` say in the log what was checked.
export function runCommitGate(
  db: Database,
  input: { logId: string; projectDir: string; commit: string; facts: Record<string, unknown> },
  opts: HardGateOptions,
): Promise<HardGateResult> {
  return settleGate(db, input.logId, input.facts, async () => {
    if (!COMMIT_ID.test(input.commit)) throw new Error("commit must be a full commit id");
    checkScratchDir(opts);
    return testInFreshCopy(input.projectDir, input.commit, opts);
  });
}
