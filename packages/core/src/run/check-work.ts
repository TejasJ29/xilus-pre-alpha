// Checks the work a builder handed in: first the hard gate, then the reviewer, then the Lead decides. A
// failure goes back to the same agent as a fix round. What the Lead accepts is collected by the task
// runner. What it cannot decide stays in 'review' for the user. Nothing here merges, and nothing here
// changes what the gate accepts.
import { mkdirSync } from "node:fs";
import { isAbsolute } from "node:path";
import { parseRawDiff } from "../gate/changed-files.ts";
import { runHardGate, type HardGateOptions } from "../gate/hard-gate.ts";
import { runReview, type ReviewExtras, type ReviewResult } from "../review/run-review.ts";
import { approvalMode } from "../storage/approval-mode.ts";
import type { Database } from "../storage/db.ts";
import { MAX_FIX_ROUNDS } from "../storage/task-states.ts";
import { pausePayload } from "../storage/pauses.ts";
import { allowedPlaces } from "../storage/secrets.ts";
import {
  changeTaskStatus,
  checksPassed,
  getTask,
  recordCheckRun,
  latestSubmission,
  recordReviewCompared,
  userNotes,
  type SubmittedWork,
  type Task,
} from "../storage/tasks.ts";
import type { LeadConfig } from "../team/ask-lead.ts";
import { findNestedGit, gitIn, gitLinkProblem } from "../worktree.ts";
import {
  AgentUnusable,
  fixTask,
  settle,
  stillRunningNote,
  stopText,
  type BuildConfig,
  type BuildControl,
} from "./build-task.ts";
import { askForDecision, isLeftToUser, takeBack, waitingCorrection } from "./ask-for-decision.ts";
import { checkFilesOf, hasCheckScript } from "./check-scripts.ts";
import {
  askReviewer,
  CHECKS_FAILED,
  inReviewCopy,
  judgeGate,
  NO_CHECK_SCRIPT,
  type Failure,
} from "./check-steps.ts";
import { shortReason } from "./findings.ts";
import { AllowancePaused } from "./pausing.ts";
import type { Places } from "./places.ts";
import { taskDifference } from "./plan-contents.ts";
import { changeOfMain, markProject, projectChange, type ProjectMark } from "./project-watch.ts";

export type ChecksConfig = {
  scratchDir: string; // absolute; fresh copies of the work are made here and removed again
  // Set: the Lead accepts finished tasks in place of the user, and agents can write to each other
  // through the app. Without it every task waits for the user.
  lead?: LeadConfig;
  // The rest is only for tests.
  gate?: Pick<HardGateOptions, "command" | "args" | "timeoutMs" | "install">;
  reviewer?: { command: string; extras: Omit<ReviewExtras, "onStart"> };
};

export type CheckJob = {
  db: Database;
  taskId: string;
  projectDir: string;
  config: BuildConfig;
  checks: ChecksConfig;
  control: BuildControl;
  agentPlaces: Places; // shared with the builders
  gatePlaces: Places;
  knownFolder: boolean; // the task's worktree was made since this server started
};

export type Work = SubmittedWork & { task: Task; branch: string; worktreePath: string };

// Reads what was handed in, and throws if it is not there to be checked.
function readWork({ db, taskId }: CheckJob): Work {
  const task = getTask(db, taskId);
  const work = latestSubmission(db, taskId);
  if (!task?.branch || !task.worktreePath || work === null) {
    throw new Error("the log does not say which work to check");
  }
  return { ...work, task, branch: task.branch, worktreePath: task.worktreePath };
}

// The commit a task's branch points to now. Git runs in the project folder, which no agent works in.
export function branchCommit(projectDir: string, branch: string, emptyHooksDir?: string): string {
  return gitIn(projectDir, ["rev-parse", "--verify", `refs/heads/${branch}^{commit}`], emptyHooksDir).trim();
}

export const BRANCH_MOVED = "the task's branch was changed by something else";

function checkBranch({ projectDir, config }: CheckJob, work: Work): void {
  const tip = branchCommit(projectDir, work.branch, config.emptyHooksDir);
  if (tip !== work.commit) throw new Error(BRANCH_MOVED);
}

// Called after every wait: meanwhile the user may have stopped or cancelled the task, or something
// may have moved the branch.
function checkStillValid(job: CheckJob, work: Work): void {
  const { db, control } = job;
  if (control.stopped) throw new Error(stopText(control));
  if (getTask(db, work.task.id)?.status !== "review") throw new Error("the task is not in review any more");
  checkBranch(job, work);
}

export const repoOf = ({ projectDir, config }: CheckJob) => ({
  projectDir,
  emptyHooksDir: config.emptyHooksDir,
});

// Also after a gate and a review: what the checks changed behind the app's back must not end as a pass.
// First, because a changed database could also show another status.
function checkUntouched(
  job: CheckJob,
  work: Work,
  before: ProjectMark,
  options?: { exceptMain: boolean },
): void {
  if (!job.control.stopped) {
    const change = projectChange(job.db, repoOf(job), before, options);
    if (change !== null) throw new Error(change);
  }
  checkStillValid(job, work);
}

// Must come before anything runs git in the builder's folder (see commit-work.ts). The checks are the
// task's own code, so what was fine before a gate may not be fine after it.
export function checkFolder(work: Pick<Work, "worktreePath" | "gitLink">): void {
  const linkProblem = gitLinkProblem(work.worktreePath, work.gitLink);
  if (linkProblem !== null) throw new Error(linkProblem);
  if (findNestedGit(work.worktreePath) !== null) {
    throw new Error("there is a git repository inside the worktree");
  }
}

type GateEnd = { failure: Failure | null; summary: string; before: ProjectMark };

async function runGate(job: CheckJob, work: Work): Promise<GateEnd> {
  const { db, control, checks, projectDir } = job;
  checkStillValid(job, work);
  checkFolder(work); // the gate runs git there
  // Taken now and not before the wait for a place: what happened until here was not these checks.
  const before = markProject(db, repoOf(job));

  const stopper = new AbortController();
  control.stopAgent = () => stopper.abort();
  const gate = await runHardGate(
    db,
    { taskId: work.task.id, baseRef: work.baseCommit, projectDir },
    { ...checks.gate, scratchDir: checks.scratchDir, signal: stopper.signal },
  );
  const end = judgeGate(control, gate, {
    commit: work.commit,
    otherCommit: BRANCH_MOVED,
    checkValid: () => {
      checkUntouched(job, work, before);
      // Also after a pass: checks that tamper with the builder's folder are not to be trusted.
      checkFolder(work);
    },
  });
  return { ...end, before };
}

export function changedFiles({ projectDir, config }: CheckJob, work: Work): string[] {
  const range = `${work.baseCommit}...${work.commit}`;
  const args = ["diff", "--raw", "--no-renames", "--ignore-submodules=none", "-z", range, "--"];
  return parseRawDiff(gitIn(projectDir, args, config.emptyHooksDir)).files;
}

function reviewOnce(job: CheckJob, work: Work, summary: string): Promise<ReviewResult> {
  const { db, control, checks } = job;
  const files = changedFiles(job, work);
  const repo = repoOf(job);
  const difference = taskDifference(repo, work);
  return inReviewCopy(control, repo, checks.scratchDir, work.commit, (folder, removedFiles) =>
    runReview(
      db,
      {
        taskId: work.task.id,
        worktreePath: folder,
        worktreesRoot: checks.scratchDir,
        commit: work.commit,
        changedFiles: files,
        checkFiles: checkFilesOf(repo, work.baseCommit, files),
        checksSummary: summary,
        userNotes: userNotes(db, work.task.id),
        notSecret: allowedPlaces(db, work.task.id),
        difference,
        removedFiles,
      },
      checks.reviewer?.command,
      { ...checks.reviewer?.extras, onStart: (stop) => (control.stopAgent = stop) },
    ),
  );
}

// Why the agent must not work in its folder again, or null if it may.
export function noFixReason({ knownFolder, config }: CheckJob, { mayStillRun, task }: Work): string | null {
  if (!knownFolder) return "the app was restarted, so its agent cannot go on in that folder";
  if (mayStillRun) return "something its agent started may still be working in that folder";
  const agent = config.agents.find(task.assignedAgent, { isUnderWay: true });
  return agent.ok ? null : agent.reason;
}

type TaskFailure = Failure | { from: "lead"; findings: string };

const FAILED = {
  checks: CHECKS_FAILED,
  reviewer: "the reviewer found problems",
  lead: "the Lead wants a correction",
};

// Gives failed work back to its agent. True if new work was handed in, which must be checked again.
async function fixRound(job: CheckJob, work: Work, failure: TaskFailure): Promise<boolean> {
  const { db, control, config } = job;
  const { id, failedReviews } = work.task;
  const reason = FAILED[failure.from];
  if (failedReviews >= MAX_FIX_ROUNDS) {
    // The state rules turn this one into 'blocked' (task-states.ts).
    const details = { handOver: "failed_rounds", ...stillRunningNote(control) };
    const after = `${reason}, also after ${MAX_FIX_ROUNDS} fix rounds`;
    changeTaskStatus(db, id, "working", { reason: after, details });
    return false;
  }
  checkFolder(work);
  const noFix = noFixReason(job, work);
  if (noFix !== null) {
    const agent = config.agents.find(work.task.assignedAgent, { isUnderWay: true });
    throw agent.ok ? new Error(`${reason}; ${noFix}`) : new AgentUnusable(`${reason}; ${noFix}`);
  }
  const handedIn = await job.agentPlaces.use(control, async () => {
    if (failure.from === "lead" && approvalMode(db) === "manual") return undefined;
    control.endLead = undefined; // from here on the agent works, and the switch to Manual is not about that
    checkStillValid(job, work);
    checkFolder(work); // again: waiting for a place can take long
    const task = changeTaskStatus(db, id, "working", { reason });
    return fixTask(db, task, config, control, { ...work, ...failure, round: task.failedReviews });
  });
  // Stopped while it waited for a place: still in review, so the caller settles it.
  if (handedIn === undefined) {
    checkStillValid(job, work);
    takeBack(job, work, failure.findings); // not stopped: so the user switched to Manual meanwhile
  }
  return handedIn === true;
}

// The fix round for work the user sent back. The task is 'working' already, also while this waits for
// a free place, so whatever goes wrong blocks it. Never rejects. True if new work was handed in.
export function fixForUser(job: CheckJob, task: Task, note: string): Promise<boolean> {
  const { db, control, config } = job;
  return settle(db, task, control, async () => {
    const work = readWork(job);
    const ran = await job.agentPlaces.use(control, async () => {
      checkBranch(job, work);
      checkFolder(work);
      await fixTask(db, task, config, control, { ...work, from: "user", findings: note, round: 0 });
      return true;
    });
    if (ran === undefined) throw new Error(stopText(control)); // stopped while it waited
  });
}

// "again": there is new work to check. "approve": the Lead accepts the commit.
type Checked = { next: "again" | "over" } | { next: "approve"; commit: string };

async function checkOnce(job: CheckJob): Promise<Checked> {
  const { control } = job;
  const work = readWork(job);
  control.phase = "checking";
  // Looks at the commit the task started from: a builder cannot be asked to repair a project that
  // never had checks.
  if (!hasCheckScript(repoOf(job), work.baseCommit)) throw new Error(NO_CHECK_SCRIPT);
  const gate = await job.gatePlaces.use(control, () => runGate(job, work));
  checkStillValid(job, work);
  if (gate === undefined) return { next: "over" }; // cannot happen: only a stop gives this, and that threw above
  if (gate.failure !== null) return fix(job, work, gate.failure);

  control.phase = "reviewing";
  const failure = await job.agentPlaces.use(control, () =>
    askReviewer(
      control,
      () => checkUntouched(job, work, gate.before),
      async () => reviewOnce(job, work, gate.summary),
    ),
  );
  checkStillValid(job, work);
  if (failure) return fix(job, work, failure);
  // askReviewer compared the copy, the project and the database.
  recordReviewCompared(job.db, work.task.id, work.commit);
  return decide(job, work, gate.before);
}

const fix = async (job: CheckJob, work: Work, failure: TaskFailure): Promise<Checked> => ({
  next: (await fixRound(job, work, failure)) ? "again" : "over",
});

// The Lead's part, for work that passed. Nothing happens here when the user accepts every task.
async function decide(job: CheckJob, work: Work, before: ProjectMark): Promise<Checked> {
  const { db, control, checks } = job;
  if (checks.lead === undefined || isLeftToUser(job, work) || approvalMode(db) === "manual") {
    return { next: "over" };
  }
  control.phase = "lead_deciding";
  const look = {
    // The checks are over and were compared with `before` already, and the Lead only reads. So a commit of
    // the user on main is no reason to block the work: it only ends the Lead's say.
    checkValid: () => checkUntouched(job, work, before, { exceptMain: true }),
    changeOfMain: () => changeOfMain(db, repoOf(job), before),
  };
  const said = waitingCorrection(job, work) ?? (await askForDecision(job, work, checks.lead, look));
  if (said?.decision === "change") return fix(job, work, { from: "lead", findings: said.text });
  return said?.decision === "approve" ? { next: "approve", commit: work.commit } : { next: "over" };
}

// For work that passed already and that nobody has decided on.
function decideOnce(job: CheckJob): Promise<Checked> {
  const work = readWork(job);
  checkStillValid(job, work);
  return decide(job, work, markProject(job.db, repoOf(job)));
}

// Checks a task in 'review' until it passed, or is blocked. Gives the commit the Lead accepts, or null.
// Never rejects. Work that passed already is not checked again: it only needs the decision.
export async function checkTask(job: CheckJob): Promise<string | null> {
  const { db, taskId, control, checks } = job;
  try {
    if (!isAbsolute(checks.scratchDir)) throw new Error("the scratch folder must be an absolute path");
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the app's own data folder
    mkdirSync(checks.scratchDir, { recursive: true });
    if (getTask(db, taskId)?.status === "review" && !checksPassed(db, taskId)) {
      recordCheckRun(db, taskId, "running");
    }
    const next = () => (checksPassed(db, taskId) ? decideOnce(job) : checkOnce(job));
    let checked = await next();
    while (checked.next === "again") checked = await next();
    return checked.next === "approve" ? checked.commit : null;
  } catch (err) {
    const reason = shortReason(err);
    try {
      if (getTask(db, taskId)?.status !== "review") return null; // cancelled, or already settled
      const paused = err instanceof AllowancePaused ? pausePayload(err.pause) : null;
      // The app is closing. The work is fine: it is checked again at the next start.
      if (paused === null && control.stopped && control.stopReason === undefined) {
        if (control.closing && !control.stillRunning && !checksPassed(db, taskId)) {
          recordCheckRun(db, taskId, "closed");
        }
        return null;
      }
      const handOver = err instanceof AgentUnusable ? { handOver: "agent_unusable" } : {};
      const details = { ...paused, ...handOver, ...stillRunningNote(control) };
      changeTaskStatus(db, taskId, "blocked", { reason, details });
    } catch (saveErr) {
      // It stays in 'review' without a pass that counts, so it shows as "needs_check".
      console.error(`could not block task ${taskId} (${reason}): ${shortReason(saveErr)}`);
    }
    return null;
  }
}
