// The tasks that were paused because the user's Claude allowance runs low: which of them go on by
// themselves, which wait for the user's Continue, and which can only be built anew. The task runner
// (task-runner.ts) owns the jobs, folders and places; this only decides.
import type { AllowancePause } from "../storage/allowance.ts";
import type { Database } from "../storage/db.ts";
import {
  listPausedTasks,
  taskCutOff,
  taskPause,
  waitingWork,
  type GoOnWith,
  type Waiting,
} from "../storage/pauses.ts";
import type { Plan } from "../storage/plans.ts";
import { changeTaskStatus, getTask, tryMayStillRun, type Task } from "../storage/tasks.ts";
import type { BuildConfig } from "./build-task.ts";
import { shortReason } from "./findings.ts";
import { folderProblem } from "./go-on.ts";
import type { PauseNow } from "./pausing.ts";

// Something that waits because of a pause, for the screen. `until` is ISO 8601.
// "by_itself": it goes on when the pause ends. "on_continue": it waits for the user's Continue.
// "try_again": it cannot go on where it was, and `why` says why; Try again builds the task anew.
export type PausedView = AllowancePause & {
  goesOn: "by_itself" | "on_continue" | "try_again";
  why: string | null;
};
// The same for a step that was cut off because the app closed. "by_itself": it goes on. "on_go_on": it waits
// for the user's Go on, and `why` says why. "try_again": only a new try helps.
export type CutOffView = { goesOn: "by_itself" | "on_go_on" | "try_again"; why: string | null };
// What cannot go on, for the user.
export type CannotGoOn = { id: string; kind: "task" | "plan"; reason: string };

// What the task runner knows and does.
export type PausedTasksConfig = {
  config: BuildConfig;
  pauseNow: PauseNow;
  planOf: (task: Task) => Plan | null; // null if nothing of its plan may start any more
  isRunning: (taskId: string) => boolean;
  isRetryWaiting: (taskId: string) => boolean;
  isFolderQuiet: (taskId: string) => boolean; // known, and nothing seen that lives on in it
  areFilesFree: (task: Task, plan: Plan) => boolean;
  isFull: () => boolean; // no free place for an agent
  check: (taskId: string) => { ok: true } | { ok: false; kind: string; reason?: string };
  // `task` has just left 'blocked'. Takes a place.
  launch: (task: Task, plan: Plan, goOnWith: Exclude<GoOnWith, { kind: "check" }>) => void;
};

export type PausedTasks = {
  // The job of this task has ended. If that was because of a pause, it goes on by itself later. Never throws.
  jobEnded: (taskId: string) => void;
  forget: (taskId: string) => void;
  clear: () => void;
  // Lets those go on that wait for it. Adds the ids of what started.
  start: (started: string[]) => void;
  view: (task: Pick<Task, "id" | "status">) => PausedView | null;
  cutOffView: (task: Pick<Task, "id" | "status">) => CutOffView | null;
  // Picks a waiting step up as soon as there is room for it.
  add: (taskId: string) => void;
  // Why it could not be picked up, or null.
  refusal: (taskId: string) => string | null;
  // The user pressed Continue. `fill` starts what can start now.
  continueAll: (fill: () => void) => { goingOn: string[]; cannot: CannotGoOn[] };
};

// `tryAgain`: only a new try helps.
type NoGoOn = { tryAgain: boolean; why: string };

const tryAgain = (why: string): NoGoOn => ({
  tryAgain: true,
  why: `${why}; press Try again to build the task anew in a new folder`,
});

export function createPausedTasks(db: Database, runner: PausedTasksConfig): PausedTasks {
  // Paused since the app started, or the user pressed Continue. Only in memory: after a restart they
  // wait for the user.
  const goingOn = new Set<string>();
  // Why the last attempt to go on did not work.
  const refusals = new Map<string, NoGoOn>();

  // Why the task cannot go on in the folder it has, from what the log and this run of the app know.
  function noGoOn({ id }: Pick<Task, "id">, { goOnWith, unproven }: Waiting): NoGoOn | null {
    if (goOnWith.kind === "start" || goOnWith.kind === "check") return null;
    if (unproven) return tryAgain("its agent was stopped before it proved its limits");
    if (tryMayStillRun(db, id) || !runner.isFolderQuiet(id)) {
      return tryAgain("something may still be running in its folder");
    }
    return null;
  }

  // The same, and also looks at the agent and the folder.
  function whyNot(task: Task, pause: Waiting, plan: Plan): NoGoOn | null {
    const { goOnWith } = pause;
    if (goOnWith.kind === "check") return null; // `check` looks itself
    // Half-done work is finished by its agent, also when that is switched off by now. New work is not begun.
    const isUnderWay = goOnWith.kind !== "start";
    const agent = runner.config.agents.find(task.assignedAgent, { isUnderWay });
    if (!agent.ok) return { tryAgain: false, why: agent.reason };
    const known = noGoOn(task, pause);
    if (known !== null || goOnWith.kind === "start") return known;
    const problem = folderProblem(db, task, goOnWith, plan.projectDir, runner.config);
    return problem === null ? null : tryAgain(`it cannot go on in its folder: ${problem}`);
  }

  // The same try goes on, with the same count of failed rounds. A place must be free.
  function goOn(task: Task, pause: Waiting, plan: Plan): NoGoOn | null {
    const { goOnWith } = pause;
    if (goOnWith.kind === "check") {
      const result = runner.check(task.id);
      return result.ok ? null : { tryAgain: false, why: result.reason ?? "the task was not found" };
    }
    const problem = whyNot(task, pause, plan);
    if (problem !== null) return problem;
    const back = changeTaskStatus(db, task.id, task.statusBeforeBlock!, { continued: true });
    runner.launch(back, plan, goOnWith);
    return null;
  }

  function jobEnded(taskId: string): void {
    try {
      const task = getTask(db, taskId);
      const pause = task === null ? null : taskPause(db, task);
      if (task !== null && pause !== null && noGoOn(task, pause) === null) goingOn.add(taskId);
    } catch (err) {
      console.error(`could not see if task ${taskId} was paused: ${shortReason(err)}`);
    }
  }

  function start(started: string[]): void {
    for (const id of goingOn) {
      const task = getTask(db, id);
      const pause = task === null ? null : waitingWork(db, task);
      const plan = task === null ? null : runner.planOf(task);
      if (task === null || pause === null || plan === null) {
        goingOn.delete(id);
        continue;
      }
      if (runner.isRunning(id) || !runner.areFilesFree(task, plan)) continue;
      if (pause.goOnWith.kind !== "check" && runner.isFull()) continue;
      const problem = goOn(task, pause, plan);
      goingOn.delete(id);
      if (problem === null) started.push(id);
      else refusals.set(id, problem);
    }
  }

  function view(task: Pick<Task, "id" | "status">): PausedView | null {
    const pause = taskPause(db, task);
    if (pause === null) return null;
    const { id } = task;
    // Another window may have run low since: then it takes longer.
    const { window, percent, limit, until } = runner.pauseNow() ?? pause;
    const facts = { window, percent, limit, until };
    const byItself = { ...facts, goesOn: "by_itself", why: null } as const;
    if (runner.isRetryWaiting(id)) return byItself;
    const problem = noGoOn(task, pause) ?? refusals.get(id) ?? null;
    if (problem !== null) {
      return { ...facts, goesOn: problem.tryAgain ? "try_again" : "on_continue", why: problem.why };
    }
    // While its job is still ending, `goingOn` does not have it yet.
    if (goingOn.has(id) || runner.isRunning(id)) return byItself;
    return { ...facts, goesOn: "on_continue", why: null };
  }

  function cutOffView(task: Pick<Task, "id" | "status">): CutOffView | null {
    const cut = taskCutOff(db, task);
    if (cut === null) return null;
    const { id } = task;
    const byItself = { goesOn: "by_itself", why: null } as const;
    if (runner.isRetryWaiting(id)) return byItself;
    const problem = noGoOn(task, cut) ?? refusals.get(id) ?? null;
    if (problem !== null) return { goesOn: problem.tryAgain ? "try_again" : "on_go_on", why: problem.why };
    if (goingOn.has(id) || runner.isRunning(id)) return byItself;
    return { goesOn: "on_go_on", why: cut.held };
  }

  function continueAll(fill: () => void): { goingOn: string[]; cannot: CannotGoOn[] } {
    const asked: string[] = [];
    const cannot: CannotGoOn[] = [];
    const no = (id: string, reason: string) => cannot.push({ id, kind: "task", reason });
    const isOnItsWay = (id: string) => goingOn.has(id) || runner.isRetryWaiting(id) || runner.isRunning(id);
    for (const task of listPausedTasks(db)) {
      const plan = runner.planOf(task);
      const problem = plan === null ? null : whyNot(task, taskPause(db, task)!, plan);
      if (runner.isRetryWaiting(task.id)) asked.push(task.id);
      else if (plan === null) no(task.id, "its plan has ended");
      else if (problem !== null) no(task.id, problem.why);
      else {
        asked.push(task.id);
        refusals.delete(task.id);
        if (!runner.isRunning(task.id)) goingOn.add(task.id);
      }
    }
    fill();
    // Only now it shows whether the checks could begin.
    for (const id of asked.filter((id) => !isOnItsWay(id))) {
      no(id, refusals.get(id)?.why ?? "it could not be started");
    }
    return { goingOn: asked.filter(isOnItsWay), cannot };
  }

  return {
    jobEnded,
    forget(taskId) {
      goingOn.delete(taskId);
      refusals.delete(taskId);
    },
    clear: () => goingOn.clear(),
    start,
    view,
    cutOffView,
    add(taskId) {
      refusals.delete(taskId);
      goingOn.add(taskId);
    },
    refusal: (taskId) => refusals.get(taskId)?.why ?? null,
    continueAll,
  };
}
