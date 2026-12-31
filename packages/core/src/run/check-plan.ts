// Checks a finished plan as a whole: the hard checks and then the reviewer, both on exactly the
// candidate, which is main and the plan's branch merged. It changes no branch and moves nothing, and
// there are no fix rounds: a failure is shown to the user. The rules are those of check-steps.ts.
import { mkdirSync } from "node:fs";
import { parseRawDiff } from "../gate/changed-files.ts";
import { runCommitGate } from "../gate/hard-gate.ts";
import { runPlanReview } from "../review/run-review.ts";
import type { Database } from "../storage/db.ts";
import {
  planLogId,
  recordPlanCheckFailed,
  recordPlanCheckPaused,
  type PlanCheckFacts,
  type PlanCheckFailure,
} from "../storage/plan-final.ts";
import type { Plan } from "../storage/plans.ts";
import { allowedPlaces } from "../storage/secrets.ts";
import { listPlanTasks, recordReviewCompared, userNotes } from "../storage/tasks.ts";
import { addedCheck, ADDED_CHECK_NOTE } from "./basic-check.ts";
import { stopText, type BuildControl } from "./build-task.ts";
import { askReviewer, CHECKS_FAILED, inReviewCopy, judgeGate } from "./check-steps.ts";
import type { ChecksConfig } from "./check-work.ts";
import { checkFilesOf } from "./check-scripts.ts";
import { shortReason } from "./findings.ts";
import { AllowancePaused } from "./pausing.ts";
import type { Places } from "./places.ts";
import { rawDiff, readBranch, type PlanRepo } from "./plan-branch.ts";
import { differenceText } from "./plan-contents.ts";
import { markProject, projectChange, type ProjectMark } from "./project-watch.ts";
import { broughtAlong, forgetCandidate, isCandidateKept, ownFiles, settingsMark } from "./plan-target.ts";
import { fileChanges, inWords } from "./way-clear.ts";

export type PlanCheckJob = {
  db: Database;
  plan: Plan;
  repo: PlanRepo;
  facts: PlanCheckFacts & { settings: string };
  checks: ChecksConfig;
  control: BuildControl;
  agentPlaces: Places; // shared with the builders
  gatePlaces: Places; // shared with the checks of tasks
};

// A reason that is not about the plan's content: checking again is all there is to do.
class CheckAgain extends Error {}

// What the user can do when a plan does not get through. There are no fix rounds for a whole plan.
export const waysOut = (planBranchName: string, branch: string) =>
  `merge ${planBranchName} into ${branch} yourself with git and then check again, or drop the plan`;

// Called after every wait. The checks are code an agent wrote, and they can reach the project's git
// folder: whatever they changed there, the result does not count then.
// `before`: taken when the gate began. It also shows a main that was moved and put back, and other writers
// in the database.
function checkStillValid(
  { db, control, repo, facts, plan }: PlanCheckJob,
  planBranchName: string,
  before: ProjectMark | null,
): void {
  if (control.stopped) throw new CheckAgain(stopText(control));
  const { branch, mainTip, planTip, candidate, settings } = facts;
  for (const [name, expected] of [
    [branch, mainTip],
    [planBranchName, planTip],
  ] as const) {
    const now = readBranch(repo, name);
    if (now === null || now.isLink || now.commit !== expected) {
      throw new CheckAgain(`${name} changed during the checks (it was at ${expected}); check again`);
    }
  }
  if (!isCandidateKept(repo, plan.id, candidate) || settingsMark(repo) !== settings) {
    throw new CheckAgain(
      "the project's git settings changed during the checks, maybe by the checks themselves; look at them, then check again",
    );
  }
  const change = before === null ? null : projectChange(db, repo, before);
  if (change !== null) throw new CheckAgain(change);
}

type Review = Omit<
  Parameters<typeof runPlanReview>[1],
  "worktreePath" | "worktreesRoot" | "checksSummary" | "removedFiles"
>;

// Everything the reviewer is told. Read before the checks run, so what cannot be reviewed ends early.
function prepareReview({ db, plan, repo, facts }: PlanCheckJob): Review {
  const { mainTip, candidate } = facts;
  const { files, special } = parseRawDiff(rawDiff(repo, mainTip, candidate));
  if (special.length > 0) {
    throw new Error(
      `the plan would bring a link or a submodule into main, which is not allowed: ${inWords(special)}`,
    );
  }
  // Uncommitted work inside a submodule's folder cannot be seen from outside, so it could get lost.
  const submodules = fileChanges(repo, mainTip, candidate).filter((change) => change.isSubmodule);
  if (submodules.length > 0) {
    const names = inWords(submodules.map((change) => change.path));
    throw new Error(`the plan would remove or replace a submodule, which is not allowed: ${names}`);
  }
  const diff = differenceText(repo, mainTip, candidate);
  if (!diff.ok) throw new Error(diff.reason);
  const own = new Set(ownFiles(db, repo, plan.id));
  const others = new Set(broughtAlong(db, repo, plan.id, mainTip));
  const tasks = listPlanTasks(db, plan.id);
  const done = tasks.filter((task) => task.status === "done");
  return {
    logId: planLogId(plan.id),
    facts: { planId: plan.id, ...facts },
    plan: {
      goal: plan.goal,
      tasks: [
        // So that the reviewer does not take the app's own line for something no step asked for.
        ...(addedCheck(db, plan.id) === null
          ? []
          : [
              {
                goal: `${ADDED_CHECK_NOTE} (one "check" script in package.json)`,
                acceptanceTest: "npm run check",
                userNotes: [],
              },
            ]),
        ...done.map(({ id, goal, acceptanceTest }) => ({
          goal,
          acceptanceTest,
          userNotes: userNotes(db, id),
        })),
      ],
    },
    notSecret: [...new Set(done.flatMap(({ id }) => allowedPlaces(db, id)))],
    cancelledTasks: tasks.filter((task) => task.status === "cancelled").map((task) => task.goal),
    commit: candidate,
    changedFiles: files,
    checkFiles: checkFilesOf(repo, mainTip, files),
    notFromTasks: files.filter((file) => others.has(file) || !own.has(file)),
    diff: diff.text,
  };
}

// Null if everything passed.
async function check(job: PlanCheckJob, planBranchName: string): Promise<PlanCheckFailure | null> {
  const { db, plan, repo, facts, checks, control } = job;
  const { candidate } = facts;
  let before: ProjectMark | null = null;
  const checkValid = () => checkStillValid(job, planBranchName, before);
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the app's own data folder, checked by the task runner
  mkdirSync(checks.scratchDir, { recursive: true });
  checkValid();
  const review = prepareReview(job);

  const gate = await job.gatePlaces.use(control, async () => {
    checkValid();
    before = markProject(db, repo);
    const stopper = new AbortController();
    control.stopAgent = () => stopper.abort();
    const { projectDir } = repo;
    const result = await runCommitGate(
      db,
      { logId: planLogId(plan.id), projectDir, commit: candidate, facts: review.facts },
      { ...checks.gate, scratchDir: checks.scratchDir, signal: stopper.signal },
    );
    const otherCommit = "the checks did not run on the plan's own commit";
    return judgeGate(control, result, { commit: candidate, otherCommit, checkValid });
  });
  checkValid();
  if (gate === undefined) throw new CheckAgain(stopText(control)); // cannot happen: a stop threw above
  if (gate.failure !== null) return { reason: CHECKS_FAILED, ...gate.failure };

  control.phase = "reviewing";
  const failure = await job.agentPlaces.use(control, () =>
    askReviewer(control, checkValid, () =>
      inReviewCopy(control, repo, checks.scratchDir, candidate, (folder, removedFiles) =>
        runPlanReview(
          db,
          {
            ...review,
            removedFiles,
            worktreePath: folder,
            worktreesRoot: checks.scratchDir,
            checksSummary: gate.summary,
          },
          checks.reviewer?.command,
          { ...checks.reviewer?.extras, onStart: (stop) => (control.stopAgent = stop) },
        ),
      ),
    ),
  );
  checkValid();
  if (failure) return { reason: "the reviewer found problems", ...failure };
  // askReviewer compared the copy, the project and the database.
  recordReviewCompared(db, planLogId(plan.id), candidate);
  return null;
}

// The log says it when everything passed; every other end is saved here. Never
// rejects.
export async function checkPlan(job: PlanCheckJob, planBranchName: string): Promise<void> {
  const { db, plan, repo, facts, control } = job;
  let failure: PlanCheckFailure | null;
  try {
    failure = await check(job, planBranchName);
  } catch (err) {
    if (err instanceof AllowancePaused) return paused(err.pause);
    // The app is closing: nothing is saved, so the plan needs a check after the next start.
    if (control.stopped && control.stopReason === undefined) return;
    failure = { reason: shortReason(err) };
    if (err instanceof CheckAgain || control.stopped) return finish(failure);
  }
  if (failure !== null) {
    finish({
      ...failure,
      reason: `${failure.reason}; check again, or ${waysOut(planBranchName, facts.branch)}`,
    });
  }

  // No failure and no pass. It runs again from its start, with main as it is then.
  function paused({ window, percent, limit, until }: AllowancePaused["pause"]): void {
    save(() => recordPlanCheckPaused(db, plan.id, { window, percent, limit, until }));
  }

  function finish(end: PlanCheckFailure): void {
    const { candidate, mainTip, planTip, branch } = facts;
    save(() => recordPlanCheckFailed(db, plan.id, { candidate, mainTip, planTip, branch }, end));
  }

  function save(record: () => void): void {
    try {
      record();
      forgetCandidate(repo, plan.id);
    } catch (err) {
      // Without a pass that counts it shows as "needs_check".
      console.error(`could not save the end of the check of plan ${plan.id}: ${shortReason(err)}`);
    }
  }
}
