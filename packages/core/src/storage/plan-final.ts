// The last part of a plan's life, read from and written to the event log only: checking everything
// together, bringing it into the project's main branch, or giving it up. A plan's row stays
// 'approved' all that time; the log says what happened after that.
//
// These events have no task. They are saved under "plan:<id>", like the runs of the lead agent.
import type { AllowancePause } from "./allowance.ts";
import type { Database } from "./db.ts";
import { latestTaskEvent, saveEvent, type EventType, type StoredEvent } from "./events.ts";
import { isCompared } from "./tasks.ts";

export const planLogId = (planId: string) => `plan:${planId}`;

// What exactly was checked.
export type PlanCheckFacts = {
  candidate: string; // main and the plan's branch, merged
  mainTip: string; // the two commits the candidate was made from
  planTip: string;
  branch: string; // the project's main branch: main or master
};

export type PlanCheckFailure = {
  reason: string;
  from?: "checks" | "reviewer"; // set when `findings` says what they found
  findings?: string;
};

export type PlanCheck = Omit<PlanCheckFacts, "candidate"> & {
  eventId: number; // of its first event
  candidate: string | null; // null if it could not even be made
  settings: string | null; // see settingsMark in plan-target.ts
  // "open": it is running, or it was cut off.
  result: "passed" | "failed" | "open";
  failure: PlanCheckFailure | null;
  paused: AllowancePause | null; // only for an "open" one: it ended early and has to run again
};

const save = (db: Database, planId: string, type: EventType, payload: Record<string, unknown>) =>
  saveEvent(db, { type, taskId: planLogId(planId), payload: { planId, ...payload } });
const latest = (db: Database, planId: string, type: EventType) =>
  latestTaskEvent(db, planLogId(planId), type);
const textOf = (value: unknown) => (typeof value === "string" ? value : null);

// Where the project's main branch was when the plan began. Saved once: commits that came to main later
// are shown to the user before the final OK, also when nobody noticed how they got there.
export type MainAtStart = { branch: string; tip: string };

export function noteMainAtStart(db: Database, planId: string, main: MainAtStart): void {
  if (mainAtStart(db, planId) === null) save(db, planId, "plan_main_noted", main);
}

// Null for a plan that began before the app saved this, or in a project without a main branch.
export function mainAtStart(db: Database, planId: string): MainAtStart | null {
  const noted = latest(db, planId, "plan_main_noted");
  return noted === null ? null : { branch: String(noted.payload.branch), tip: String(noted.payload.tip) };
}

// Every step in which the app itself moved a main branch, of any project: commit ids are unique.
function appMergesOfMain(db: Database): { from: string; to: string }[] {
  return db
    .prepare(
      "SELECT payload FROM events WHERE type IN ('plan_merge_started', 'plan_undo_started') ORDER BY id",
    )
    .all()
    .map((row) => JSON.parse(String(row.payload)) as { mainBefore?: unknown; candidate?: unknown })
    .map(({ mainBefore, candidate }) => ({ from: String(mainBefore), to: String(candidate) }));
}

export const mergedByApp = (db: Database): Set<string> => new Set(appMergesOfMain(db).map(({ to }) => to));

// True if bringing in plans, one or more in a row, explains how main got from `from` to `to`.
export function appMovedMain(db: Database, from: string, to: string): boolean {
  const reached = new Set([from]);
  for (const step of appMergesOfMain(db)) if (reached.has(step.from)) reached.add(step.to);
  return reached.has(to);
}

// Ends every earlier pass, so it is saved before anything runs.
export function recordPlanCheckStarted(
  db: Database,
  planId: string,
  facts: PlanCheckFacts & { settings: string },
): void {
  save(db, planId, "plan_check_started", facts);
}

export function recordPlanCheckFailed(
  db: Database,
  planId: string,
  facts: Omit<PlanCheckFacts, "candidate"> & { candidate: string | null },
  failure: PlanCheckFailure,
): void {
  save(db, planId, "plan_check_failed", { ...facts, ...failure });
}

// Neither a pass nor a failure: the user's allowance ran low before the reviewer could answer.
export function recordPlanCheckPaused(db: Database, planId: string, paused: AllowancePause): void {
  save(db, planId, "plan_check_paused", { paused });
}

function pauseSince(db: Database, planId: string, since: number): AllowancePause | null {
  const event = latest(db, planId, "plan_check_paused");
  return event !== null && event.id > since ? (event.payload.paused as AllowancePause) : null;
}

// True only if a gate and, after it, a review passed for exactly this candidate since `since`.
function passed(db: Database, planId: string, since: number, candidate: string): boolean {
  const gate = latest(db, planId, "gate_result");
  const review = latest(db, planId, "review_result");
  if (gate === null || review === null || gate.id < since || review.id < gate.id) return false;
  const passedFor = ({ payload }: StoredEvent) =>
    payload.passed === true && payload.commit === candidate && payload.mayStillRun !== true;
  if (!passedFor(gate) || !passedFor(review) || review.payload.verdict !== "pass") return false;
  return isCompared(db, planLogId(planId), review);
}

// The newest check of the plan, or null if there was none.
export function latestPlanCheck(db: Database, planId: string): PlanCheck | null {
  const started = latest(db, planId, "plan_check_started");
  const failed = latest(db, planId, "plan_check_failed");
  // A check that could not make its candidate has no start.
  const isFailed = failed !== null && failed.id > (started?.id ?? 0);
  const event = isFailed ? failed : started;
  if (event === null) return null;
  const { payload } = event;
  const candidate = textOf(payload.candidate);
  const isPassed = !isFailed && candidate !== null && passed(db, planId, event.id, candidate);
  const from = payload.from === "checks" || payload.from === "reviewer" ? payload.from : undefined;
  return {
    eventId: started !== null && candidate !== null ? started.id : event.id,
    candidate,
    mainTip: String(payload.mainTip),
    planTip: String(payload.planTip),
    branch: String(payload.branch),
    settings: isFailed ? null : textOf(payload.settings),
    result: isFailed ? "failed" : isPassed ? "passed" : "open",
    failure: isFailed
      ? { reason: String(payload.reason), from, findings: textOf(payload.findings) ?? undefined }
      : null,
    paused: isFailed || isPassed ? null : pauseSince(db, planId, event.id),
  };
}

export type PlanMerge = {
  candidate: string;
  mainBefore: string; // where main was: a later rollback needs it
  planTip: string;
  branch: string;
};

// Saved just before main moves. If the app dies then, the next start knows what to look for.
export function recordPlanMergeStarted(
  db: Database,
  planId: string,
  merge: PlanMerge & { inProject: boolean },
): void {
  save(db, planId, "plan_merge_started", merge);
}

export function recordPlanMergeFailed(db: Database, planId: string, merge: PlanMerge, reason: string): void {
  save(db, planId, "plan_merge_failed", { ...merge, reason });
}

// A merge that was begun and of which the log does not say how it ended, or null.
export function openPlanMerge(db: Database, planId: string): (PlanMerge & { inProject: boolean }) | null {
  const started = latest(db, planId, "plan_merge_started");
  if (started === null) return null;
  const failed = latest(db, planId, "plan_merge_failed");
  if ((failed?.id ?? 0) > started.id || planEnd(db, planId) !== null) return null;
  const { candidate, mainBefore, planTip, branch, inProject } = started.payload;
  return {
    candidate: String(candidate),
    mainBefore: String(mainBefore),
    planTip: String(planTip),
    branch: String(branch),
    inProject: inProject === true,
  };
}

// Why the newest try to bring this check's candidate into main did not work, or null.
export function planMergeFailure(db: Database, planId: string, check: PlanCheck): string | null {
  const failed = latest(db, planId, "plan_merge_failed");
  return failed !== null && failed.id > check.eventId ? textOf(failed.payload.reason) : null;
}

export function listPlansWithOpenMerge(db: Database): string[] {
  return db
    .prepare("SELECT DISTINCT task_id FROM events WHERE type = 'plan_merge_started' ORDER BY task_id")
    .all()
    .map((row) => String(row.task_id).replace(/^plan:/, ""))
    .filter((planId) => openPlanMerge(db, planId) !== null);
}

// Plans whose newest check was cut off. Only right at the start of the app: nothing runs then.
export function listPlansWithOpenCheck(db: Database): string[] {
  return db
    .prepare("SELECT DISTINCT task_id FROM events WHERE type = 'plan_check_started' ORDER BY task_id")
    .all()
    .map((row) => String(row.task_id).replace(/^plan:/, ""))
    .filter((planId) => planEnd(db, planId) === null && latestPlanCheck(db, planId)?.result === "open");
}

// The plan is in the project's main branch. From now on its tasks hold no files (listLockingTasks).
export function recordPlanMerged(db: Database, planId: string, merge: PlanMerge, tasks: string[]): void {
  const { candidate, mainBefore, planTip, branch } = merge;
  save(db, planId, "plan_merged", { candidate, mainBefore, planTip, branch, tasks, byHand: false });
}

// The user merged the plan's branch on their own. Nobody knows where main was before that, and none of
// the app's checks ran on the result.
export function recordPlanMergedByHand(
  db: Database,
  planId: string,
  merge: { mainTip: string; planTip: string; branch: string; tasks: string[] },
): void {
  save(db, planId, "plan_merged", { candidate: null, mainBefore: null, ...merge, byHand: true });
}

// The user gives the collected work up. Its branch stays, its tasks hold no files any more.
export function recordPlanDropped(
  db: Database,
  planId: string,
  dropped: { planTip: string; tasks: string[]; maybeInMain: boolean },
): void {
  save(db, planId, "plan_dropped", dropped);
}

export type PlanEnd =
  | { kind: "merged"; planTip: string; branch: string; byHand: boolean; merge: PlanMerge | null }
  | { kind: "dropped"; planTip: string };

// How the plan ended, or null while it has not. The end is final.
export function planEnd(db: Database, planId: string): PlanEnd | null {
  const merged = latest(db, planId, "plan_merged");
  if (merged !== null) {
    const { candidate, mainBefore, byHand } = merged.payload;
    const facts = { planTip: String(merged.payload.planTip), branch: String(merged.payload.branch) };
    const known = typeof candidate === "string" && typeof mainBefore === "string";
    const merge = known ? { candidate, mainBefore, ...facts } : null;
    return { kind: "merged", ...facts, byHand: byHand === true, merge };
  }
  const dropped = latest(db, planId, "plan_dropped");
  return dropped === null ? null : { kind: "dropped", planTip: String(dropped.payload.planTip) };
}
