// Takes a plan out of the project's main branch again. History is never rewritten: a new commit on main
// puts the files of the plan back to what they were before it. What came to main later stays. If that
// changed the same files, the app does not guess and the user has to do it with git.
//
// First the project's own checks run on the result, without an AI reviewer. Then the user presses OK. If
// the checks failed, only a separate word of the user (`despiteFailure`) goes past them.
import { mkdirSync } from "node:fs";
import { runCommitGate } from "../gate/hard-gate.ts";
import type { Database } from "../storage/db.ts";
import { planEnd, planLogId, type PlanMerge } from "../storage/plan-final.ts";
import {
  latestUndoCheck,
  listPlansWithOpenUndo,
  listPlansWithOpenUndoCheck,
  openUndo,
  planUndone,
  recordUndoChecked,
  recordUndoCheckStarted,
  recordUndoFailed,
  recordUndone,
  recordUndoStarted,
  undoFailure,
  type UndoFacts,
} from "../storage/plan-undo.ts";
import { getPlan } from "../storage/plans.ts";
import { MAX_RESUMES, recordResumed, resumesInARow } from "../storage/resume.ts";
import { stopJob, stopText, type BuildControl } from "./build-task.ts";
import { gateTrouble } from "./check-steps.ts";
import type { ChecksConfig } from "./check-work.ts";
import { COMMIT_CONFIG } from "./commit-work.ts";
import { plainText, shortReason } from "./findings.ts";
import { isInMain, moveMain, settleMove, type Move } from "./move-main.ts";
import type { PauseNow } from "./pausing.ts";
import type { Places } from "./places.ts";
import {
  filesBetween,
  fullId,
  gitVersionProblem,
  isAncestor,
  isMergeOf,
  makeMerge,
  parentsOf,
  planGit,
  readBranch,
  readGitVersion,
  type PlanRepo,
} from "./plan-branch.ts";
import { forgetCandidate, isCandidateKept, keepCandidate, readTarget, settingsMark } from "./plan-target.ts";
import { projectHead } from "./project.ts";
import { markProject, projectChange } from "./project-watch.ts";
import { fileChanges, projectProblem, whereIs } from "./way-clear.ts";

const USER_STOPPED = "the user stopped the checks";
const SHUTTING_DOWN = "the server is shutting down";
const FINDINGS_CHARS = 8000;

type Refused = { ok: false; kind: "not_found" } | { ok: false; kind: "refused"; reason: string };
const refused = (reason: string): Refused => ({ ok: false, kind: "refused", reason });

// `undone`: nothing is checked, because the plan is out already, by an earlier undo or the user's own.
export type CheckUndoResult = { ok: true; undone: boolean } | Refused;
// `leftover`: files that should be gone and are still on disk, because git could not remove them.
export type UndoResult =
  { ok: true; branch: string; candidate: string; mainBefore: string; leftover: string[] } | Refused;

export type UndoView = {
  state:
    | "not_possible" // see `reason`
    | "needs_check" // never checked, cut off, no clear answer, or main changed since
    | "checking"
    | "waiting_for_ok"
    | "checks_failed" // the user may undo it all the same
    | "undone";
  candidate: string | null; // what the OK is about; for "undone" the commit that took the plan out
  reason: string | null;
  findings: string | null;
};

export type PlanUndo = {
  check: (planId: string) => CheckUndoResult;
  stopCheck: (planId: string) => { ok: true } | Refused;
  // Moves main.
  undo: (planId: string, candidate: string, despiteFailure: boolean) => UndoResult;
  view: (planId: string) => UndoView | null; // null for a plan that is not in main
  running: () => string[];
  recover: () => void; // once at startup, before serving
  resume: () => number; // once at startup: checks that were cut off run again. How many do.
  stopRunning: () => Promise<void>;
};

export type UndoConfig = {
  checks?: ChecksConfig;
  emptyHooksDir?: string;
  gatePlaces: Places;
  pauseNow: PauseNow; // part of every job; these checks use no allowance and never wait for it
};

const BY_HAND = "you brought the plan into main yourself, so the app does not know what to take out";

// The way out when the app cannot do it.
const byGit = ({ candidate }: PlanMerge) => `undo it yourself with git revert -m 1 ${candidate}`;

export function createPlanUndo(db: Database, config: UndoConfig): PlanUndo {
  const running = new Map<string, { control: BuildControl; done: Promise<void> }>();
  let closed = false;

  type Open = { ok: true; repo: PlanRepo; went: PlanMerge };

  function repoFor(planId: string): PlanRepo | null {
    const plan = getPlan(db, planId);
    return plan === null ? null : { projectDir: plan.projectDir, emptyHooksDir: config.emptyHooksDir };
  }

  function openPlan(planId: string): Open | Refused {
    if (closed) return refused(SHUTTING_DOWN);
    const repo = repoFor(planId);
    if (repo === null) return { ok: false, kind: "not_found" };
    const end = planEnd(db, planId);
    if (end?.kind !== "merged") return refused("the plan is not in the main branch");
    if (planUndone(db, planId) !== null) return refused("the plan was undone already");
    if (end.merge === null) return refused(`${BY_HAND}; undo it yourself with git revert`);
    if (running.has(planId)) return refused("the undo is being checked; stop that first, or wait for it");
    return { ok: true, repo, went: end.merge };
  }

  function act<T>(planId: string, work: (open: Open) => T | Refused): T | Refused {
    const open = openPlan(planId);
    if (!open.ok) return open;
    try {
      const project = projectHead(open.repo.projectDir, open.repo.emptyHooksDir);
      return project.ok ? work(open) : refused(project.reason);
    } catch (err) {
      return refused(`the plan could not be undone: ${shortReason(err)}`);
    }
  }

  function tidy(repo: PlanRepo, planId: string): void {
    try {
      forgetCandidate(repo, planId);
    } catch (err) {
      console.error(`could not remove the name of an undo of plan ${planId}: ${shortReason(err)}`);
    }
  }

  // Settles an undo that was begun and never recorded. `left`: what the user should look at first.
  function settle(repo: PlanRepo, planId: string): { undone: boolean; left: string | null } {
    const open = openUndo(db, planId);
    if (open === null) return { undone: false, left: null };
    const { inProject, ...undo } = open;
    const move: Move = { branch: undo.branch, from: undo.mainBefore, to: undo.candidate, inProject };
    if (isInMain(repo, move)) {
      recordUndone(db, planId, undo);
      tidy(repo, planId);
      return { undone: true, left: null };
    }
    const { left, ending } = settleMove(repo, move, "the undo");
    const reason = `undoing the plan was cut off; ${left ?? ending}`;
    recordUndoFailed(db, planId, undo, reason);
    return { undone: false, left: left === null ? null : reason };
  }

  // Main as the plan made it, with every file as before the plan. On no branch.
  function takeOut(repo: PlanRepo, planId: string, { candidate, mainBefore }: PlanMerge): string {
    const tree = planGit(repo, ["rev-parse", "--verify", `${fullId(mainBefore)}^{tree}`]);
    const command = [...COMMIT_CONFIG, "commit-tree", "--no-gpg-sign", "-p", fullId(candidate)];
    return fullId(planGit(repo, [...command, "-m", `Take plan ${planId} out`, fullId(tree)]));
  }

  // The two sides as makeMerge takes them. `files`: what the plan changed in main.
  const sidesOf = (repo: PlanRepo, went: PlanMerge, tip: string, work: string) => ({
    tip,
    commit: work,
    ownFiles: filesBetween(repo, went.candidate, went.mainBefore),
  });

  function check(planId: string): CheckUndoResult {
    return act(planId, ({ repo, went }): CheckUndoResult => {
      const settled = settle(repo, planId);
      if (settled.undone) return { ok: true, undone: true };
      if (settled.left !== null) return refused(settled.left);
      const { checks } = config;
      if (!checks) return refused("checks are not set up");
      const tooOld = gitVersionProblem(readGitVersion(repo));
      if (tooOld !== null) return refused(tooOld);
      const target = readTarget(repo);
      if (!target.ok) return refused(target.reason);
      if (target.branch !== went.branch || !isAncestor(repo, went.candidate, target.tip)) {
        return refused(
          `the merge that brought the plan in is not in the history of ${target.branch}, so the app cannot take it out; undo it by hand`,
        );
      }
      const work = takeOut(repo, planId, went);
      const sides = sidesOf(repo, went, target.tip, work);
      if (sides.ownFiles.length === 0)
        return refused("the plan changed no files, so there is nothing to undo");
      const differs = new Set(filesBetween(repo, went.mainBefore, target.tip));
      if (!sides.ownFiles.some((file) => differs.has(file))) {
        // Each of its files is as before the plan: the user took it out, for example with git revert.
        recordUndone(db, planId, { candidate: target.tip, mainBefore: target.tip, branch: target.branch });
        return { ok: true, undone: true };
      }
      const merge = makeMerge(
        repo,
        sides,
        `Undo plan ${planId}\n\nTakes out what ${went.candidate} brought in.`,
      );
      if (!merge.ok) {
        return refused(
          `the plan cannot be undone by itself: since it came in, ${target.branch} also changed what it had changed (${merge.what}); ${byGit(went)}`,
        );
      }
      const candidate = merge.mergeCommit;
      keepCandidate(repo, planId, candidate);
      const facts = { candidate, work, mainTip: target.tip, branch: target.branch };
      const started = { ...facts, settings: settingsMark(repo) };
      recordUndoCheckStarted(db, planId, started);
      startCheck(planId, repo, started, checks, went);
      return { ok: true, undone: false };
    });
  }

  function startCheck(
    planId: string,
    repo: PlanRepo,
    facts: UndoFacts,
    checks: ChecksConfig,
    went: PlanMerge,
  ): void {
    const control: BuildControl = {
      ...{ stopped: false, stopAgent: () => {} },
      ...{ phase: "checking", pauseNow: config.pauseNow },
    };
    // Begin after the current request has been answered: making a fresh copy takes a moment.
    const done = new Promise<void>((resolve) => setImmediate(resolve))
      .then(() => runCheck(planId, repo, facts, checks, control, went))
      .catch((err: unknown) => ({ result: "again" as const, reason: shortReason(err) }))
      .then((end) => {
        // The app is closing: nothing is saved, so the undo needs a check after the next start.
        if (control.stopped && control.stopReason === undefined) return;
        recordUndoChecked(db, planId, facts.candidate, end);
      })
      .catch((err: unknown) => {
        // Without an end in the log it shows as "needs_check".
        console.error(`could not save the check of an undo of plan ${planId}: ${shortReason(err)}`);
      })
      .finally(() => running.delete(planId));
    running.set(planId, { control, done });
  }

  type CheckEnd = Parameters<typeof recordUndoChecked>[3];

  // Whatever it throws means that the checks say nothing about the undo.
  async function runCheck(
    planId: string,
    repo: PlanRepo,
    { candidate, mainTip, branch, settings }: UndoFacts,
    checks: ChecksConfig,
    control: BuildControl,
    went: PlanMerge,
  ): Promise<CheckEnd> {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the app's own data folder, checked by the task runner
    mkdirSync(checks.scratchDir, { recursive: true });
    const end = await config.gatePlaces.use(control, async (): Promise<CheckEnd> => {
      if (control.stopped) throw new Error(stopText(control));
      const before = markProject(db, repo);
      const stopper = new AbortController();
      control.stopAgent = () => stopper.abort();
      const gate = await runCommitGate(
        db,
        { logId: planLogId(planId), projectDir: repo.projectDir, commit: candidate, facts: { undo: true } },
        { ...checks.gate, scratchDir: checks.scratchDir, signal: stopper.signal },
      );
      if (gate.mayStillRun) {
        const stopped = control.stopped ? `${stopText(control)}; ` : "";
        throw new Error(
          `${stopped}something the project's checks started may still be running; look for it first`,
        );
      }
      if (control.stopped) throw new Error(stopText(control));
      if (readBranch(repo, branch)?.commit !== mainTip) {
        throw new Error(`${branch} changed during the checks; check again`);
      }
      if (!isCandidateKept(repo, planId, candidate) || settingsMark(repo) !== settings) {
        throw new Error(
          "the project's git settings changed during the checks, maybe by the checks themselves; look at them, then check again",
        );
      }
      const change = projectChange(db, repo, before);
      if (change !== null) throw new Error(change);
      // Offline, out of time, or not even started: that says nothing about main without the plan.
      const trouble = gateTrouble(gate);
      if (trouble !== null) throw new Error(`${trouble}; check again, or ${byGit(went)}`);
      if (gate.commit !== candidate)
        throw new Error("the checks did not run on the undo itself; check again");
      if (gate.passed) return { result: "passed" };
      const findings = plainText(gate.outputTail, FINDINGS_CHARS, "end");
      return { result: "failed", reason: "the project's checks fail without the plan", findings };
    });
    if (end === undefined) throw new Error(stopText(control));
    return end;
  }

  function stopCheck(planId: string): { ok: true } | Refused {
    if (closed) return refused(SHUTTING_DOWN);
    if (getPlan(db, planId) === null) return { ok: false, kind: "not_found" };
    const job = running.get(planId);
    if (job === undefined) return refused("the undo is not being checked");
    stopJob(job.control, USER_STOPPED);
    return { ok: true };
  }

  // Must stay free of any wait, like `merge` in finish-plan.ts: only one of two presses wins, and main
  // moves exactly from where it was checked.
  function undo(planId: string, candidate: string, despiteFailure: boolean): UndoResult {
    return act(planId, ({ repo, went }): UndoResult => {
      const earlier = openUndo(db, planId);
      const settled = settle(repo, planId);
      if (settled.undone && earlier !== null) {
        const { branch, mainBefore } = earlier;
        if (earlier.candidate !== candidate) return refused("the plan was undone already");
        return { ok: true, branch, candidate, mainBefore, leftover: [] };
      }
      if (settled.left !== null) return refused(settled.left);

      const checked = latestUndoCheck(db, planId);
      if (checked === null || (checked.result !== "passed" && checked.result !== "failed")) {
        return refused("the undo was not checked; check it first");
      }
      if (checked.candidate !== candidate) return refused("this is not what was checked last; look again");
      if (checked.result === "failed" && !despiteFailure) {
        return refused(
          `${checked.reason ?? "the checks failed"}; confirm that you want to undo it all the same`,
        );
      }
      const target = readTarget(repo);
      if (!target.ok) return refused(target.reason);
      const { mainTip: from, branch, work } = checked;
      if (target.branch !== branch || target.tip !== from) {
        return refused(`${target.branch} changed since the checks; check again`);
      }
      const tooOld = gitVersionProblem(readGitVersion(repo));
      if (tooOld !== null) return refused(tooOld);
      const isOurs =
        parentsOf(repo, work).join() === went.candidate &&
        filesBetween(repo, went.mainBefore, work).length === 0;
      if (!isOurs || !isMergeOf(repo, candidate, sidesOf(repo, went, from, work))) {
        return refused("the checked commit is not exactly main without the plan; check again");
      }
      if (settingsMark(repo) !== checked.settings) {
        return refused("the project's git settings changed since the checks; check again");
      }
      const where = whereIs(repo, branch);
      if (!where.ok) return refused(where.reason);
      const { inProject } = where;
      const changes = fileChanges(repo, from, candidate);
      const problem = inProject ? projectProblem(repo, changes) : null;
      if (problem !== null) {
        // What is in the way may be left from an earlier try. Then that advice comes first, because half
        // an undo should not be committed.
        const failure = undoFailure(db, planId);
        return refused(failure === null ? problem : `${failure}. When that is done: ${problem}`);
      }

      const facts = { candidate, mainBefore: from, branch };
      recordUndoStarted(db, planId, { ...facts, inProject, despiteFailure: checked.result === "failed" });
      const moved = moveMain(repo, { branch, from, to: candidate, inProject }, changes, "undo a plan");
      if (!moved.moved) {
        const reason = `the plan was not undone: ${moved.reason.replace("press OK again", "check again")}`;
        // Not recorded as over: settle looks again once git has let go of the project.
        if (!moved.unsettled) recordUndoFailed(db, planId, facts, reason);
        return refused(reason);
      }
      try {
        recordUndone(db, planId, facts);
      } catch (err) {
        return refused(
          `the plan is out of ${branch}, but that could not be saved (${shortReason(err)}); check again to save it`,
        );
      }
      tidy(repo, planId);
      return { ok: true, branch, candidate, mainBefore: from, leftover: moved.leftover };
    });
  }

  function view(planId: string): UndoView | null {
    const end = planEnd(db, planId);
    if (end?.kind !== "merged") return null;
    const nothing = { candidate: null, reason: null, findings: null };
    const undone = planUndone(db, planId);
    if (undone !== null) return { ...nothing, state: "undone", candidate: undone.candidate };
    if (end.merge === null) return { ...nothing, state: "not_possible", reason: BY_HAND };
    const last = latestUndoCheck(db, planId);
    if (running.has(planId)) return { ...nothing, state: "checking", candidate: last?.candidate ?? null };
    const again = (reason: string | null): UndoView => ({ ...nothing, state: "needs_check", reason });
    if (openUndo(db, planId) !== null)
      return again("undoing the plan was cut off; check again to settle that");
    if (last === null) return again(null);
    if (last.result === "open") return again("the checks were cut off; check again");
    if (last.result === "again") return again(last.reason);
    const repo = repoFor(planId);
    if (repo === null || tipOf(repo, last.branch) !== last.mainTip) {
      return again(`${last.branch} changed since the checks; check again`);
    }
    const { candidate, findings } = last;
    const reason = undoFailure(db, planId, last.eventId) ?? last.reason;
    const state = last.result === "passed" ? "waiting_for_ok" : "checks_failed";
    return { state, candidate, reason, findings };
  }

  function tipOf(repo: PlanRepo, branch: string): string | null {
    try {
      const target = projectHead(repo.projectDir, repo.emptyHooksDir).ok ? readTarget(repo) : null;
      return target?.ok && target.branch === branch ? target.tip : null;
    } catch {
      return null; // an unreadable project counts as changed
    }
  }

  function recover(): void {
    const each = (planIds: string[], work: (repo: PlanRepo, planId: string) => void) => {
      for (const planId of planIds) {
        try {
          const repo = repoFor(planId);
          if (repo !== null) work(repo, planId);
        } catch (err) {
          // The app must start anyway. The next check or OK does the same.
          console.error(`could not settle the undo of plan ${planId}: ${shortReason(err)}`);
        }
      }
    };
    each(listPlansWithOpenUndo(db), (repo, planId) => void settle(repo, planId));
    each(listPlansWithOpenUndoCheck(db), tidy);
  }

  function resume(): number {
    let goingOn = 0;
    for (const planId of listPlansWithOpenUndoCheck(db)) {
      try {
        const repo = repoFor(planId);
        const went = planEnd(db, planId);
        if (repo === null || went?.kind !== "merged" || running.has(planId) || config.pauseNow()) continue;
        const key = `${planLogId(planId)}:undo:${tipOf(repo, went.branch)}`;
        if (resumesInARow(db, key) >= MAX_RESUMES) continue;
        recordResumed(db, key);
        if (check(planId).ok) goingOn += 1;
      } catch (err) {
        console.error(`could not check the undo of plan ${planId} again: ${shortReason(err)}`);
      }
    }
    return goingOn;
  }

  async function stopRunning(): Promise<void> {
    closed = true;
    const jobs = [...running.values()];
    for (const { control } of jobs) stopJob(control);
    await Promise.all(jobs.map((job) => job.done));
  }

  return { check, stopCheck, undo, view, running: () => [...running.keys()], recover, resume, stopRunning };
}
