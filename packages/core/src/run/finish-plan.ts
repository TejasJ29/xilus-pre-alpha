// The end of a plan: check everything together, then bring it into the project's main branch after the
// user's final OK, or give it up. The user can only say OK to a candidate that passed the project's
// checks and the reviewer, and only while main and the plan's branch are where they were then.
//
// The log says how far a plan is (storage/plan-final.ts). Only a running check lives in memory, so
// after a restart a check that was cut off is no pass.
import type { AgentRegistry } from "../agents/registry.ts";
import type { AllowancePause } from "../storage/allowance.ts";
import { NOT_CHECKED, planCheckResults, type Checks } from "../storage/check-results.ts";
import { inTransaction, type Database } from "../storage/db.ts";
import {
  mainAtStart,
  latestPlanCheck,
  listPlansWithOpenCheck,
  listPlansWithOpenMerge,
  openPlanMerge,
  planEnd,
  planLogId,
  planMergeFailure,
  recordPlanCheckFailed,
  recordPlanCheckPaused,
  recordPlanCheckStarted,
  recordPlanDropped,
  recordPlanMerged,
  recordPlanMergedByHand,
  recordPlanMergeFailed,
  recordPlanMergeStarted,
  type PlanCheck,
  type PlanCheckFailure,
  type PlanEnd,
} from "../storage/plan-final.ts";
import { getPlan, type Plan } from "../storage/plans.ts";
import { MAX_RESUMES, recordResumed, resumesInARow } from "../storage/resume.ts";
import { listPlansWithRepeat, repairCount, resetRepairs, savePlanned } from "../storage/repairs.ts";
import { ruleFor } from "./reasons.ts";
import { MAX_SAME_CAUSE, type RepairOptions } from "./repair.ts";
import { insertTask, listPlanTasks, planCollected, type Collected } from "../storage/tasks.ts";
import { stopJob, type BuildControl } from "./build-task.ts";
import { addedCheck } from "./basic-check.ts";
import { checkPlan, waysOut } from "./check-plan.ts";
import { hasCheckScript } from "./check-scripts.ts";
import { NO_CHECK_SCRIPT } from "./check-steps.ts";
import type { ChecksConfig } from "./check-work.ts";
import { movedReason } from "./collect-work.ts";
import { readNote, shortReason } from "./findings.ts";
import { fixTask } from "./fix-plan.ts";
import { isInMain, moveMain, settleMove } from "./move-main.ts";
import type { CannotGoOn, PausedView } from "./paused-tasks.ts";
import { pauseText, type PauseNow } from "./pausing.ts";
import type { Places } from "./places.ts";
import {
  gitVersionProblem,
  hasCommit,
  isAncestor,
  isMergeOf,
  makeMerge,
  readBranch,
  readGitVersion,
  type PlanRepo,
} from "./plan-branch.ts";
import { mainSince, planContents, type MainSince, type PlanContents } from "./plan-contents.ts";
import {
  forgetCandidate,
  keepCandidate,
  ownFiles,
  readTarget,
  settingsMark,
  type Target,
} from "./plan-target.ts";
import { projectHead } from "./project.ts";
import { createPlanUndo, type PlanUndo, type UndoView } from "./undo-plan.ts";
import { fileChanges, projectProblem, whereIs } from "./way-clear.ts";

const USER_STOPPED = "the user stopped the checks";
const SHUTTING_DOWN = "the server is shutting down";

// `pausedUntil`: refused because the user's allowance runs low; the time in ISO 8601, so that a screen can
// show it in the user's own time zone.
export type Refused =
  { ok: false; kind: "not_found" } | { ok: false; kind: "refused"; reason: string; pausedUntil?: string };
const refused = (reason: string): Refused => ({ ok: false, kind: "refused", reason });

// `inMain`: nothing is checked, because the plan is in main already. That is saved now.
export type CheckPlanResult = { ok: true; inMain: boolean } | Refused;
export type StopCheckResult = { ok: true } | Refused;
// `leftover`: files the plan deleted that are still on disk, because git could not remove them.
export type MergePlanResult =
  { ok: true; branch: string; candidate: string; mainBefore: string; leftover: string[] } | Refused;
// `maybeInMain`: bringing it in was cut off earlier, and the project could not be read to see how it ended.
export type DropPlanResult = { ok: true; branch: string; maybeInMain: boolean } | Refused;

export type FixPlanResult =
  { ok: true; taskId: string } | Refused | { ok: false; kind: "invalid"; reason: string };

export type FinalState =
  | "not_finished"
  | "needs_check" // never checked, cut off, or main or the plan's branch changed since
  | "checking"
  | "reviewing"
  | "failed"
  | "waiting_for_ok"
  | "merged"
  | "undone" // was in main, and was taken out again
  | "dropped";

export type FinalView = {
  state: FinalState;
  branch: string | null; // the project's main branch
  candidate: string | null; // what the final OK is about
  mainTip: string | null;
  planTip: string | null; // what giving the plan up is about
  reason: string | null;
  from: "checks" | "reviewer" | null; // who wrote `findings`
  findings: string | null;
  contents: PlanContents | null; // what goes in, or went in
  mainBefore: string | null; // for a merged plan: where main was
  byHand: boolean; // merged by the user with git, without the checks
  // What came to the main branch since the plan began, from anybody. For a merged plan: before it went
  // in. Null if that is not known.
  mainSince: MainSince | null;
  paused: PausedView | null; // its checks wait for the allowance; `state` is "needs_check" then
  undo: UndoView | null; // only for a plan that is, or was, in main
  // What the newest check of the whole plan said. "not_run" if it no longer is about the work as it is
  // now (main or the plan's branch moved), or if the plan did not come in through that check.
  checks: Checks;
  mayStillRun: boolean; // something that check started may still be alive
};

export type PlanFinisher = {
  check: (planId: string) => CheckPlanResult;
  stopCheck: (planId: string) => StopCheckResult;
  // The final OK. Moves main.
  merge: (planId: string, candidate: string) => MergePlanResult;
  // `commit` is the tip of the plan's branch. The branch stays.
  drop: (planId: string, commit: string) => DropPlanResult;
  // Adds one more task that corrects what the last check found, what `note` asks for, or both, and starts
  // it. `commit` is the tip of the plan's branch that the user looked at.
  fix: (planId: string, commit: string, note: string) => FixPlanResult;
  // Only reads. Null if there is no such approved plan.
  view: (planId: string) => FinalView | null;
  // Call once at startup, before serving: settles what the last run was doing to main when it died.
  // Returns the ids of the plans that turned out to be in main.
  recover: () => string[];
  // Runs the checks again that were paused since the app started. For when the pause is over.
  goOnByItself: () => void;
  // The same for all paused checks, after the user pressed Continue.
  continueAll: () => { goingOn: string[]; cannot: CannotGoOn[] };
  undo: Pick<PlanUndo, "check" | "stopCheck" | "undo" | "running">;
  // Call once at startup: checks that were cut off run again. `held`: cut off too often.
  resume: () => { goingOn: number; held: number };
  stopRunning: () => Promise<void>; // refuses everything from then on
};

export type FinisherConfig = {
  checks?: ChecksConfig;
  repair?: RepairOptions; // set: a check that could not run is tried again by itself
  emptyHooksDir?: string;
  agentPlaces: Places;
  gatePlaces: Places;
  isRunning: (taskId: string) => boolean; // an agent, a check or a clean-up of this task
  agents: Pick<AgentRegistry, "find">;
  onTaskAdded: (planId: string) => void; // it may start at once
  onFilesFree: () => void; // tasks of other plans may be able to start now
  onPaused: () => void; // a check has just ended because of a pause, which may be over already
  pauseNow: PauseNow;
  refusedByPause: (pause: AllowancePause) => Refused;
};

type Settled = { now: "merged" | "by hand" } | { now: "not merged"; left: string | null };

const withEarlier = (reason: string, earlier: string | null) =>
  earlier === null ? reason : `${reason} (before that: ${earlier})`;

const endedReason = (end: PlanEnd) =>
  end.kind === "merged" ? `the plan is already in ${end.branch}` : "the plan was dropped";

// Why nothing of this plan may start any more, or null.
export function planEndedReason(db: Database, planId: string): string | null {
  const end = planEnd(db, planId);
  return end === null ? null : endedReason(end);
}

export function createPlanFinisher(db: Database, config: FinisherConfig): PlanFinisher {
  const running = new Map<string, { control: BuildControl; done: Promise<void> }>();
  // What a plan brings only depends on commits, so it is worked out once per set of commits.
  const contentsOf = new Map<string, { key: string; contents: PlanContents }>();
  const sinceOf = new Map<string, { key: string; since: MainSince }>();
  const pausedChecks = new Set<string>(); // the plans whose checks go on by themselves
  const undo = createPlanUndo(db, config);
  const refusals = new Map<string, string>(); // why such a check could not go on, by plan
  const repeats = new Map<string, ReturnType<typeof setTimeout>>(); // checks about to run again, by plan
  let closed = false;

  const repoOf = ({ projectDir }: Plan): PlanRepo => ({ projectDir, emptyHooksDir: config.emptyHooksDir });

  // Why the plan is not finished, or what it collected.
  function finished(planId: string): { ok: true; collected: Collected } | { ok: false; reason: string } {
    const tasks = listPlanTasks(db, planId);
    const open = tasks.filter((task) => task.status !== "done" && task.status !== "cancelled").length;
    if (open > 0) {
      const what = open === 1 ? "1 task is" : `${open} tasks are`;
      return { ok: false, reason: `the plan is not finished: ${what} neither done nor cancelled` };
    }
    const collected = planCollected(db, planId);
    if (collected === null || !tasks.some((task) => task.status === "done")) {
      return { ok: false, reason: "the plan has no finished work" };
    }
    if (tasks.some((task) => config.isRunning(task.id))) {
      return { ok: false, reason: "something of the plan is still ending; try again in a moment" };
    }
    return { ok: true, collected };
  }

  type Open = { ok: true; plan: Plan; repo: PlanRepo; collected: Collected };

  // What checking, merging and dropping all need: a finished plan that has not ended and is not
  // being checked.
  function openPlan(planId: string): Open | Refused {
    if (closed) return refused(SHUTTING_DOWN);
    const plan = getPlan(db, planId);
    if (plan === null) return { ok: false, kind: "not_found" };
    if (plan.status !== "approved") return refused(`the plan is ${plan.status}, so it has no finished work`);
    const ended = planEndedReason(db, planId);
    if (ended !== null) return refused(ended);
    if (running.has(planId)) return refused("the plan is being checked; stop that first, or wait for it");
    const work = finished(planId);
    if (!work.ok) return refused(work.reason);
    return { ok: true, plan, repo: repoOf(plan), collected: work.collected };
  }

  // Whatever goes wrong in here becomes a refusal: nothing was done, or the reason says what was.
  function act<T>(planId: string, what: string, work: (open: Open) => T | Refused): T | Refused {
    const open = openPlan(planId);
    if (!open.ok) return open;
    try {
      return work(open);
    } catch (err) {
      return refused(`${what}: ${shortReason(err)}`);
    }
  }

  function tidy(repo: PlanRepo, planId: string): void {
    try {
      forgetCandidate(repo, planId);
    } catch (err) {
      console.error(`could not remove the name of a candidate of plan ${planId}: ${shortReason(err)}`);
    }
  }

  // After the plan is in main or was given up.
  function ended(repo: PlanRepo, planId: string): void {
    tidy(repo, planId);
    contentsOf.delete(planId);
    sinceOf.delete(planId);
    pausedChecks.delete(planId);
    config.onFilesFree();
  }

  // Settles a merge that was begun and never recorded: the app died, or could not write its log.
  // "merged" and "by hand": main holds the plan, and the log says so now. `left`: the user should look
  // at something first. Throws if it cannot be settled yet.
  function settleOpenMerge({ plan, repo, collected }: Omit<Open, "ok">): Settled {
    const open = openPlanMerge(db, plan.id);
    if (open === null) return { now: "not merged", left: null };
    const { inProject, ...merge } = open;
    const move = { branch: merge.branch, from: merge.mainBefore, to: merge.candidate, inProject };
    const main = readBranch(repo, merge.branch);
    if (isInMain(repo, move)) {
      recordPlanMerged(db, plan.id, merge, collected.tasks);
      ended(repo, plan.id);
      return { now: "merged" };
    }
    if (main !== null && isAncestor(repo, collected.commit, main.commit)) {
      saveMergedByHand(plan, repo, collected, { branch: merge.branch, tip: main.commit });
      return { now: "by hand" };
    }
    const { left, ending } = settleMove(repo, move, "the plan");
    const reason = `bringing the plan into ${merge.branch} was cut off; ${left ?? ending}`;
    recordPlanMergeFailed(db, plan.id, merge, reason);
    return { now: "not merged", left: left === null ? null : reason };
  }

  function saveMergedByHand(
    plan: Plan,
    repo: PlanRepo,
    collected: Collected,
    { branch, tip }: { branch: string; tip: string },
  ): void {
    const { commit: planTip, tasks } = collected;
    recordPlanMergedByHand(db, plan.id, { mainTip: tip, planTip, branch, tasks });
    ended(repo, plan.id);
  }

  // The user may have merged the plan's branch on their own, for example to solve a conflict.
  function isMergedByHand({ plan, repo, collected }: Open, target: Target): boolean {
    if (!target.ok || !isAncestor(repo, collected.commit, target.tip)) return false;
    saveMergedByHand(plan, repo, collected, target);
    return true;
  }

  function check(planId: string, { byApp = false } = {}): CheckPlanResult {
    clearTimeout(repeats.get(planId));
    repeats.delete(planId);
    if (!byApp) resetRepairs(db, planLogId(planId));
    return act(planId, "the plan could not be checked", (open): CheckPlanResult => {
      const { plan, repo, collected } = open;
      const project = projectHead(repo.projectDir, repo.emptyHooksDir);
      if (!project.ok) return refused(project.reason);
      const settled = settleOpenMerge(open);
      if (settled.now !== "not merged") return { ok: true, inMain: true };
      if (settled.left !== null) return refused(settled.left);
      const target = readTarget(repo);
      if (!target.ok) return refused(target.reason);
      if (isMergedByHand(open, target)) return { ok: true, inMain: true };

      const { checks } = config;
      if (!checks) return refused("checks are not set up");
      // The reviewer could not run, so the whole check would be for nothing.
      const pause = config.pauseNow();
      if (pause !== null) return config.refusedByPause(pause);
      const tooOld = gitVersionProblem(readGitVersion(repo));
      if (tooOld !== null) return refused(tooOld);
      const planBranchName = collected.branch;
      const moved = movedReason(planBranchName, readBranch(repo, planBranchName), collected.commit);
      if (moved !== null) return refused(moved);
      // Main need not have one when the plan brings it: the one the app itself added.
      if (!hasCheckScript(repo, target.tip) && addedCheck(db, planId) === null)
        return refused(NO_CHECK_SCRIPT);

      const facts = { mainTip: target.tip, planTip: collected.commit, branch: target.branch };
      const sides = { tip: target.tip, commit: collected.commit, ownFiles: ownFiles(db, repo, planId) };
      const message = `Bring plan ${planId} into ${target.branch}\n\nAll its tasks together, after the user's final OK.`;
      const merge = makeMerge(repo, sides, message);
      if (!merge.ok) {
        const reason = `the plan does not fit on ${target.branch} as it is now: ${merge.what}; ${waysOut(planBranchName, target.branch)}`;
        recordPlanCheckFailed(db, planId, { ...facts, candidate: null }, { reason });
        tidy(repo, planId); // of an earlier check, which does not count any more
        return refused(reason);
      }
      const candidate = merge.mergeCommit;
      keepCandidate(repo, planId, candidate);
      const settings = settingsMark(repo);
      recordPlanCheckStarted(db, planId, { ...facts, candidate, settings });
      pausedChecks.delete(planId);
      startCheck(plan, repo, { ...facts, candidate, settings }, checks, planBranchName);
      return { ok: true, inMain: false };
    });
  }

  // A check that could not run says nothing about the plan, so it runs again by itself, twice at most.
  function repeatLater(planId: string): void {
    const last = latestPlanCheck(db, planId);
    if (!config.repair || last?.failure === null || last === null || planEnd(db, planId) !== null) return;
    const { cause, how } = ruleFor(last.failure.reason);
    if (how !== "recheck") return;
    const { same } = repairCount(db, planLogId(planId), cause);
    if (same >= MAX_SAME_CAUSE) return;
    const wait = config.repair.waitsMs[Math.min(same, config.repair.waitsMs.length - 1)] ?? 0;
    savePlanned(db, planLogId(planId), { cause, how, at: Date.now() + wait, look: false });
    repeatIn(planId, wait);
  }

  function repeatIn(planId: string, ms: number): void {
    const timer = setTimeout(() => {
      repeats.delete(planId);
      if (!closed) check(planId, { byApp: true });
    }, ms);
    timer.unref();
    repeats.set(planId, timer);
  }

  function startCheck(
    plan: Plan,
    repo: PlanRepo,
    facts: Parameters<typeof checkPlan>[0]["facts"],
    checks: ChecksConfig,
    planBranchName: string,
  ): void {
    const { agentPlaces, gatePlaces, pauseNow } = config;
    const control: BuildControl = { stopped: false, stopAgent: () => {}, phase: "checking", pauseNow };
    // Begin after the current request has been answered: making a fresh copy takes a moment.
    const done = new Promise<void>((resolve) => setImmediate(resolve))
      .then(() =>
        checkPlan({ db, plan, repo, facts, checks, control, agentPlaces, gatePlaces }, planBranchName),
      )
      .finally(() => {
        running.delete(plan.id);
        refusals.delete(plan.id);
        if (!closed) repeatLater(plan.id);
        if (closed || !isPaused(plan.id)) return;
        pausedChecks.add(plan.id);
        config.onPaused();
      });
    running.set(plan.id, { control, done });
  }

  const isPaused = (planId: string) =>
    planEnd(db, planId) === null && (latestPlanCheck(db, planId)?.paused ?? null) !== null;

  function goOnByItself(): void {
    for (const planId of pausedChecks) {
      const result = check(planId); // if this throws, the plan is tried again later
      pausedChecks.delete(planId); // if it was refused, it waits for the user
      if (!result.ok && result.kind === "refused") refusals.set(planId, shortReason(result.reason));
    }
  }

  function continueAll(): { goingOn: string[]; cannot: CannotGoOn[] } {
    const goingOn: string[] = [];
    const cannot: CannotGoOn[] = [];
    for (const planId of listPlansWithOpenCheck(db)) {
      if (!isPaused(planId) || running.has(planId)) continue;
      const result = check(planId);
      if (result.ok) goingOn.push(planId);
      else if (result.kind === "refused") cannot.push({ id: planId, kind: "plan", reason: result.reason });
    }
    return { goingOn, cannot };
  }

  function stopCheck(planId: string): StopCheckResult {
    if (closed) return refused(SHUTTING_DOWN);
    if (getPlan(db, planId) === null) return { ok: false, kind: "not_found" };
    if (repeats.has(planId)) {
      clearTimeout(repeats.get(planId));
      repeats.delete(planId);
      resetRepairs(db, planLogId(planId));
      return { ok: true };
    }
    const job = running.get(planId);
    if (job === undefined) {
      const last = latestPlanCheck(db, planId);
      if (last === null || !isPaused(planId)) return refused("the plan is not being checked");
      // Nothing runs: it only must not go on.
      const { candidate, mainTip, planTip, branch } = last;
      recordPlanCheckFailed(db, planId, { candidate, mainTip, planTip, branch }, { reason: USER_STOPPED });
      pausedChecks.delete(planId);
      return { ok: true };
    }
    stopJob(job.control, USER_STOPPED);
    return { ok: true };
  }

  // Why an earlier check says nothing about main and the plan as they are now, or null if it does.
  function changedSince(check: PlanCheck, target: Target, planTip: string | null): string | null {
    if (!target.ok) return target.reason;
    if (target.branch !== check.branch || target.tip !== check.mainTip) {
      return `${target.branch} changed since the checks; check again`;
    }
    return planTip === check.planTip ? null : "the plan's branch changed since the checks; check again";
  }

  // Must stay free of any wait from the first check to the saved event: that is what lets only one
  // of two presses win, and what makes sure that main moves exactly from where it was checked.
  function merge(planId: string, candidate: string): MergePlanResult {
    return act(planId, "the plan could not be brought into the main branch", (open): MergePlanResult => {
      const { plan, repo, collected } = open;
      const project = projectHead(repo.projectDir, repo.emptyHooksDir);
      if (!project.ok) return refused(project.reason);
      const earlier = openPlanMerge(db, planId);
      const settled = settleOpenMerge(open);
      if (earlier !== null && settled.now !== "not merged") {
        const { branch, mainBefore } = earlier;
        if (settled.now === "by hand" || earlier.candidate !== candidate) {
          return refused(`the plan is already in ${branch}`);
        }
        return { ok: true, branch, candidate, mainBefore, leftover: [] };
      }
      if (settled.now === "not merged" && settled.left !== null) return refused(settled.left);

      const passed = latestPlanCheck(db, planId);
      if (passed?.result !== "passed") {
        return refused("the plan has not passed its checks as a whole; check it first");
      }
      if (passed.candidate !== candidate) return refused("the plan was checked again since you looked at it");
      const target = readTarget(repo);
      const planNow = readBranch(repo, collected.branch);
      const planTip = planNow?.isLink ? null : (planNow?.commit ?? null);
      const changed = changedSince(passed, target, planTip === collected.commit ? planTip : null);
      if (changed !== null) return refused(changed);
      const tooOld = gitVersionProblem(readGitVersion(repo));
      if (tooOld !== null) return refused(tooOld);
      const { mainTip: from, branch } = passed;
      const sides = { tip: from, commit: collected.commit, ownFiles: ownFiles(db, repo, planId) };
      if (!isMergeOf(repo, candidate, sides)) {
        return refused("the checked commit is not exactly main and the plan together; check again");
      }
      if (settingsMark(repo) !== passed.settings) {
        return refused("the project's git settings changed since the checks; check again");
      }

      const where = whereIs(repo, branch);
      if (!where.ok) return refused(where.reason);
      const { inProject } = where;
      const changes = fileChanges(repo, from, candidate);
      const problem = inProject ? projectProblem(repo, changes) : null;
      if (problem !== null) {
        // What is in the way may be left from an earlier try. Then that advice comes first, because
        // half a plan should not be committed.
        const earlier = planMergeFailure(db, planId, passed);
        return refused(earlier === null ? problem : `${earlier}. When that is done: ${problem}`);
      }

      const facts = { candidate, mainBefore: from, planTip: collected.commit, branch };
      recordPlanMergeStarted(db, planId, { ...facts, inProject });
      const move = { branch, from, to: candidate, inProject };
      const update = moveMain(repo, move, changes, "bring in a finished plan");
      if (!update.moved) {
        const reason = `the plan is not in ${branch}: ${update.reason}`;
        // Not recorded as over: settleOpenMerge looks again once git has let go of the project.
        if (update.unsettled) return refused(reason);
        recordPlanMergeFailed(db, planId, facts, reason);
        return refused(reason);
      }
      try {
        recordPlanMerged(db, plan.id, facts, collected.tasks);
      } catch (err) {
        // Main stays where it is: the user's files are the new version already. settleOpenMerge
        // makes up for the event.
        return refused(
          `${branch} holds the plan now, but that could not be saved (${shortReason(err)}); press OK again`,
        );
      }
      ended(repo, planId);
      return { ok: true, branch, candidate, mainBefore: from, leftover: update.leftover };
    });
  }

  function fix(planId: string, commit: string, text: string): FixPlanResult {
    const read = readNote(text, { mayBeEmpty: true });
    if (!read.ok) return read;
    const { note } = read;
    const added = act(
      planId,
      "the repair could not be started",
      (open): { ok: true; taskId: string } | Refused => {
        const { repo, collected } = open;
        if (collected.commit !== commit) return refused("the plan's work changed since you looked at it");
        const project = projectHead(repo.projectDir, repo.emptyHooksDir);
        if (!project.ok) return refused(project.reason);
        const settled = settleOpenMerge(open);
        if (settled.now !== "not merged") return refused("the plan is already in the main branch");
        if (settled.left !== null) return refused(settled.left);
        const moved = movedReason(collected.branch, readBranch(repo, collected.branch), collected.commit);
        if (moved !== null) return refused(moved);
        const pause = config.pauseNow();
        if (pause !== null) return config.refusedByPause(pause);

        const last = latestPlanCheck(db, planId);
        // What an older check found may be corrected already.
        const failure = last?.planTip === commit ? last.failure : null;
        const findings =
          failure?.from !== undefined && failure.findings
            ? { from: failure.from, text: failure.findings }
            : null;
        if (note === "" && findings === null) {
          return refused("the last check left nothing to correct; write what should be changed");
        }
        const task = fixTask(
          listPlanTasks(db, planId).filter(({ status }) => status === "done"),
          { note, findings },
        );
        const agent = config.agents.find(task.assignedAgent ?? null);
        if (!agent.ok) return refused(agent.reason);
        const { id } = inTransaction(db, () => insertTask(db, task, null, { planId }));
        pausedChecks.delete(planId);
        return { ok: true, taskId: id };
      },
    );
    if (added.ok) config.onTaskAdded(planId);
    return added;
  }

  function drop(planId: string, commit: string): DropPlanResult {
    return act(planId, "the plan could not be dropped", (open): DropPlanResult => {
      const { repo, collected } = open;
      if (collected.commit !== commit) return refused("the plan's work changed since you looked at it");
      // A project that is gone or broken must not keep a plan from being given up.
      const needed = [collected.commit, openPlanMerge(db, planId)?.candidate ?? collected.commit];
      const isReadable =
        projectHead(repo.projectDir, repo.emptyHooksDir).ok && needed.every((id) => hasCommit(repo, id));
      if (isReadable) {
        if (settleOpenMerge(open).now !== "not merged")
          return refused("the plan is already in the main branch");
        const target = readTarget(repo);
        if (target.ok && isAncestor(repo, collected.commit, target.tip)) {
          return refused(`the plan is already in ${target.branch}; press Check to have that saved`);
        }
      }
      const maybeInMain = openPlanMerge(db, planId) !== null; // settled above if the project is there
      recordPlanDropped(db, planId, { planTip: collected.commit, tasks: collected.tasks, maybeInMain });
      ended(repo, planId);
      return { ok: true, branch: collected.branch, maybeInMain };
    });
  }

  function contents(
    planId: string,
    repo: PlanRepo,
    tips: { mainTip: string; planTip: string; candidate: string | null },
  ): PlanContents | null {
    const key = JSON.stringify(tips);
    const known = contentsOf.get(planId);
    if (known?.key === key) return known.contents;
    try {
      const fresh = planContents(db, repo, planId, tips);
      contentsOf.set(planId, { key, contents: fresh });
      return fresh;
    } catch (err) {
      console.error(`could not list what plan ${planId} brings: ${shortReason(err)}`);
      return null;
    }
  }

  // `mainTip`: up to where. Main and master of one project are never mixed up.
  function cameToMain(planId: string, repo: PlanRepo, branch: string, mainTip: string): MainSince | null {
    const start = mainAtStart(db, planId);
    if (start?.branch !== branch) return null;
    const key = `${start.tip} ${mainTip}`;
    const known = sinceOf.get(planId);
    if (known?.key === key) return known.since;
    try {
      const since = mainSince(db, repo, start.tip, mainTip);
      sinceOf.set(planId, { key, since });
      return since;
    } catch (err) {
      console.error(`could not list what came to ${branch} since plan ${planId} began: ${shortReason(err)}`);
      return null;
    }
  }

  const NOTHING: FinalView = {
    state: "not_finished",
    branch: null,
    candidate: null,
    mainTip: null,
    planTip: null,
    reason: null,
    from: null,
    findings: null,
    contents: null,
    mainBefore: null,
    byHand: false,
    mainSince: null,
    paused: null,
    undo: null,
    checks: NOT_CHECKED,
    mayStillRun: false,
  };

  const failureView = (failure: PlanCheckFailure) => ({
    reason: failure.reason,
    from: failure.from ?? null,
    findings: failure.findings ?? null,
  });

  function endedView(end: PlanEnd, planId: string, repo: PlanRepo): FinalView {
    if (end.kind === "dropped") return { ...NOTHING, state: "dropped", planTip: end.planTip };
    const { planTip, branch, byHand, merge: went } = end;
    const undoing = undo.view(planId);
    const state = undoing?.state === "undone" ? ("undone" as const) : ("merged" as const);
    const base = { ...NOTHING, state, branch, planTip, byHand, undo: undoing };
    if (went === null) return base;
    const { candidate, mainBefore } = went;
    const list = contents(planId, repo, { mainTip: mainBefore, planTip, candidate });
    const since = cameToMain(planId, repo, branch, mainBefore);
    return { ...base, candidate, mainBefore, contents: list, mainSince: since };
  }

  function readTargetSafely(repo: PlanRepo): Target {
    try {
      const project = projectHead(repo.projectDir, repo.emptyHooksDir);
      return project.ok ? readTarget(repo) : project;
    } catch (err) {
      return { ok: false, reason: `the project could not be read: ${shortReason(err)}` };
    }
  }

  // The tip of the plan's branch, if it is where the log says; else null.
  function tipAsCollected(repo: PlanRepo, collected: Collected): string | null {
    try {
      const now = readBranch(repo, collected.branch);
      return now !== null && !now.isLink && now.commit === collected.commit ? now.commit : null;
    } catch {
      return null; // unknown counts as changed
    }
  }

  // What the newest check said. Only shown if `isAboutIt` says it is about what the user sees now.
  function checkResults(
    planId: string,
    isAboutIt: (check: PlanCheck) => boolean,
  ): Pick<FinalView, "checks" | "mayStillRun"> {
    const last = latestPlanCheck(db, planId);
    const results = planCheckResults(db, planId, last, running.has(planId));
    if (last !== null && isAboutIt(last)) return results;
    return { checks: NOT_CHECKED, mayStillRun: results.mayStillRun };
  }

  // State, reason and findings of a finished plan that has not ended and is not being checked.
  function checkedView(
    planId: string,
    repo: PlanRepo,
    target: Target,
    collected: Collected,
  ): Partial<FinalView> & { state: FinalState } {
    const last = latestPlanCheck(db, planId);
    if (last === null) return { state: "needs_check", reason: target.ok ? null : target.reason };
    if (last.paused !== null) {
      const pause = config.pauseNow() ?? last.paused;
      const goesOn = pausedChecks.has(planId) ? ("by_itself" as const) : ("on_continue" as const);
      const why = refusals.get(planId) ?? null;
      const reason = why === null ? pauseText(pause) : `the checks could not go on after the pause: ${why}`;
      return { state: "needs_check", reason, paused: { ...pause, goesOn, why } };
    }
    if (last.result === "open") {
      return { state: "needs_check", reason: "the checks were cut off; check again" };
    }
    if (openPlanMerge(db, planId) !== null) {
      const reason = `bringing the plan into ${last.branch} was cut off; press OK again to settle that`;
      return { state: "waiting_for_ok", candidate: last.candidate, reason };
    }
    const changed = changedSince(last, target, tipAsCollected(repo, collected));
    if (last.failure !== null) {
      const failure = failureView(last.failure);
      if (changed === null) return { state: "failed", candidate: last.candidate, ...failure };
      return { state: "needs_check", ...failure, reason: withEarlier(changed, failure.reason) };
    }
    const reason = planMergeFailure(db, planId, last);
    if (changed !== null) return { state: "needs_check", reason: withEarlier(changed, reason) };
    return { state: "waiting_for_ok", candidate: last.candidate, reason };
  }

  function view(planId: string): FinalView | null {
    const plan = getPlan(db, planId);
    if (plan?.status !== "approved") return null;
    const repo = repoOf(plan);
    const end = planEnd(db, planId);
    if (end !== null) {
      // Not when merged by hand: none of the app's checks ran on what is in main then.
      const wentIn = end.kind === "merged" ? end.merge?.candidate : undefined;
      const results = checkResults(planId, (check) => check.candidate === wentIn);
      return { ...endedView(end, planId, repo), ...results };
    }

    const collected = planCollected(db, planId);
    const target = readTargetSafely(repo);
    const tips = {
      branch: target.ok ? target.branch : null,
      mainTip: target.ok ? target.tip : null,
      planTip: collected?.commit ?? null,
    };
    const job = running.get(planId);
    const work = finished(planId);
    let now: Partial<FinalView> & { state: FinalState };
    if (job !== undefined) {
      const checked = latestPlanCheck(db, planId);
      const candidate = checked?.mainTip === tips.mainTip ? checked?.candidate : null;
      now = { state: job.control.phase === "reviewing" ? "reviewing" : "checking", candidate };
    } else if (!work.ok) now = { state: "not_finished", reason: work.reason };
    else now = checkedView(planId, repo, target, work.collected);
    if (repeats.has(planId) && now.state === "failed") {
      now = { ...now, state: "checking", reason: null };
    }

    // A candidate is only shown with the main it was made from; otherwise the list is an outlook.
    const candidate = now.candidate ?? null;
    const list =
      tips.mainTip === null || tips.planTip === null
        ? null
        : contents(planId, repo, { mainTip: tips.mainTip, planTip: tips.planTip, candidate });
    const since = target.ok ? cameToMain(planId, repo, target.branch, target.tip) : null;
    const results = checkResults(planId, (check) => {
      const tip = collected === null ? null : tipAsCollected(repo, collected);
      return changedSince(check, target, tip) === null;
    });
    return { ...NOTHING, ...tips, ...now, ...results, candidate, contents: list, mainSince: since };
  }

  function recover(): string[] {
    const inMain: string[] = [];
    const each = (planIds: string[], work: (plan: Plan) => void) => {
      for (const planId of planIds) {
        try {
          const plan = getPlan(db, planId);
          if (plan !== null) work(plan);
        } catch (err) {
          // The app must start anyway. Pressing OK again does the same.
          console.error(`could not settle the end of plan ${planId}: ${shortReason(err)}`);
        }
      }
    };
    each(listPlansWithOpenMerge(db), (plan) => {
      const collected = planCollected(db, plan.id);
      if (collected === null) return;
      const { now } = settleOpenMerge({ plan, repo: repoOf(plan), collected });
      if (now !== "not merged") inMain.push(plan.id);
    });
    each(listPlansWithOpenCheck(db), (plan) => tidy(repoOf(plan), plan.id));
    undo.recover();
    return inMain;
  }

  // A check without an end in the log was cut off. One that waits for the allowance goes on after it.
  function resume(): { goingOn: number; held: number } {
    const count = { goingOn: 0, held: 0 };
    for (const planId of listPlansWithOpenCheck(db)) {
      try {
        if (isPaused(planId)) {
          pausedChecks.add(planId);
          continue;
        }
        const last = latestPlanCheck(db, planId);
        if (last === null || running.has(planId) || openPlanMerge(db, planId) !== null) continue;
        const key = `${planLogId(planId)}:${last.mainTip}:${last.planTip}`;
        if (resumesInARow(db, key) >= MAX_RESUMES) {
          count.held += 1;
          continue;
        }
        recordResumed(db, key);
        // During a pause it cannot run: then it waits like a paused one.
        const pause = config.pauseNow();
        if (pause !== null) {
          recordPlanCheckPaused(db, planId, pause);
          pausedChecks.add(planId);
        } else if (check(planId).ok) count.goingOn += 1;
      } catch (err) {
        console.error(`could not check plan ${planId} again: ${shortReason(err)}`);
      }
    }
    // A repeat that was planned and did not happen before the app closed.
    for (const planId of listPlansWithRepeat(db)) {
      if (!running.has(planId) && planEnd(db, planId) === null)
        repeatIn(planId, config.repair?.waitsMs[0] ?? 0);
    }
    count.goingOn += undo.resume();
    return count;
  }

  async function stopRunning(): Promise<void> {
    closed = true;
    pausedChecks.clear();
    for (const timer of repeats.values()) clearTimeout(timer);
    repeats.clear();
    const jobs = [...running.values()];
    for (const { control } of jobs) stopJob(control);
    // Each one settles, at the latest a grace time after the stop (see run-agent.ts).
    await Promise.all([...jobs.map((job) => job.done), undo.stopRunning()]);
  }

  return {
    ...{ check, stopCheck, merge, fix, drop, view, recover, goOnByItself, continueAll, undo },
    resume,
    stopRunning,
  };
}
