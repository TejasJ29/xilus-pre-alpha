// Taking a plan out of the project's main branch again, read from and written to the event log only.
// Saved under "plan:<id>", like the rest of a plan's end (plan-final.ts).
import type { Database } from "./db.ts";
import { latestTaskEvent, saveEvent, type EventType } from "./events.ts";
import { planLogId } from "./plan-final.ts";

// What exactly was checked.
export type UndoFacts = {
  candidate: string; // main without the plan
  work: string; // the commit that takes the plan out of the main it made; merged with main as it is now
  mainTip: string;
  branch: string;
  settings: string; // see settingsMark in plan-target.ts
};

export type UndoCheck = UndoFacts & {
  eventId: number; // of its first event
  // "failed": the project's checks say no, which the user may overrule. "again": they say nothing about
  // the undo. "open": they run, or were cut off.
  result: "passed" | "failed" | "again" | "open";
  reason: string | null;
  findings: string | null; // the end of the checks' output
};

const save = (db: Database, planId: string, type: EventType, payload: Record<string, unknown>) =>
  saveEvent(db, { type, taskId: planLogId(planId), payload: { planId, ...payload } });
const latest = (db: Database, planId: string, type: EventType) =>
  latestTaskEvent(db, planLogId(planId), type);
const textOf = (value: unknown) => (typeof value === "string" ? value : null);

export function recordUndoCheckStarted(db: Database, planId: string, facts: UndoFacts): void {
  save(db, planId, "plan_undo_check_started", facts);
}

export function recordUndoChecked(
  db: Database,
  planId: string,
  candidate: string,
  end: { result: "passed" | "failed" | "again"; reason?: string; findings?: string },
): void {
  save(db, planId, "plan_undo_checked", { candidate, ...end });
}

export function latestUndoCheck(db: Database, planId: string): UndoCheck | null {
  const started = latest(db, planId, "plan_undo_check_started");
  if (started === null) return null;
  const { candidate, work, mainTip, branch, settings } = started.payload;
  const facts = {
    eventId: started.id,
    ...{ candidate: String(candidate), work: String(work), mainTip: String(mainTip) },
    ...{ branch: String(branch), settings: String(settings) },
  };
  const ended = latest(db, planId, "plan_undo_checked");
  if (ended === null || ended.id < started.id || ended.payload.candidate !== facts.candidate) {
    return { ...facts, result: "open", reason: null, findings: null };
  }
  const { result, reason, findings } = ended.payload;
  // Anything unknown counts as no answer.
  const known = result === "passed" || result === "failed" ? result : "again";
  return { ...facts, result: known, reason: textOf(reason), findings: textOf(findings) };
}

export type UndoMove = { candidate: string; mainBefore: string; branch: string };

// Saved just before main moves. If the app dies then, the next start knows what to look for.
// `despiteFailure`: the user wanted it although the checks failed.
export function recordUndoStarted(
  db: Database,
  planId: string,
  undo: UndoMove & { inProject: boolean; despiteFailure: boolean },
): void {
  save(db, planId, "plan_undo_started", undo);
}

export function recordUndoFailed(db: Database, planId: string, undo: UndoMove, reason: string): void {
  save(db, planId, "plan_undo_failed", { ...undo, reason });
}

export function recordUndone(db: Database, planId: string, undo: UndoMove): void {
  save(db, planId, "plan_undone", undo);
}

const moveIn = (payload: Record<string, unknown>): UndoMove => ({
  candidate: String(payload.candidate),
  mainBefore: String(payload.mainBefore),
  branch: String(payload.branch),
});

// How the plan was taken out, or null if it was not. Final, as the plan's end is.
export function planUndone(db: Database, planId: string): UndoMove | null {
  const undone = latest(db, planId, "plan_undone");
  return undone === null ? null : moveIn(undone.payload);
}

// An undo that was begun and of which the log does not say how it ended, or null.
export function openUndo(db: Database, planId: string): (UndoMove & { inProject: boolean }) | null {
  const started = latest(db, planId, "plan_undo_started");
  if (started === null || planUndone(db, planId) !== null) return null;
  if ((latest(db, planId, "plan_undo_failed")?.id ?? 0) > started.id) return null;
  return { ...moveIn(started.payload), inProject: started.payload.inProject === true };
}

// Why the newest try did not work: it can name files that are half done. `since`: only after that event.
export function undoFailure(db: Database, planId: string, since = 0): string | null {
  const failed = latest(db, planId, "plan_undo_failed");
  return failed !== null && failed.id > since ? textOf(failed.payload.reason) : null;
}

function plansWith(db: Database, type: EventType): string[] {
  return db
    .prepare("SELECT DISTINCT task_id FROM events WHERE type = ? ORDER BY task_id")
    .all(type)
    .map((row) => String(row.task_id).replace(/^plan:/, ""));
}

export const listPlansWithOpenUndo = (db: Database) =>
  plansWith(db, "plan_undo_started").filter((planId) => openUndo(db, planId) !== null);

// Only right at the start of the app: nothing runs then.
export const listPlansWithOpenUndoCheck = (db: Database) =>
  plansWith(db, "plan_undo_check_started").filter(
    (planId) => planUndone(db, planId) === null && latestUndoCheck(db, planId)?.result === "open",
  );
