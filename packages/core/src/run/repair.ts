// The app repairs small problems itself (SPEC section 4c): it tries a blocked step again after a short
// wait, at most twice for one cause and five times in all, then with a stronger agent, and only then asks
// the user. What is the user's (reasons.ts) is never touched. Nothing counts as passed that did not pass:
// a repair is nothing but a new try or a new check.
import type { Database } from "../storage/db.ts";
import { latestTaskEvent } from "../storage/events.ts";
import { waitingWork } from "../storage/pauses.ts";
import { openRepair, repairCount, savePlanned, type Planned } from "../storage/repairs.ts";
import { blockedSecrets } from "../storage/secrets.ts";
import { getTask } from "../storage/tasks.ts";
import { ruleFor } from "./reasons.ts";

export const MAX_SAME_CAUSE = 2;
export const MAX_REPAIRS = 5;

export type RepairOptions = { waitsMs: number[] };
export const REPAIR_WAITS: RepairOptions = { waitsMs: [10_000, 60_000] };

export type Repairs = {
  // Plans a repair of this blocked step if the app may make one. False: it may not, or has used them up.
  plan: (taskId: string) => boolean;
  // At the start of the app: what was planned and did not happen yet.
  resume: (taskId: string) => boolean;
  isPlanned: (taskId: string) => boolean;
  cancel: (taskId: string) => void;
  close: () => void;
};

export function createRepairs(
  db: Database,
  options: RepairOptions,
  run: (taskId: string, planned: Planned) => void,
): Repairs {
  const timers = new Map<string, ReturnType<typeof setTimeout>>();

  function cancel(taskId: string): void {
    clearTimeout(timers.get(taskId));
    timers.delete(taskId);
  }

  function schedule(taskId: string, planned: Planned): void {
    cancel(taskId);
    const timer = setTimeout(
      () => {
        timers.delete(taskId);
        try {
          // Only if nothing has happened to it since.
          if (openRepair(db, taskId) !== null) run(taskId, planned);
        } catch (err) {
          console.error(`could not repair task ${taskId}: ${err instanceof Error ? err.message : "unknown"}`);
        }
      },
      Math.max(0, planned.at - Date.now()),
    );
    timer.unref();
    timers.set(taskId, timer);
  }

  function plan(taskId: string): boolean {
    const task = getTask(db, taskId);
    if (task?.status !== "blocked" || timers.has(taskId)) return false;
    // A pause, a finding and a step cut off by closing the app each have a way of their own.
    if (waitingWork(db, task) !== null || blockedSecrets(db, task) !== null) return false;
    const block = latestTaskEvent(db, taskId, "task_blocked");
    if (block === null || block.payload.mayStillRun === true) return false;
    const { cause, how } = ruleFor(String(block.payload.reason ?? ""));
    if (how === "user") return false;
    const { same, all } = repairCount(db, taskId, cause);
    if (same >= MAX_SAME_CAUSE || all >= MAX_REPAIRS) return false;
    const wait = options.waitsMs[Math.min(same, options.waitsMs.length - 1)] ?? 0;
    // The second time for the same cause the Lead looks first, so that the try differs.
    const planned = { cause, how, at: Date.now() + wait, look: how === "rebuild" && same > 0 };
    savePlanned(db, taskId, planned);
    schedule(taskId, planned);
    return true;
  }

  return {
    plan,
    resume(taskId) {
      const planned = openRepair(db, taskId);
      if (planned === null) return false;
      schedule(taskId, planned);
      return true;
    },
    isPlanned: (taskId) => timers.has(taskId),
    cancel,
    close() {
      for (const taskId of [...timers.keys()]) cancel(taskId);
    },
  };
}
