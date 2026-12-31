// Decides which tasks run and when: only tasks of a plan the user started, only when everything
// they depend on is done, and never more at once than agent-count.ts allows. Work that is handed in is checked
// right away (check-work.ts). Also the user's actions on one task: stop, retry, cancel and check, and
// the decision on finished work: approve or send back. Approved work is collected on its plan's branch
// right away (collect-work.ts). A finished plan is checked as a whole and brought into main, or given
// up, by finish-plan.ts, which shares the places for agents and checks with the tasks.
// A task blocked during its checks can be checked again (same work) or retried (built from the start).
// When the user's Claude allowance runs low, Claude's builders are stopped and no new one is started; what
// was paused goes on later (pausing.ts, go-on.ts). Builders of other companies work on meanwhile.
import { isAbsolute } from "node:path";
import { usesClaudeAllowance } from "../agents/claude-adapter.ts";
import { filesOverlap } from "../plan/files-overlap.ts";
import { clean } from "../runner/redact.ts";
import {
  changeAgent,
  isGivenAway,
  listGivenByApp,
  type ChangeBy,
  type SeenTask,
} from "../storage/agent-change.ts";
import { autoPick, saveAutoPick } from "../storage/auto-pick.ts";
import type { AgentsSetting } from "../storage/agents-at-once.ts";
import { allowancePause, type AllowancePause } from "../storage/allowance.ts";
import { approvalMode, saveApprovalMode, type ApprovalMode } from "../storage/approval-mode.ts";
import type { Database } from "../storage/db.ts";
import { latestTaskEvent } from "../storage/events.ts";
import { listPlansWithOpenCheck, mainAtStart, noteMainAtStart } from "../storage/plan-final.ts";
import {
  cutOffPayload,
  endTaskPause,
  holdCutOff,
  listCutOffTasks,
  listPausedTasks,
  listQuietBlockedTasks,
  taskCutOff,
  waitingWork,
} from "../storage/pauses.ts";
import {
  HELD_STEP,
  listStartedPlanIds,
  listWaitingRetries,
  MAX_RESUMES,
  recordPlanStarted,
  recordResumed,
  recordRetryWaiting,
  resumesInARow,
  unfinishedWork,
  unprovenWork,
} from "../storage/resume.ts";
import { getPlan, type Plan } from "../storage/plans.ts";
import { allowSecrets as saveAllowedSecrets, blockedSecrets } from "../storage/secrets.ts";
import {
  approvedCommit,
  type Approver,
  blockTasksLeftRunning,
  builderMayStillRun,
  changeTaskStatus,
  checksPassed,
  closedCleanly,
  countRetries,
  endPass,
  getTask,
  latestBlockedReason,
  latestFailure,
  latestSubmission,
  latestWorkBlock,
  listBlockedTaskIds,
  listApprovedTasks,
  listCollectedTasks,
  listLockingTasks,
  listPlanTasks,
  listQuietTasks,
  listReviewTasks,
  listTasksToDecide,
  markInterruptedChecks,
  saveUserNote,
  sendTaskBack,
  type SubmittedWork,
  type Task,
  tryMayStillRun,
  wasInterrupted,
} from "../storage/tasks.ts";
import { leadDecision, saveDecision } from "../team/lead-decision.ts";
import { builderProcess } from "../storage/builder-process.ts";
import { endOldPrograms, isOwnFolder } from "../old-program.ts";
import { isUncPath } from "../worktree.ts";
import { createAgentCount, type AgentsAtOnce } from "./agent-count.ts";
import { moveOntoCheck } from "./basic-check.ts";
import { NO_CHECK_SCRIPT } from "./check-steps.ts";
import { buildTask, stopJob, type BuildConfig, type BuildControl } from "./build-task.ts";
import { BRANCH_MOVED, branchCommit, checkTask, fixForUser, type CheckJob } from "./check-work.ts";
import { collectWork, recordMissedMerge, startPoint } from "./collect-work.ts";
import { agentText, plainText, readNote, shortReason } from "./findings.ts";
import { createPlanFinisher, planEndedReason, type PlanFinisher, type Refused } from "./finish-plan.ts";
import { goOnInFolder, submitAsItIs } from "./go-on.ts";
import { createPausedTasks, type CannotGoOn, type CutOffView, type PausedView } from "./paused-tasks.ts";
import { handOverFor } from "./hand-over.ts";
import { createRepairs } from "./repair.ts";
import { openRepair, resetRepairs, type Planned } from "../storage/repairs.ts";
import { createPauseWatch, pauseText } from "./pausing.ts";
import { createPlaces } from "./places.ts";
import { taskDifference, type TaskDifference } from "./plan-contents.ts";
import { readTarget } from "./plan-target.ts";
import { projectHead } from "./project.ts";
import { removeTaskFolders } from "./remove-work.ts";

// A project's checks can use the whole computer, so only one runs at a time, however many agents work.
const MAX_GATES = 1;
// The number of agents is looked at whenever one ends or could start. Also from time to time while some
// work, because the user may have closed a big program.
const LOOK_AT_COUNT_MS = 60_000;
// Longer than the run's own grace time after a stop, shorter than the server's idle time limit.
const CANCEL_WAIT_MS = 40_000;

const MAX_WHY_CHARS = 4000; // of what was found in a failed try, for the agent of the next one

const USER_STOPPED = "the user stopped the builder";
const USER_STOPPED_CHECKS = "the user stopped the checks";
const USER_STOPPED_PAUSED = "the user stopped the task while it was paused";
const NOT_TAKEN = "the work was finished, but the user did not take it and gave the step to another agent";
const USER_CANCELLED = "the user cancelled the task";

export type StopResult = { ok: true } | Refused;
// `queued`: it runs as soon as a builder is free and no other plan's task holds its files.
// `waitsFor`: why it can take long: a pause, or finished work of another plan that holds its files.
// `pausedUntil`: set for a pause, in ISO 8601.
export type RetryResult = { ok: true; queued: boolean; waitsFor?: string; pausedUntil?: string } | Refused;
// `startsAnew`: false for a step that had not begun, which only has another agent now.
export type GiveResult =
  { ok: true; startsAnew: false } | ({ startsAnew: true } & Extract<RetryResult, { ok: true }>) | Refused;
export type FixResult = RetryResult | { ok: false; kind: "invalid"; reason: string };
// `folderLeftBehind`: the task is cancelled, but a worktree folder could not be removed.
export type CancelResult = { ok: true; folderLeftBehind: boolean } | Refused;

export type CheckResult = { ok: true } | Refused;
// The approved work is on `branch` now, in `mergeCommit`. `folderLeftBehind` as for a cancel.
export type ApproveResult =
  { ok: true; branch: string; mergeCommit: string; folderLeftBehind: boolean } | Refused;
export type SendBackResult = { ok: true } | Refused | { ok: false; kind: "invalid"; reason: string };

// What `commit`, the work that was handed in last, changed: the text the reviewer gets.
export type DifferenceResult = ({ ok: true; commit: string } & TaskDifference) | Refused;

// Where a task in 'review' is. Only "waiting_for_approval" and "approved" mean that everything passed,
// for exactly the work that was handed in last. "approved": it could not be collected yet; approving
// again tries that once more. "needs_check": nobody is checking it, for example after a restart.
// "lead_deciding": the Lead looks at work that passed. It accepts it, sends it back, or leaves it to the user.
export type ReviewState =
  "checking" | "reviewing" | "lead_deciding" | "waiting_for_approval" | "approved" | "needs_check";

export type StartResult =
  // `started` are running now; `queued` are ready but wait for a free place or for files that
  // another plan's task is changing. `waitsFor` and `pausedUntil` as for a retry.
  { ok: true; started: string[]; queued: string[]; waitsFor?: string; pausedUntil?: string } | Refused;

// What the start of the app picked up again. `held`: steps that wait for the user's Go on instead.
export type Resumed = { steps: number; checks: number; plans: number; held: number };

// `goingOn`: the ids of the tasks that go on, now or as soon as there is a free place. `plans`: the plans
// whose checks run again.
export type ContinueResult = { ok: true; goingOn: string[]; plans: string[]; cannot: CannotGoOn[] } | Refused;

export type TaskRunner = {
  // Also hands finished work that waits for the Lead's decision to it, for example after a restart.
  start: (planId: string) => StartResult;
  // Fills free places. Called by itself when a builder ends and after a merge, because that is when
  // waiting tasks become ready.
  startReady: () => string[];
  // Ends what runs for one task (a builder, or the checks of its work) and everything that started.
  // The task is blocked once that has ended. A paused task does not go on by itself any more.
  stop: (taskId: string) => StopResult;
  // Runs a blocked task again, in a new worktree and branch, with all its fix rounds.
  retry: (taskId: string) => RetryResult;
  // The same, but the agent is told why the last try did not work, and what the user adds in `note`,
  // which may be empty.
  fix: (taskId: string, note: string) => FixResult;
  // Gives the step to another agent that can be used now. Only for the user: no agent and no Lead can do it.
  // Work that exists is over: like Try again, in a new folder and branch, and the new agent is told what was
  // wrong. `seen`: what was on the user's screen. The goal, the files and the test stay as approved.
  giveTo: (taskId: string, agentId: string, seen: SeenTask) => GiveResult;
  // Whether the app picks the AI for each step, and gives a step on that does not get through.
  autoPick: () => boolean;
  setAutoPick: (on: boolean) => void;
  // Ends the task for good and removes its worktrees. Branches and events are kept.
  cancel: (taskId: string) => Promise<CancelResult>;
  // Runs the checks again on the work of a task in 'review', or of one blocked during its checks.
  // Ends an approval at once.
  check: (taskId: string) => CheckResult;
  // Saves that the user approves this commit and merges it into the plan's branch: the task is done.
  // Work that does not fit there blocks the task, so that Try again builds it anew.
  approve: (taskId: string, commit: string) => ApproveResult;
  // Only reads. For the user, who decides on that commit.
  difference: (taskId: string) => DifferenceResult;
  // The user looked at what the secret scan found in a blocked task, and says that it is not secret. Its
  // work is then committed as it is and checked. `finding`: the id of what was on the screen.
  allowSecrets: (taskId: string, finding: number) => CheckResult;
  // Gives finished work back to its agent with the user's note; then all checks run again.
  sendBack: (taskId: string, commit: string, note: string) => SendBackResult;
  // Who accepts finished tasks. Null if there is no Lead here who could: then it is always the user.
  approvalMode: () => ApprovalMode | null;
  // "auto" also has the Lead look at what waits for the user now, except what it has asked the user already.
  setApprovalMode: (mode: ApprovalMode) => void;
  // How many agents may work at the same time, over all plans together: builders, fix rounds, reviewers and
  // the Lead's looks. The project's checks run no agent, so they take none of these places.
  agentsAtOnce: () => AgentsAtOnce;
  // Counts at once: with more places waiting work starts, with fewer nothing that runs is stopped.
  setAgentsAtOnce: (setting: AgentsSetting) => void;
  // Call once at startup, before serving: records merges that the last run made just before it died,
  // and removes folders of collected tasks that it left behind.
  // Returns the ids of the tasks that are done by that.
  finishCollecting: () => string[];
  // Null for a task that is not in 'review'.
  reviewState: (task: Pick<Task, "id" | "status">) => ReviewState | null;
  // Null for a task that does not wait because of the user's allowance.
  pausedView: (task: Pick<Task, "id" | "status">) => PausedView | null;
  // The user pressed Continue: everything paused goes on that can, also from before a restart, and the Lead
  // looks at finished work that waits for it. Refused while the allowance is still low.
  continueAll: () => ContinueResult;
  // Call once at startup, after the agents were looked at: picks up what was cut off when the app was closed
  // or died, and what waited then. What the user stopped or cancelled stays as it is.
  resume: () => Resumed;
  // Null for a task that was not cut off by closing the app.
  cutOffView: (task: Pick<Task, "id" | "status">) => CutOffView | null;
  // The user pressed Go on: a step that was cut off goes on in its folder.
  goOn: (taskId: string) => CheckResult;
  // A whole plan, once its tasks are over: checking it, the final OK, giving it up (finish-plan.ts).
  final: PlanFinisher;
  // What runs now (agents, checks, clean-ups), in words for the user; empty when idle. Tasks that only
  // wait for something do not count: they would have to be started again after a restart anyway.
  running: () => string[];
  // Pressed Try again, but not started yet. Only kept in memory, so a stop forgets them.
  waitingRetries: () => number;
  isRetryWaiting: (taskId: string) => boolean;
  // Null unless the app is about to try this blocked step again by itself. Then why, in a few words.
  repairing: (task: Pick<Task, "id" | "status">) => string | null;
  // Stops everything, waits until it has ended, and refuses new starts from then on. A task that
  // was being built is blocked; one that was being checked stays in 'review'.
  stopRunning: () => Promise<void>;
};

const refused = (reason: string): Refused => ({ ok: false, kind: "refused", reason });
const notFound: Refused = { ok: false, kind: "not_found" };
const SHUTTING_DOWN = "the server is shutting down";

// True if `done` settled in time.
async function endsWithin(done: Promise<void>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<boolean>((resolve) => (timer = setTimeout(() => resolve(false), ms)));
  try {
    return await Promise.race([done.then(() => true), late]);
  } finally {
    clearTimeout(timer);
  }
}

function isReady(db: Database, task: Task): boolean {
  return task.status === "todo" && task.dependencies.every((id) => getTask(db, id)?.status === "done");
}

// First the one that most others wait for, so that as many agents as possible soon have work.
function readyTasks(db: Database, planId: string): Task[] {
  const tasks = listPlanTasks(db, planId);
  const waiting = new Map(tasks.map(({ id }) => [id, waitingFor(id, tasks)]));
  return tasks.filter((t) => isReady(db, t)).sort((a, b) => waiting.get(b.id)! - waiting.get(a.id)!);
}

// How many steps cannot begin before this one is done, also through others.
function waitingFor(id: string, tasks: Task[]): number {
  const found = new Set([id]);
  // A set takes in what is added while it is walked through.
  for (const one of found) {
    for (const task of tasks) if (task.dependencies.includes(one)) found.add(task.id);
  }
  return found.size - 1;
}

// Tasks of one plan never overlap (validate-plan.ts), but two plans can want the same file. Returns a
// task that holds one of this task's files. Finished work comes first: that wait is the longest.
function fileHolder(db: Database, task: Task, projectDir: string): Task | null {
  const holders = listLockingTasks(db, projectDir, task.planId).filter(
    (other) =>
      other.id !== task.id && // a paused task holds its own files
      other.allowedFiles.some((a) => task.allowedFiles.some((b) => filesOverlap(a, b))),
  );
  return holders.find((other) => other.status === "done") ?? holders[0] ?? null;
}

// What a task waits for when the finished work of another plan holds its files, or undefined.
function collectedElsewhere(db: Database, task: Task, projectDir: string): string | undefined {
  const holder = fileHolder(db, task, projectDir);
  if (holder?.status !== "done" || holder.planId === null) return undefined;
  const goal = plainText(getPlan(db, holder.planId)?.goal ?? "", 80).replace(/\s+/g, " ");
  return `finished work of another plan ("${goal}") changes the same files and is not in the main branch yet`;
}

export function createTaskRunner(db: Database, config: BuildConfig): TaskRunner {
  if (!isAbsolute(config.worktreesRoot) || isUncPath(config.worktreesRoot)) {
    throw new Error("worktreesRoot must be an absolute local path");
  }
  const { checks } = config;
  if (checks && (!isAbsolute(checks.scratchDir) || isUncPath(checks.scratchDir))) {
    throw new Error("scratchDir must be an absolute local path");
  }
  // One job per task: from the start of its builder (or of a check) until its work passed or is blocked.
  const running = new Map<string, { control: BuildControl; done: Promise<void> }>();
  // The tasks that hold a place with a builder of another company than Claude's.
  const othersAtWork = new Set<string>();
  const agentCount = createAgentCount(db, { ...config.agentsAtOnce, others: () => othersAtWork.size });
  const agentPlaces = createPlaces(agentCount.look, fillFreePlaces);
  const gatePlaces = createPlaces(() => MAX_GATES);
  const countTimer = setInterval(() => {
    if (running.size > 0) fillFreePlaces();
  }, LOOK_AT_COUNT_MS);
  countTimer.unref();
  // Tasks whose worktree was made since this server started, or whose log proves that everything had
  // ended before it. For any other something may still work in the folder, so no agent goes back there.
  const knownFolders = new Set<string>([...listQuietTasks(db), ...listQuietBlockedTasks(db)]);
  // Started plans that still have tasks to do, oldest first. Only in memory: after a restart
  // nothing runs until the user presses start again.
  const startedPlans = new Set<string>();
  // Blocked tasks the user wants run again, oldest first. They stay 'blocked' until they can run,
  // and like startedPlans this is only in memory. True: the user pressed Fix it, so the builder is told
  // why the last try did not work.
  const retries = new Map<string, boolean>();
  const repairs = config.repair ? createRepairs(db, config.repair, repair) : null;
  // Tasks whose builder may live on: their folders are not removed. The event log knows this too
  // (builderMayStillRun), but not for a task that was cancelled while its builder ran.
  const lingering = new Set<string>();
  // The same for the folder of the current try only: a new try gets a new, clean folder.
  const unsafeFolders = new Set<string>();
  const cancels = new Set<Promise<CancelResult>>();
  const cancelling = new Set<string>(); // the tasks of those
  let closed = false;
  // Plans whose waiting work the Lead shall look at, because the user pressed Start or Continue or switched
  // to "auto". Only in memory, like startedPlans: after a restart nothing runs by itself.
  const forLead = new Set<string>();
  const final = createPlanFinisher(db, {
    repair: config.repair,
    checks,
    emptyHooksDir: config.emptyHooksDir,
    agentPlaces,
    gatePlaces,
    isRunning: (taskId) => running.has(taskId) || cancelling.has(taskId),
    agents: config.agents,
    onTaskAdded(planId) {
      recordPlanStarted(db, planId);
      startedPlans.add(planId);
      fillFreePlaces();
    },
    onFilesFree: fillFreePlaces,
    onPaused: fillFreePlaces,
    pauseNow: () => watch.now(),
    refusedByPause,
  });
  const watch = createPauseWatch(db, (pause) => {
    // Not fillFreePlaces: if this fails, the watch looks again later.
    if (pause === null) return startWaiting();
    pauseBuilders(pause, [...running.values()]);
  });

  // One after the other, with a break in between: on Windows a stop holds up the app for a moment, and a
  // builder that ended by itself meanwhile must be seen as ended before anything tries to stop it.
  function pauseBuilders(pause: AllowancePause, [first, ...others]: { control: BuildControl }[]): void {
    if (first === undefined) return;
    first.control.pauseAgent?.(pause);
    if (others.length > 0) setImmediate(() => pauseBuilders(pause, others));
  }

  const paused = createPausedTasks(db, {
    config,
    pauseNow: watch.now,
    planOf: approvedPlanOf,
    isRunning: (id) => running.has(id),
    isRetryWaiting: (id) => retries.has(id),
    isFolderQuiet: (id) => knownFolders.has(id) && !unsafeFolders.has(id),
    areFilesFree: (task, plan) => fileHolder(db, task, plan.projectDir) === null,
    isFull: agentPlaces.full,
    check,
    launch(task, plan, goOnWith) {
      agentPlaces.tryTake();
      if (goOnWith.kind === "start") return launchNew(task, plan, tryNumber(task.id));
      launch(task, plan, (control) => goOnInFolder(db, task, goOnWith, plan.projectDir, config, control));
    },
  });

  // Just after the reset the app waits a little longer (START_AFTER in pausing.ts).
  const pauseReason = (pause: AllowancePause) =>
    allowancePause(db) === null
      ? `${pauseText(pause)}; press Continue to go on before that`
      : pauseText(pause);

  function refusedByPause(pause: AllowancePause): Refused {
    return { ok: false, kind: "refused", reason: pauseReason(pause), pausedUntil: pause.until };
  }

  // `work` must never reject.
  function startJob(taskId: string, work: (control: BuildControl) => Promise<void>): void {
    const control: BuildControl = { stopped: false, stopAgent: () => {}, pauseNow: watch.now };
    paused.forget(taskId);
    // Begin after the current request has been answered: making a worktree takes a moment.
    const begin = new Promise<void>((resolve) => setImmediate(resolve));
    const done = begin
      .then(() => work(control))
      .finally(() => {
        running.delete(taskId);
        if (control.stillRunning) {
          lingering.add(taskId);
          unsafeFolders.add(taskId);
        }
        if (!closed) paused.jobEnded(taskId);
        if (!closed) giveOn(taskId);
        fillFreePlaces();
      });
    running.set(taskId, { control, done });
  }

  // A step that does not get through goes to a stronger agent by itself (hand-over.ts). Never while
  // something may still run in its folder. Never throws.
  // First the app's own repairs for this cause; when they are used up, a stronger agent.
  function giveOn(taskId: string): void {
    try {
      const task = getTask(db, taskId);
      if (task === null || running.has(taskId) || lingering.has(taskId) || tryMayStillRun(db, taskId)) return;
      if (retries.has(taskId) || approvedPlanOf(task) === null || repairs?.plan(taskId)) return;
      const { find, availableIds } = config.agents;
      const next = availableIds
        ? handOverFor(db, task, { find, availableIds }, { repeated: repairs !== null })
        : null;
      if (next !== null) give(taskId, next.to, next.seen, next.app);
    } catch (err) {
      console.error(`could not give task ${taskId} to another agent: ${shortReason(err)}`);
    }
  }

  // A planned repair is due: a new try, or the same work checked again. During a pause it waits.
  function repair(taskId: string, planned: Planned): void {
    const task = getTask(db, taskId);
    if (closed || task?.status !== "blocked" || running.has(taskId) || approvedPlanOf(task) === null) return;
    if (planned.how === "recheck") check(taskId, { byApp: true });
    else {
      retries.set(taskId, true);
      recordRetryWaiting(db, taskId, true);
      fillFreePlaces();
    }
  }

  // An agent that is not known counts as Claude's: the stricter rule.
  function needsClaude({ assignedAgent }: Task): boolean {
    const found = config.agents.find(assignedAgent, { isUnderWay: true });
    return !found.ok || usesClaudeAllowance(found.adapter);
  }

  // Whether an agent can begin this task now. One of another company also may when Claude's allowance leaves
  // no place, as long as the computer has room; those who wait for a place already go first.
  function hasRoomFor(task: Task): boolean {
    if (needsClaude(task)) return watch.now() === null && !agentPlaces.full();
    if (agentPlaces.hasWaiting()) return false;
    othersAtWork.add(task.id);
    agentPlaces.look();
    if (!agentPlaces.full()) return true;
    othersAtWork.delete(task.id);
    agentPlaces.look();
    return false;
  }

  // `task` has just been moved to 'claimed' or 'working', and a place was taken for it.
  function launch(task: Task, plan: Plan, work: (control: BuildControl) => Promise<boolean>): void {
    startJob(task.id, async (control) => {
      const handedIn = await work(control).finally(() => {
        othersAtWork.delete(task.id);
        agentPlaces.release();
      });
      if (handedIn) await checkWork(task.id, plan, control);
    });
  }

  // In a new folder.
  function launchNew(task: Task, plan: Plan, attempt: number): void {
    launch(task, plan, (control) => {
      knownFolders.add(task.id);
      unsafeFolders.delete(task.id);
      return buildTask(db, task, plan.projectDir, config, control, attempt);
    });
  }

  function checkJob(taskId: string, plan: Plan, control: BuildControl): CheckJob | null {
    if (!checks) return null;
    const { projectDir } = plan;
    const knownFolder = knownFolders.has(taskId);
    return { db, taskId, projectDir, config, checks, control, agentPlaces, gatePlaces, knownFolder };
  }

  async function checkWork(taskId: string, plan: Plan, control: BuildControl): Promise<void> {
    const job = checkJob(taskId, plan, control);
    if (job) await checkAndCollect(job);
  }

  // Never rejects.
  async function checkAndCollect(job: CheckJob): Promise<void> {
    const { taskId, control } = job;
    const commit = await checkTask(job);
    if (commit === null || control.stopped) return;
    try {
      const result = approveAs("lead", taskId, commit);
      // A clash with work collected before blocks it; the job's end then has it built again.
      if (result.ok || getTask(db, taskId)?.status !== "review") return;
      // Nothing is lost. If the approval was saved, a note after it would end it (approvedCommit).
      const reason = "reason" in result ? result.reason : "the task is gone";
      if (approvedCommit(db, taskId) !== null) return console.error(`could not collect ${taskId}: ${reason}`);
      const text = `The Lead accepts this work, but it could not be collected: ${reason}`;
      saveDecision(db, taskId, commit, { decision: "ask", text });
    } catch (err) {
      console.error(`could not collect the work of task ${taskId}: ${shortReason(err)}`);
    }
  }

  // Finished work that waits, and that the Lead may still decide on. None with "manual".
  function undecided(): Task[] {
    if (checks?.lead === undefined || approvalMode(db) === "manual") return [];
    return listTasksToDecide(db).filter(
      (task) => approvedPlanOf(task) !== null && leadDecision(db, task.id)?.decision !== "ask",
    );
  }

  // Has the Lead look at such work of the plans in `forLead`, once nothing stops that. Returns the ids of
  // the tasks it looks at now.
  function handOver(): string[] {
    // During a pause the Lead could not run, and the checks that passed would have to run again.
    if (closed || forLead.size === 0 || watch.now() !== null) return [];
    const tasks = undecided().filter(({ planId }) => forLead.has(planId!));
    forLead.clear();
    const started: string[] = [];
    for (const task of tasks) {
      // The Lead still looks at it, or is just ending because of "manual". That job reads the mode when the
      // Lead has ended, and nothing comes between that look and its own end: so it asks the Lead again.
      if (running.has(task.id)) continue;
      startJob(task.id, (control) => checkWork(task.id, approvedPlanOf(task)!, control));
      started.push(task.id);
    }
    return started;
  }

  function setApprovalMode(mode: ApprovalMode): void {
    saveApprovalMode(db, mode);
    if (mode === "manual") for (const { control } of running.values()) control.endLead?.();
    for (const task of undecided()) forLead.add(task.planId!);
    handOver();
  }

  function setAgentsAtOnce(setting: AgentsSetting): void {
    agentCount.set(setting);
    fillFreePlaces();
  }

  function startWaiting(): void {
    if (watch.now() === null) final.goOnByItself();
    handOver();
    startReady();
  }

  // For places where a failure to start the next task must not fail what was just done.
  function fillFreePlaces(): void {
    try {
      startWaiting();
    } catch (err) {
      // For example the database was busy. The tasks keep their state; the user can press again.
      const message = err instanceof Error ? err.message : String(err);
      console.error(`could not start the next task: ${clean(message, 200)}`);
    }
  }

  // The event log gives the try number.
  function tryNumber(taskId: string): number {
    return 1 + countRetries(db, taskId);
  }

  function approvedPlanOf(task: Task): Plan | null {
    const plan = task.planId === null ? null : getPlan(db, task.planId);
    // A plan that is in main or was dropped starts nothing any more.
    return plan?.status === "approved" && planEndedReason(db, plan.id) === null ? plan : null;
  }

  const repoOf = ({ projectDir }: Plan) => ({ projectDir, emptyHooksDir: config.emptyHooksDir });

  // Removes the worktrees of a task that is over; its branches stay. False if a folder
  // is still there.
  function removeFolders(task: Task, plan: Plan, ended = true): boolean {
    return removeTaskFolders({
      ...repoOf(plan),
      worktreesRoot: config.worktreesRoot,
      taskId: task.id,
      tries: tryNumber(task.id),
      // A folder a builder may still be writing to is left alone.
      keep: !ended || lingering.has(task.id) || builderMayStillRun(db, task.id),
    });
  }

  // Why the last try did not work: why it was blocked, and what the checks, the reviewer or the Lead found.
  function whyItFailed(taskId: string): string {
    const block = latestWorkBlock(db, taskId)?.payload;
    // Its work passed, or was still to be checked: nothing had blocked it.
    const why = block?.givenTo === undefined ? String(block?.reason ?? "") : NOT_TAKEN;
    const reason = plainText(why, MAX_WHY_CHARS);
    const failure = latestFailure(db, taskId);
    if (failure === null) return reason;
    // A check's output says the most at its end, a reviewer's text at its start.
    const found = {
      checks: () =>
        `The end of what the project's checks printed:\n${plainText(failure.text, MAX_WHY_CHARS, "end")}`,
      reviewer: () => `What the reviewer found:\n${plainText(failure.text, MAX_WHY_CHARS)}`,
      lead: () => `What the Lead wants corrected:\n${agentText(failure.text, MAX_WHY_CHARS)}`,
    }[failure.from];
    return `${reason}\n\n${found()}`;
  }

  function startRetries(started: string[]): void {
    for (const [id, fixIt] of retries) {
      const task = getTask(db, id);
      const plan = task === null ? null : approvedPlanOf(task);
      if (task?.status !== "blocked" || task.statusBeforeBlock === null || plan === null) {
        retries.delete(id);
        continue;
      }
      if (closed) return;
      if (fileHolder(db, task, plan.projectDir) !== null || !hasRoomFor(task)) continue;
      const attempt = tryNumber(id) + 1;
      // Work blocked during its checks is built from the start, so it is claimed like a new task.
      const to = task.statusBeforeBlock === "review" ? "claimed" : task.statusBeforeBlock;
      // A new agent is always told, unless no agent has worked on it yet: then there is nothing to tell.
      const tellsNew = isGivenAway(db, id) && latestTaskEvent(db, id, "task_started") !== null;
      const report = fixIt || tellsNew ? { lastTry: whyItFailed(id) } : {};
      const back = changeTaskStatus(db, id, to, { details: { try: attempt, ...report } });
      agentPlaces.tryTake();
      retries.delete(id);
      launchNew(back, plan, attempt);
      started.push(id);
    }
  }

  function startReady(): string[] {
    const started: string[] = [];
    if (closed) return started;
    // Left from a start that failed.
    for (const id of othersAtWork) if (!running.has(id)) othersAtWork.delete(id);
    agentPlaces.look();
    // What was paused comes first: it holds files, and its work is half done.
    if (watch.now() === null) paused.start(started);
    // Then the retries: the user asked for each of them by name.
    startRetries(started);
    for (const planId of startedPlans) {
      const plan = getPlan(db, planId);
      const over = plan === null || planEndedReason(db, planId) !== null;
      if (over || !listPlanTasks(db, planId).some((t) => t.status === "todo")) {
        startedPlans.delete(planId); // nothing left to start
        continue;
      }
      for (const task of readyTasks(db, planId)) {
        if (closed) return started;
        if (fileHolder(db, task, plan.projectDir) !== null || !hasRoomFor(task)) continue;
        // Moving to 'claimed' is only possible from 'todo', and nothing can come between this and
        // the check before it. That is what stops one task from being started twice.
        const claimed = changeTaskStatus(db, task.id, "claimed");
        agentPlaces.tryTake();
        launchNew(claimed, plan, tryNumber(task.id));
        started.push(task.id);
      }
    }
    return started;
  }

  // Before any check of the plan runs, so the final OK can show what came to main since then.
  function noteMain(plan: Plan): void {
    if (mainAtStart(db, plan.id) !== null) return;
    // A plan from before the app noted this: its checks may have run already, so it stays "not known".
    if (listPlanTasks(db, plan.id).some((task) => latestTaskEvent(db, task.id, "task_started"))) return;
    const target = readTarget(repoOf(plan));
    if (target.ok) noteMainAtStart(db, plan.id, { branch: target.branch, tip: target.tip });
  }

  function start(planId: string): StartResult {
    if (closed) return refused(SHUTTING_DOWN);
    const plan = getPlan(db, planId);
    if (plan === null) return { ok: false, kind: "not_found" };
    if (plan.status !== "approved") {
      return refused(`the plan is ${plan.status}; only an approved plan can be started`);
    }
    const ended = planEndedReason(db, planId);
    if (ended !== null) return refused(`${ended}, so nothing of it can be started`);
    // First what waits for the Lead: after a restart nobody else would ask it, and other tasks wait for it.
    const forLeadNow = undecided().filter((task) => task.planId === planId && !running.has(task.id));
    const ready = [...forLeadNow, ...readyTasks(db, planId)];
    if (ready.length === 0) return refused("the plan has no task that is ready to start");
    const from = startPoint(db, planId, repoOf(plan));
    if (!from.ok) return refused(from.reason);

    if (checks) noteMain(plan);
    recordPlanStarted(db, planId);
    const alreadyStarted = startedPlans.has(planId);
    startedPlans.add(planId);
    if (forLeadNow.length > 0) forLead.add(planId);
    const startedNow = new Set([...handOver(), ...startReady()]);
    const started = ready.filter((t) => startedNow.has(t.id)).map((t) => t.id);
    const waiting = ready.filter((t) => !startedNow.has(t.id));
    const queued = waiting.map((t) => t.id);
    const pause = waiting.length === 0 ? null : watch.now();
    if (pause !== null) {
      if (alreadyStarted && started.length === 0) return refusedByPause(pause);
      return { ok: true, started, queued, waitsFor: pauseReason(pause), pausedUntil: pause.until };
    }
    const waitsFor = waiting // work for the Lead is not among them: that has started
      .map((t) => collectedElsewhere(db, t, plan.projectDir))
      .find((why) => why !== undefined);
    if (alreadyStarted && started.length === 0) {
      return refused(
        waitsFor === undefined
          ? "the plan is already started; its next task waits for a free builder, or for another plan's task that is changing the same files"
          : `the plan is already started; its next task has to wait: ${waitsFor}`,
      );
    }
    return { ok: true, started, queued, waitsFor };
  }

  function stop(taskId: string): StopResult {
    if (closed) return refused(SHUTTING_DOWN);
    const task = getTask(db, taskId);
    if (task === null) return notFound;
    if (repairs?.isPlanned(taskId)) {
      repairs.cancel(taskId);
      endTaskPause(db, task, USER_STOPPED); // so that it stays stopped, also after a restart
      return { ok: true };
    }
    if (waitingWork(db, task) !== null) {
      endTaskPause(db, task, USER_STOPPED_PAUSED);
      paused.forget(taskId);
      retries.delete(taskId);
      return { ok: true };
    }
    const build = running.get(taskId);
    // The job blocks the task once the checks have really ended.
    if (task.status === "review" && build) {
      stopJob(build.control, USER_STOPPED_CHECKS);
      return { ok: true };
    }
    if (task.status !== "claimed" && task.status !== "working") {
      return refused(`the task is ${task.status}; only a claimed or working task can be stopped`);
    }
    // The build blocks the task when the builder has really ended, so its files stay locked till then.
    if (build) stopJob(build.control, USER_STOPPED);
    // No builder to wait for (blocking it failed earlier): block it now, so the user is not stuck.
    else {
      const details = lingering.has(taskId) ? { mayStillRun: true } : {};
      changeTaskStatus(db, taskId, "blocked", { reason: USER_STOPPED, details });
    }
    return { ok: true };
  }

  // The user's own action: a planned repair is off, and the counts start anew.
  const byUser = (taskId: string) => {
    repairs?.cancel(taskId);
    resetRepairs(db, taskId);
  };
  const retry = (taskId: string): RetryResult => {
    byUser(taskId);
    return queueRetry(taskId, false);
  };

  function queueRetry(taskId: string, fixIt: boolean): RetryResult {
    if (closed) return refused(SHUTTING_DOWN);
    const task = getTask(db, taskId);
    if (task === null) return notFound;
    if (task.status !== "blocked")
      return refused(`the task is ${task.status}; only a blocked task can be retried`);
    if (!["claimed", "working", "review"].includes(task.statusBeforeBlock ?? "")) {
      return refused(`the task was blocked while ${task.statusBeforeBlock}; it cannot be retried`);
    }
    const plan = approvedPlanOf(task);
    if (plan === null) return refused("the task has no approved plan");
    if (retries.has(taskId)) return refused("a retry is already waiting to run");
    if (running.has(taskId)) return refused("the builder is still ending; try again in a moment");
    const agent = config.agents.find(task.assignedAgent);
    if (!agent.ok) return refused(agent.reason);
    const from = startPoint(db, plan.id, repoOf(plan));
    if (!from.ok) return refused(from.reason);
    return startAgain(task, plan, fixIt);
  }

  // Every reason against it was looked at before.
  function startAgain(task: Task, plan: Plan, fixIt: boolean): Extract<RetryResult, { ok: true }> {
    const { id: taskId } = task;
    retries.set(taskId, fixIt);
    recordRetryWaiting(db, taskId, fixIt);
    paused.forget(taskId); // a new try instead
    fillFreePlaces();
    if (!retries.has(taskId)) return { ok: true, queued: false };
    const pause = watch.now();
    if (pause !== null) {
      return { ok: true, queued: true, waitsFor: pauseReason(pause), pausedUntil: pause.until };
    }
    return { ok: true, queued: true, waitsFor: collectedElsewhere(db, task, plan.projectDir) };
  }

  function fix(taskId: string, text: string): FixResult {
    const read = readNote(text, { mayBeEmpty: true });
    if (!read.ok) return read;
    const { note } = read;
    byUser(taskId);
    const result = queueRetry(taskId, true);
    // The builder starts after this request, so it reads the note. Only the user's own words are a note.
    if (result.ok) saveUserNote(db, taskId, note);
    return result;
  }

  const giveTo = (taskId: string, agentId: string, seen: SeenTask) => {
    byUser(taskId);
    return give(taskId, agentId, seen);
  };

  // Must stay free of any wait: nothing can begin the step between the first look and the saved change.
  function give(taskId: string, agentId: string, seen: SeenTask, app?: ChangeBy): GiveResult {
    if (closed) return refused(SHUTTING_DOWN);
    const task = getTask(db, taskId);
    if (task === null) return notFound;
    const { status } = task;
    if (status === "done" || status === "cancelled") {
      return refused(`the step is ${status}; it does not need another agent`);
    }
    const isIdle = !running.has(taskId);
    if (status === "claimed" || status === "working" || (status === "review" && !isIdle)) {
      return refused("somebody works on this step now; stop it first, then give it to another agent");
    }
    if (!isIdle) return refused("the agent before is still ending; try again in a moment");
    if (approvedCommit(db, taskId) !== null) {
      return refused("the work of this step is approved already; run its checks again first");
    }
    const plan = approvedPlanOf(task);
    if (plan === null) return refused("the task has no approved plan");
    // The same rule as for a plan that is changed or approved: only agents that can be used now.
    const found = config.agents.find(agentId);
    if (!found.ok) return refused(found.reason);
    if (status !== "todo") {
      const from = startPoint(db, plan.id, repoOf(plan));
      if (!from.ok) return refused(from.reason);
    }
    const changed = changeAgent(db, taskId, { to: agentId, name: found.agent.name, seen, app });
    if (!changed.ok) return refused(changed.reason);
    if (changed.before === "todo") return { ok: true, startsAnew: false };
    const started = startAgain(getTask(db, taskId)!, plan, retries.get(taskId) ?? false);
    return { ...started, startsAnew: true };
  }

  function check(taskId: string, { byApp = false } = {}): CheckResult {
    if (!byApp) byUser(taskId);
    if (closed) return refused(SHUTTING_DOWN);
    const task = getTask(db, taskId);
    if (task === null) return notFound;
    const blocked = task.status === "blocked";
    if (blocked && task.statusBeforeBlock !== "review") {
      return refused("the task is blocked, but not during its checks, so there is no work to check");
    }
    if (!blocked && task.status !== "review")
      return refused(`the task is ${task.status}; only a task in review can be checked`);
    if (retries.has(taskId)) return refused("a new try is waiting to run, so the old work is not checked");
    // A job that has just blocked its task can still be ending.
    if (running.has(taskId)) {
      return refused(
        blocked ? "the checks are still ending; try again in a moment" : "the task is already being checked",
      );
    }
    if (!checks) return refused("checks are not set up");
    const plan = approvedPlanOf(task);
    if (plan === null) return refused("the task has no approved plan");
    // The reviewer could not run, so the checks would be for nothing, and an earlier pass would be lost.
    const pause = watch.now();
    if (pause !== null) return refusedByPause(pause);
    const project = projectHead(plan.projectDir, config.emptyHooksDir);
    if (!project.ok) return refused(project.reason);
    // Stuck only because the project had no check: put the finished work on top of one, and check it.
    if (blocked && latestWorkBlock(db, taskId)?.payload.reason === NO_CHECK_SCRIPT) {
      const isSafe = !lingering.has(taskId) && !unsafeFolders.has(taskId);
      try {
        if (isSafe) moveOntoCheck(db, task, repoOf(plan), checks.scratchDir);
      } catch (err) {
        return refused(`no check could be added: ${shortReason(err)}`);
      }
    }
    if (blocked) {
      // Going back to 'review' locks the files again, and another task may hold them by now.
      const why = collectedElsewhere(db, task, plan.projectDir);
      if (why !== undefined) return refused(`the work cannot be checked now: ${why}`);
      if (fileHolder(db, task, plan.projectDir) !== null) {
        return refused("another task is working on the same files; check again when it has finished");
      }
      // Last, after every refusal: a check that cannot start leaves the task as it was.
      changeTaskStatus(db, taskId, "review");
    }
    endPass(db, taskId);
    startJob(taskId, (control) => checkWork(taskId, plan, control));
    return { ok: true };
  }

  function allowSecrets(taskId: string, finding: number): CheckResult {
    if (closed) return refused(SHUTTING_DOWN);
    const task = getTask(db, taskId);
    if (task === null) return notFound;
    const found = blockedSecrets(db, task);
    if (found === null) return refused("the task is not blocked because of a key or password");
    if (found.id !== finding) return refused("what was found changed since you looked at it; look again");
    const byHand = "press Try again, or make this change yourself";
    if (!found.canAllow) return refused(`there are too many of them to be a false alarm; ${byHand}`);
    if (retries.has(taskId)) return refused("a new try is waiting to run, so the old work is not used");
    if (running.has(taskId)) return refused("the builder is still ending; try again in a moment");
    const plan = approvedPlanOf(task);
    if (plan === null) return refused("the task has no approved plan");
    if (tryMayStillRun(db, taskId) || unsafeFolders.has(taskId) || !knownFolders.has(taskId)) {
      return refused(`something may still be running in the task's folder; ${byHand}`);
    }
    // Its work would wait for the reviewer, with its files locked.
    const pause = watch.now();
    if (pause !== null) return refusedByPause(pause);
    const project = projectHead(plan.projectDir, config.emptyHooksDir);
    if (!project.ok) return refused(project.reason);
    const why = collectedElsewhere(db, task, plan.projectDir);
    if (why !== undefined) return refused(`the work cannot be used now: ${why}`);
    if (fileHolder(db, task, plan.projectDir) !== null) {
      return refused("another task is working on the same files; try again when it has finished");
    }
    const work = saveAllowedSecrets(db, task);
    // The same try goes on.
    const back = changeTaskStatus(db, taskId, "working", { continued: true });
    startJob(taskId, async (control) => {
      const handedIn = await submitAsItIs(db, back, work, plan.projectDir, config, control);
      if (handedIn) await checkWork(taskId, plan, control);
    });
    return { ok: true };
  }

  type Decidable = { ok: true; task: Task; plan: Plan; work: SubmittedWork };

  // What approving and sending back both need: work that passed all checks, that is still what the
  // user looked at, on a branch that nothing has moved. Changes nothing.
  // `by`: the Lead decides while the job of the checks still runs, and it is the last thing in that job.
  function decidable(taskId: string, commit: string, by: Approver = "user"): Decidable | Refused {
    if (closed) return refused(SHUTTING_DOWN);
    const task = getTask(db, taskId);
    if (task === null) return notFound;
    if (task.status === "done") {
      return refused("the task is done; its work is already approved and collected on the plan's branch");
    }
    if (task.status !== "review") {
      return refused(
        `the task is ${task.status}; only finished work that passed its checks can be decided on`,
      );
    }
    if (by === "user" && running.has(taskId)) return refused("the task is still being checked");
    const work = latestSubmission(db, taskId);
    if (work === null || task.branch === null) return refused("the log does not say which work to decide on");
    if (work.commit !== commit) return refused("the work changed since you looked at it");
    if (!checksPassed(db, taskId))
      return refused("this work has not passed its checks; run them again first");
    const plan = approvedPlanOf(task);
    if (plan === null) return refused("the task has no approved plan");
    try {
      const tip = branchCommit(plan.projectDir, task.branch, config.emptyHooksDir);
      if (tip !== commit) return refused(BRANCH_MOVED);
    } catch {
      return refused("the task's branch could not be read");
    }
    return { ok: true, task, plan, work };
  }

  // approve and sendBack must stay free of any wait from the first check to the saved event: that is
  // what lets only one of two presses win.
  const approve = (taskId: string, commit: string) => approveAs("user", taskId, commit);

  function approveAs(by: Approver, taskId: string, commit: string): ApproveResult {
    const found = decidable(taskId, commit, by);
    if (!found.ok) return found;
    const { task, plan, work } = found;
    const collected = collectWork(db, { ...repoOf(plan), planId: plan.id }, task, work, by);
    if (!collected.ok) {
      const { conflict, reason } = collected;
      if (conflict) changeTaskStatus(db, taskId, "blocked", { reason });
      return refused(conflict ? `${reason} (the task is blocked now)` : reason);
    }
    // Nothing from here on can undo the merge.
    const folderLeftBehind = !removeFolders(task, plan);
    fillFreePlaces();
    const { branch, mergeCommit } = collected;
    return { ok: true, branch, mergeCommit, folderLeftBehind };
  }

  function finishCollecting(): string[] {
    const done: string[] = [];
    for (const task of listApprovedTasks(db)) {
      try {
        const plan = approvedPlanOf(task);
        const work = latestSubmission(db, task.id);
        if (plan === null || work === null) continue;
        if (!recordMissedMerge(db, { ...repoOf(plan), planId: plan.id }, task, work)) continue;
        done.push(task.id);
      } catch (err) {
        // The app must start anyway. Approving again does the same.
        console.error(`could not see if the work of task ${task.id} was collected: ${shortReason(err)}`);
      }
    }
    // Folders that are still there: the last run died before removing them, or a program held a file.
    for (const task of listCollectedTasks(db)) {
      try {
        const plan = getPlan(db, task.planId!); // also one that is in main by now
        // The first call only looks, which is quick for the many tasks whose folders are gone.
        if (plan !== null && !removeFolders(task, plan, false)) removeFolders(task, plan);
      } catch (err) {
        console.error(`could not remove the folder of task ${task.id}: ${shortReason(err)}`);
      }
    }
    return done;
  }

  // The newest one only: a screen asks for the same one again and again.
  let known: { commit: string; difference: TaskDifference } | null = null;

  function difference(taskId: string): DifferenceResult {
    const task = getTask(db, taskId);
    if (task === null) return notFound;
    const work = latestSubmission(db, taskId);
    const plan = task.planId === null ? null : getPlan(db, task.planId);
    if (work === null || plan === null) return refused("the task has not handed in any work yet");
    const { commit } = work;
    if (known?.commit !== commit) {
      try {
        known = { commit, difference: taskDifference(repoOf(plan), work) };
      } catch (err) {
        return refused(`the difference could not be read: ${shortReason(err)}`);
      }
    }
    return { ok: true, commit, ...known.difference };
  }

  // Why the agent must not go on in the task's folder, or null if it may. A changed or missing folder
  // is found later, when the fix round starts, and blocks the task as in any fix round.
  function noSendBackReason(taskId: string, work: SubmittedWork): string | null {
    const instead = "to build the task from the start, run the checks again, press Stop, then Try again";
    if (work.mayStillRun || unsafeFolders.has(taskId)) {
      return `something may still be running in the task's folder, so its agent cannot go on there; ${instead}`;
    }
    if (!knownFolders.has(taskId)) {
      return `the app was restarted during its checks, so its agent cannot go on in the task's folder; ${instead}`;
    }
    return null;
  }

  function sendBack(taskId: string, commit: string, text: string): SendBackResult {
    const read = readNote(text, { mayBeEmpty: false });
    if (!read.ok) return read;
    const { note } = read;
    const found = decidable(taskId, commit);
    if (!found.ok) return found;
    if (!checks) return refused("checks are not set up");
    const agent = config.agents.find(found.task.assignedAgent, { isUnderWay: true });
    if (!agent.ok) return refused(agent.reason);
    const pause = watch.now();
    if (pause !== null) return refusedByPause(pause);
    const reason = noSendBackReason(taskId, found.work);
    if (reason !== null) return refused(reason);

    const task = sendTaskBack(db, taskId, { commit, note });
    startJob(taskId, async (control) => {
      const job = checkJob(taskId, found.plan, control);
      if (job && (await fixForUser(job, task, note))) await checkAndCollect(job);
    });
    return { ok: true };
  }

  function continueAll(): ContinueResult {
    if (closed) return refused(SHUTTING_DOWN);
    const pause = allowancePause(db);
    if (pause !== null) return refusedByPause(pause);
    watch.letGo();
    for (const task of undecided()) forLead.add(task.planId!);
    const forLeadNow = handOver();
    const plans = final.continueAll();
    const tasks = paused.continueAll(fillFreePlaces);
    const cannot = [...tasks.cannot, ...plans.cannot];
    return { ok: true, goingOn: [...forLeadNow, ...tasks.goingOn], plans: plans.goingOn, cannot };
  }

  function reviewState({ id, status }: Pick<Task, "id" | "status">): ReviewState | null {
    if (status !== "review") return null;
    const job = running.get(id);
    if (checks && job) return job.control.phase ?? "checking";
    if (approvedCommit(db, id) !== null) return "approved";
    return checksPassed(db, id) ? "waiting_for_approval" : "needs_check";
  }

  async function cancelTask(task: Task): Promise<CancelResult> {
    const build = running.get(task.id);
    // Saved first: if that fails, the builder goes on as if nothing was pressed. It also means that
    // nothing else can act on the task while we wait. This frees its files.
    changeTaskStatus(db, task.id, "cancelled", { reason: USER_CANCELLED });
    if (build) stopJob(build.control, USER_CANCELLED);
    retries.delete(task.id);
    paused.forget(task.id);
    const ended = !build || (await endsWithin(build.done, config.cancelWaitMs ?? CANCEL_WAIT_MS));
    const plan = task.planId === null ? null : getPlan(db, task.planId);
    const folderLeftBehind = plan !== null && !removeFolders(task, plan, ended);
    fillFreePlaces();
    return { ok: true, folderLeftBehind };
  }

  async function cancel(taskId: string): Promise<CancelResult> {
    if (closed) return refused(SHUTTING_DOWN);
    const task = getTask(db, taskId);
    if (task === null) return notFound;
    if (task.status === "done" || task.status === "cancelled") {
      return refused(`the task is ${task.status}; it cannot be cancelled`);
    }
    const work = cancelTask(task);
    cancels.add(work);
    cancelling.add(taskId);
    try {
      return await work;
    } finally {
      cancels.delete(work);
      cancelling.delete(taskId);
    }
  }

  function runningNow(): string[] {
    const tasks = new Set([...running.keys(), ...cancelling]).size;
    const plans = listPlansWithOpenCheck(db).filter((planId) => {
      const state = final.view(planId)?.state;
      return state === "checking" || state === "reviewing";
    }).length;
    const count = (n: number, what: string) => (n === 0 ? [] : [`${n} ${what}${n === 1 ? "" : "s"}`]);
    return [
      ...count(tasks, "task"),
      ...count(plans, "plan check"),
      ...count(final.undo.running().length, "undo check"),
    ];
  }

  // True if the folder of this task was made by this app and nothing of it can still be running.
  function isFolderSafe({ id, worktreePath }: Task): boolean {
    if (worktreePath === null) return true;
    if (!isOwnFolder(config.worktreesRoot, worktreePath)) return false;
    return !tryMayStillRun(db, id) && !wasInterrupted(db, id);
  }

  // A step that was cut off while a builder ran, or waited for one.
  function resumeCutOff(task: Task, found: Resumed): void {
    const cut = taskCutOff(db, task)!;
    if (cut.held !== null) return void (found.held += 1);
    if (retries.has(task.id) || approvedPlanOf(task) === null) return;
    // Without its folder here it may belong to another copy of the app, which then goes on with it.
    const { worktreePath } = task;
    if (worktreePath !== null && !isOwnFolder(config.worktreesRoot, worktreePath)) return;
    if (resumesInARow(db, task.id) >= MAX_RESUMES) {
      holdCutOff(db, task, cut, HELD_STEP);
      found.held += 1;
      return;
    }
    recordResumed(db, task.id);
    if (isFolderSafe(task)) knownFolders.add(task.id);
    paused.add(task.id);
    found.steps += 1;
  }

  // Checks that were cut off run again from their start, on the same commit.
  function resumeChecks(task: Task, found: Resumed): void {
    const { id } = task;
    const plan = approvedPlanOf(task);
    const submitted = latestTaskEvent(db, id, "task_submitted");
    if (plan === null || submitted?.payload.resumable !== true || running.has(id)) return;
    if (checksPassed(db, id) || approvedCommit(db, id) !== null) return;
    const work = latestSubmission(db, id);
    if (work === null || task.worktreePath === null) return;
    if (!isOwnFolder(config.worktreesRoot, task.worktreePath)) return;
    if (resumesInARow(db, id) >= MAX_RESUMES) {
      const cut = { goOnWith: { kind: "check" }, unproven: false, held: HELD_STEP } as const;
      changeTaskStatus(db, id, "blocked", { reason: HELD_STEP, details: cutOffPayload(cut) });
      found.held += 1;
      return;
    }
    recordResumed(db, id);
    // Only then the agent may go on in its folder, if the checks find something.
    if (closedCleanly(db, id) && !work.mayStillRun) knownFolders.add(id);
    startJob(id, (control) => checkWork(id, plan, control));
    found.checks += 1;
  }

  function resume(): Resumed {
    const found: Resumed = { steps: 0, checks: 0, plans: 0, held: 0 };
    if (closed) return found;
    // One broken task or plan must not keep the others from going on.
    const each = <T>(items: T[], work: (item: T) => void) => {
      for (const item of items) {
        try {
          work(item);
        } catch (err) {
          console.error(`could not pick up work after the restart: ${shortReason(err)}`);
        }
      }
    };
    each(listWaitingRetries(db), ({ id, fix: fixIt }) => retries.set(id, fixIt));
    each(listStartedPlanIds(db), (planId) => {
      if (planEndedReason(db, planId) !== null || getPlan(db, planId)?.status !== "approved") return;
      startedPlans.add(planId);
      forLead.add(planId);
    });
    // Given on by the app just before it closed: the new try was not asked for yet.
    each(listGivenByApp(db), (id) => retries.set(id, false));
    each(listReviewTasks(db), (task) => resumeChecks(task, found));
    each(listCutOffTasks(db), (task) => resumeCutOff(task, found));
    // Paused because of the allowance: they were to go on by themselves, and still do.
    each(listPausedTasks(db), (task) => {
      if (!isFolderSafe(task) || approvedPlanOf(task) === null) return;
      knownFolders.add(task.id);
      paused.add(task.id);
    });
    each([null], () => {
      const plans = final.resume();
      found.plans += plans.goingOn;
      found.held += plans.held;
    });
    // Stuck on a project without a check: the app adds one now.
    each(listBlockedTaskIds(db), (id) => {
      const task = getTask(db, id);
      if (task?.statusBeforeBlock !== "review" || approvedPlanOf(task) === null) return;
      if (latestWorkBlock(db, id)?.payload.reason === NO_CHECK_SCRIPT && check(id).ok) found.checks += 1;
    });
    // Repairs that were planned, and steps that ended without a way on just before the app closed.
    each(listBlockedTaskIds(db), (id) => {
      if (!repairs?.resume(id)) giveOn(id);
    });
    fillFreePlaces();
    return found;
  }

  function goOn(taskId: string): CheckResult {
    if (closed) return refused(SHUTTING_DOWN);
    const task = getTask(db, taskId);
    if (task === null) return notFound;
    const cut = taskCutOff(db, task);
    if (cut === null) return refused("the step was not cut off, so there is nothing to go on with");
    const plan = approvedPlanOf(task);
    if (plan === null) return refused("the task has no approved plan");
    if (retries.has(taskId) || running.has(taskId)) return refused("it goes on already");
    recordResumed(db, taskId, true);
    if (isFolderSafe(task)) knownFolders.add(taskId);
    paused.add(taskId);
    fillFreePlaces();
    const why = paused.refusal(taskId);
    return why === null ? { ok: true } : refused(why);
  }

  async function stopRunning(): Promise<void> {
    closed = true;
    clearInterval(countTimer);
    repairs?.close();
    watch.close();
    retries.clear();
    paused.clear();
    const builds = [...running.values()];
    for (const { control } of builds) {
      control.closing = true;
      stopJob(control);
    }
    // Each one settles, at the latest a grace time after the stop (see run-agent.ts).
    await Promise.all([...builds.map((b) => b.done), final.stopRunning()]);
    // A cancel already under way finishes removing its folders before the server goes.
    await Promise.allSettled([...cancels]);
  }

  return {
    start,
    startReady,
    stop,
    retry,
    fix,
    giveTo,
    autoPick: () => autoPick(db),
    setAutoPick: (on) => saveAutoPick(db, on),
    cancel,
    check,
    approve,
    difference,
    allowSecrets,
    sendBack,
    approvalMode: () => (checks?.lead === undefined ? null : approvalMode(db)),
    setApprovalMode,
    agentsAtOnce: () => agentCount.view(agentPlaces.used()),
    setAgentsAtOnce,
    finishCollecting,
    reviewState,
    pausedView: paused.view,
    cutOffView: paused.cutOffView,
    goOn,
    resume,
    continueAll,
    final,
    running: runningNow,
    waitingRetries: () => retries.size,
    isRetryWaiting: (taskId) => retries.has(taskId),
    repairing: ({ id, status }) => {
      if (status !== "blocked" || !(repairs?.isPlanned(id) || (retries.has(id) && openRepair(db, id))))
        return null;
      return latestBlockedReason(db, id);
    },
    stopRunning,
  };
}

export const RESTART_REASON = "the server restarted while this task was running";

// Call once at startup, before serving. Returns the ids of the tasks it blocked. `worktreesRoot`: this app's own.
// Those whose builder is certainly gone keep their folder and are picked up by resume(). The others are the
// user's to decide on, because something may still be working there.
export function blockTasksFromLastRun(db: Database, worktreesRoot: string): string[] {
  markInterruptedChecks(db);
  return blockTasksLeftRunning(
    db,
    RESTART_REASON,
    (tasks) => {
      const ended = endBuilders(db, worktreesRoot, tasks);
      // No agent had started to work, so there is no builder that could still run.
      for (const task of tasks) if (unfinishedWork(db, task).kind === "start") ended.add(task.id);
      return ended;
    },
    (task) => {
      const goOnWith = unfinishedWork(db, task);
      return cutOffPayload({ goOnWith, unproven: unprovenWork(db, task.id), held: null });
    },
  );
}

// Their work would never be used, so builders that are proven to be ours are ended. Gives the ids of the tasks
// whose builder is certainly gone.
function endBuilders(db: Database, worktreesRoot: string, tasks: Task[]): Set<string> {
  const builders = tasks.flatMap(({ id, worktreePath: folder }) => {
    const mark = builderProcess(db, id);
    const isOurs = folder !== null && isOwnFolder(worktreesRoot, folder);
    return mark !== null && isOurs ? [{ id, mark, folder }] : [];
  });
  const ended = endOldPrograms(builders);
  // eslint-disable-next-line security/detect-object-injection -- the index of a list
  return new Set(builders.filter((_, i) => ended[i]).map(({ id }) => id));
}
