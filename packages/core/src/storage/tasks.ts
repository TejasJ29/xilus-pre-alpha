// The task queue. Every change to a task also writes an event, in the same
// transaction, so the log and the tasks can never disagree.
import { randomUUID } from "node:crypto";
import { isSize, type Size } from "../agents/size-table.ts";
import { removeHidden } from "../hidden-chars.ts";
import { inTransaction, type Database } from "./db.ts";
import { latestTaskEvent, listEvents, saveEvent, type EventType, type StoredEvent } from "./events.ts";
import { checkTransition, MAX_FIX_ROUNDS, TASK_STATUSES, type TaskStatus } from "./task-states.ts";

export type Task = {
  id: string;
  parentId: string | null;
  goal: string;
  allowedFiles: string[];
  acceptanceTest: string;
  dependencies: string[];
  role: string | null; // a role of the plan's template; null for tasks made before roles existed
  assignedAgent: string | null;
  assignmentReason: string | null;
  status: TaskStatus;
  statusBeforeBlock: TaskStatus | null;
  failedReviews: number;
  branch: string | null;
  worktreePath: string | null;
  planId: string | null; // the approved plan it came from, if any
  createdAt: string;
  updatedAt: string;
};

export type NewTask = {
  goal: string;
  allowedFiles: string[];
  acceptanceTest: string;
  parentId?: string | null;
  dependencies?: string[];
  role?: string | null;
  assignedAgent?: string | null;
  assignmentReason?: string | null;
  size?: Size | undefined; // how heavy the step is, and why; kept in the task_created event
  sizeReason?: string | undefined;
};

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

// Control and invisible characters (and the bidi overrides that can make text read differently from
// what it is) could hide text or fake structure in an agent's prompt or in a terminal. Goals and
// acceptance tests may span lines, so tab and line breaks are fine there; file names get none at all.
export function hasControlChars(text: string, allowLineBreaks: boolean): boolean {
  return removeHidden(text, allowLineBreaks ? "\t\n\r" : "") !== text;
}

// SPEC section 5: no task without a goal, allowed files and an acceptance test.
export function validateNewTask(input: NewTask): void {
  if (!isNonEmptyString(input.goal)) throw new Error("task needs a goal");
  if (!isNonEmptyString(input.acceptanceTest)) throw new Error("task needs an acceptance test");
  if (hasControlChars(input.goal, true)) throw new Error("goal must not contain control characters");
  if (hasControlChars(input.acceptanceTest, true)) {
    throw new Error("acceptance test must not contain control characters");
  }
  if (!Array.isArray(input.allowedFiles) || input.allowedFiles.length === 0) {
    throw new Error("task needs at least one allowed file");
  }
  if (!input.allowedFiles.every(isNonEmptyString)) throw new Error("allowed files must be non-empty strings");
  if (input.allowedFiles.some((f) => hasControlChars(f, false))) {
    throw new Error("allowed files must not contain control characters");
  }
  if (input.dependencies && !input.dependencies.every(isNonEmptyString)) {
    throw new Error("dependencies must be task ids");
  }
}

export function createTask(db: Database, input: NewTask, agentId: string | null = null): Task {
  return inTransaction(db, () => insertTask(db, input, agentId));
}

// createTask without its own transaction, for a caller that is already inside one (SQLite cannot
// nest them). `from` lets plan approval choose the ids first, so dependencies can point anywhere.
export function insertTask(
  db: Database,
  input: NewTask,
  agentId: string | null = null,
  from: { id?: string; planId?: string } = {},
): Task {
  validateNewTask(input);
  const now = new Date().toISOString();
  const id = from.id ?? randomUUID();
  db.prepare(
    `INSERT INTO tasks (id, parent_id, goal, allowed_files, acceptance_test, dependencies,
                        assigned_agent, assignment_reason, status, created_at, updated_at, plan_id, role)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'todo', ?, ?, ?, ?)`,
  ).run(
    id,
    input.parentId ?? null,
    input.goal.trim(),
    JSON.stringify(input.allowedFiles),
    input.acceptanceTest.trim(),
    JSON.stringify(input.dependencies ?? []),
    input.assignedAgent ?? null,
    input.assignmentReason ?? null,
    now,
    now,
    from.planId ?? null,
    input.role ?? null,
  );
  const sized = input.size === undefined ? {} : { size: input.size, sizeReason: input.sizeReason };
  const payload = { goal: input.goal.trim(), ...sized };
  saveEvent(db, { type: "task_created", agentId, taskId: id, payload });
  return getTaskOrThrow(db, id);
}

// Null for a step without a judged size, such as one from a plan made before there were sizes.
export function taskSize(db: Database, id: string): { size: Size; reason: string | null } | null {
  const { size, sizeReason } = latestTaskEvent(db, id, "task_created")?.payload ?? {};
  if (!isSize(size)) return null;
  return { size, reason: typeof sizeReason === "string" ? sizeReason : null };
}

export function getTask(db: Database, id: string): Task | null {
  const row = db.prepare("SELECT * FROM tasks WHERE id = ?").get(id);
  return row ? rowToTask(row) : null;
}

// Every task made from one plan, in the order they were created.
export function listPlanTasks(db: Database, planId: string): Task[] {
  return db.prepare("SELECT * FROM tasks WHERE plan_id = ? ORDER BY rowid").all(planId).map(rowToTask);
}

// Tasks of this project whose files a task of plan `planId` may not change now (SPEC section 4): an
// agent is changing them, or the change waits for the user or for the allowance (pauses.ts: unfinished
// files wait in the folder). Also finished work of another plan: it is
// not in the main branch yet, so a task that starts without it would clash with it later. That lock
// ends when the whole plan is in main or was dropped (plan-final.ts).
export function listLockingTasks(db: Database, projectDir: string, planId: string | null): Task[] {
  return db
    .prepare(
      `SELECT tasks.* FROM tasks JOIN plans ON plans.id = tasks.plan_id
       WHERE plans.project_dir = ?
         AND (tasks.status IN ('claimed', 'working', 'review')
              OR (tasks.status = 'blocked'
                  AND (SELECT COALESCE(json_extract(payload, '$.paused.until'), json_extract(payload, '$.cutOff'))
                       FROM events WHERE events.task_id = tasks.id AND events.type = 'task_blocked'
                       ORDER BY events.id DESC LIMIT 1) IS NOT NULL)
              OR (tasks.status = 'done' AND tasks.plan_id IS NOT ?
                  AND NOT EXISTS (SELECT 1 FROM events WHERE events.task_id = 'plan:' || tasks.plan_id
                                  AND events.type IN ('plan_merged', 'plan_dropped'))))`,
    )
    .all(projectDir, planId)
    .map(rowToTask);
}

// Where the task's work lives. Not a state change, so it writes no event of its own: the caller
// puts both values in the task_started event that follows.
export function setTaskWorkspace(
  db: Database,
  id: string,
  workspace: { branch: string; worktreePath: string },
): Task {
  db.prepare("UPDATE tasks SET branch = ?, worktree_path = ?, updated_at = ? WHERE id = ?").run(
    workspace.branch,
    workspace.worktreePath,
    new Date().toISOString(),
    id,
  );
  return getTaskOrThrow(db, id);
}

// Writes the task_started event once a worktree is ready. A retry of a task that was already
// 'working' when it was blocked has no state left to change, so only the event is saved.
export function recordTaskStarted(db: Database, id: string, details: Record<string, unknown>): void {
  const task = getTaskOrThrow(db, id);
  if (task.status !== "working") {
    changeTaskStatus(db, id, "working", { details });
    return;
  }
  saveEvent(db, { type: "task_started", agentId: task.assignedAgent, taskId: id, payload: details });
}

// At startup nobody is following a task left 'claimed' or 'working': the server that ran it is
// gone. (After a hard crash its builder may live on for a while, but its work is never committed.)
// Each one is blocked. Returns the ids it changed. `cutOff`: what to save with one whose folder is safe to
// use again, so that it is picked up (resume.ts).
// `whichEnded` gives the ids of those whose builder is gone for certain. Asked once, because looking takes time.
export function blockTasksLeftRunning(
  db: Database,
  reason: string,
  whichEnded: (tasks: Task[]) => Set<string> = () => new Set(),
  cutOff: (task: Task) => Record<string, unknown> = () => ({}),
): string[] {
  const tasks = db
    .prepare("SELECT * FROM tasks WHERE status IN ('claimed', 'working') ORDER BY rowid")
    .all()
    .map(rowToTask);
  const ended = whichEnded(tasks);
  for (const task of tasks) {
    const details = ended.has(task.id) ? cutOff(task) : { mayStillRun: true };
    changeTaskStatus(db, task.id, "blocked", { reason, details });
  }
  return tasks.map(({ id }) => id);
}

// True if a builder of any try, or something a check of its work started, may still be alive: its stop
// could not be confirmed, or the server died while it ran. The task's folders must then not be removed.
export function builderMayStillRun(db: Database, id: string): boolean {
  const row = db
    .prepare(
      `SELECT 1 FROM events WHERE task_id = ? AND type IN ('task_blocked', 'task_submitted', 'gate_result', 'review_result')
       AND json_extract(payload, '$.mayStillRun') = 1 LIMIT 1`,
    )
    .get(id);
  return row !== undefined;
}

// Done and cancelled tasks whose status has not changed since then.
export function listTasksOverBefore(db: Database, time: Date): Task[] {
  return db
    .prepare("SELECT * FROM tasks WHERE status IN ('done', 'cancelled') AND updated_at < ? ORDER BY rowid")
    .all(time.toISOString())
    .map(rowToTask);
}

// How many new tries a task has had. Each one begins with one unblock. Going back to 'review' only
// checks the same work again, and a paused task goes on with the same try (`continued`).
export function countRetries(db: Database, id: string): number {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n FROM events
       WHERE task_id = ? AND type = 'task_unblocked' AND json_extract(payload, '$.to') != 'review'
       AND json_extract(payload, '$.continued') IS NULL`,
    )
    .get(id);
  return Number(row?.n ?? 0);
}

// Why the task was last blocked, read from the event log. Null if it never was.
export function latestBlockedReason(db: Database, id: string): string | null {
  const row = db
    .prepare(
      `SELECT json_extract(payload, '$.reason') AS reason FROM events
       WHERE task_id = ? AND type = 'task_blocked' ORDER BY id DESC LIMIT 1`,
    )
    .get(id);
  return typeof row?.reason === "string" ? row.reason : null;
}

// The block that ended the last try in which an agent worked. A later try can end before its agent starts,
// for example because that agent was switched off: that says nothing about the work. Nor does the block that
// is saved when the user gives the step to another agent (agent-change.ts).
export function latestWorkBlock(db: Database, id: string): StoredEvent | null {
  const newest = latestTaskEvent(db, id, "task_blocked");
  const started = latestTaskEvent(db, id, "task_started");
  if (newest === null || started === null) return newest;
  const row = db
    .prepare(
      `SELECT MAX(id) AS id FROM events WHERE task_id = :id AND type = 'task_blocked' AND id > :started
       AND json_extract(payload, '$.givenTo') IS NULL
       AND id < (SELECT COALESCE(MIN(id), :newest + 1) FROM events
                 WHERE task_id = :id AND type = 'task_unblocked' AND id > :started
                 AND json_extract(payload, '$.to') != 'review'
                 AND json_extract(payload, '$.continued') IS NULL)`,
    )
    .get({ id, started: started.id, newest: newest.id });
  if (typeof row?.id !== "number") return newest;
  return listEvents(db, { taskId: id, afterId: row.id - 1, limit: 1 })[0] ?? newest;
}

export type Failure = { from: "checks" | "reviewer" | "lead"; text: string };

// What the checks, the reviewer or the Lead found wrong in the last try, newest first: for the agent of the next
// one. A failure that the same check passed later is fixed, so it does not count. Raw, untrusted text.
export function latestFailure(db: Database, id: string): Failure | null {
  // After a key or password was found, no output of this try is passed on: it might quote it.
  if (latestWorkBlock(db, id)?.payload.secrets !== undefined) return null;
  const rows = db
    .prepare(
      `SELECT type, payload FROM events
       WHERE task_id = ? AND id > ? AND type IN ('gate_result', 'review_result', 'lead_decision') ORDER BY id DESC`,
    )
    .all(id, latestTaskEvent(db, id, "task_started")?.id ?? 0);
  let gatePassed = false;
  let reviewPassed = false;
  let leadSpoke = false;
  for (const row of rows) {
    const { passed, verdict, findings, outputTail, decision, text } = JSON.parse(String(row.payload));
    if (row.type === "gate_result") {
      gatePassed ||= passed === true;
      if (passed === false && !gatePassed && typeof outputTail === "string") {
        return { from: "checks", text: outputTail };
      }
    } else if (row.type === "lead_decision") {
      // The Lead does not say "pass": only its newest word on this try counts.
      if (decision === "change" && !leadSpoke && typeof text === "string") return { from: "lead", text };
      leadSpoke = true;
    } else {
      // The events that only say a task went back to its agent have no verdict.
      reviewPassed ||= verdict === "pass";
      if (verdict === "fail" && !reviewPassed && typeof findings === "string") {
        return { from: "reviewer", text: findings };
      }
    }
  }
  return null;
}

// The report the current try was started with (Fix it), or null. It is kept in the event that began the
// try, so it survives a pause and a restart, and a later try does not see it.
export function tryReport(db: Database, id: string): string | null {
  const row = db
    .prepare(
      `SELECT json_extract(payload, '$.lastTry') AS report FROM events
       WHERE task_id = ? AND type = 'task_unblocked' AND json_extract(payload, '$.to') != 'review'
       AND json_extract(payload, '$.continued') IS NULL ORDER BY id DESC LIMIT 1`,
    )
    .get(id);
  return typeof row?.report === "string" ? row.report : null;
}

// The work a task last handed in, read from the event log. Null if the log does not say.
export type SubmittedWork = {
  baseCommit: string; // where the task's branch started
  commit: string;
  gitLink: string; // the worktree's .git file as it was before any agent worked there
  mayStillRun: boolean; // something this try or its checks started may still be alive
};

export function latestSubmission(db: Database, id: string): SubmittedWork | null {
  const started = latestTaskEvent(db, id, "task_started");
  const submitted = latestTaskEvent(db, id, "task_submitted");
  if (started === null || submitted === null || submitted.id < started.id) return null;
  const { baseCommit, gitLink } = started.payload;
  const { commit } = submitted.payload;
  if (typeof baseCommit !== "string" || typeof gitLink !== "string" || typeof commit !== "string")
    return null;
  return { baseCommit, commit, gitLink, mayStillRun: tryMayStillRun(db, id) };
}

// True if something this try or its checks started may still be alive. Any event of the try counts, not
// only the submission: a check run can leave something behind too. A builder's own mark says nothing about
// that, and is not read, because a damaged one would keep the app from starting (CASE is tried in order).
export function tryMayStillRun(db: Database, id: string): boolean {
  const started = latestTaskEvent(db, id, "task_started");
  const left = db
    .prepare(
      `SELECT 1 FROM events WHERE task_id = ? AND id > ?
       AND CASE type WHEN 'builder_process' THEN 0 ELSE json_extract(payload, '$.mayStillRun') END = 1 LIMIT 1`,
    )
    .get(id, started?.id ?? 0);
  return left !== undefined;
}

// The warning saved with the work a task last handed in: changed files that decide what its checks do.
// Empty once a new try has begun, because that try's work is not handed in yet, or once the step has another
// agent: the work of the one before it does not count any more.
export function submittedCheckFiles(db: Database, id: string): string[] {
  const checkFiles = currentSubmission(db, id)?.payload.checkFiles;
  return Array.isArray(checkFiles) ? checkFiles.map(String) : [];
}

// The commit the current try last handed in, or null. The screen sends it back with the user's
// decision, so the decision is about exactly what the user looked at.
export function submittedCommit(db: Database, id: string): string | null {
  const commit = currentSubmission(db, id)?.payload.commit;
  return typeof commit === "string" ? commit : null;
}

function currentSubmission(db: Database, id: string): StoredEvent | null {
  const submitted = latestTaskEvent(db, id, "task_submitted");
  if (submitted === null) return null;
  const newTry = db
    .prepare(
      `SELECT 1 FROM events WHERE task_id = ? AND id > ?
       AND (type IN ('task_started', 'agent_changed') OR (type = 'task_unblocked' AND json_extract(payload, '$.to') != 'review'
                                      AND json_extract(payload, '$.continued') IS NULL))
       LIMIT 1`,
    )
    .get(id, submitted.id);
  return newTry === undefined ? submitted : null;
}

// A reviewer's PASS is saved at once, but it counts only when the app has also compared what the checks
// could have changed behind its back. Saved apart, so that a crash in between, or a save that fails,
// always means: check again. `logId` is a task's id, or a plan's (plan-final.ts).
export function recordReviewCompared(db: Database, logId: string, commit: string): void {
  saveEvent(db, { type: "review_compared", taskId: logId, payload: { commit } });
}

// Passes from before the app saved that have no `toCompare`, and count as they did.
export function isCompared(db: Database, logId: string, review: StoredEvent): boolean {
  if (review.payload.toCompare !== true) return true;
  const compared = latestTaskEvent(db, logId, "review_compared");
  return compared !== null && compared.id > review.id && compared.payload.commit === review.payload.commit;
}

// True only if the newest gate and, after it, the newest review both passed for exactly the commit
// that was handed in last. Anything else, also an older pass, means the checks must run again.
export function checksPassed(db: Database, id: string): boolean {
  const submitted = latestTaskEvent(db, id, "task_submitted");
  const gate = latestTaskEvent(db, id, "gate_result");
  const review = latestTaskEvent(db, id, "review_result");
  if (submitted === null || gate === null || review === null) return false;
  const commit = submitted.payload.commit;
  if (typeof commit !== "string" || gate.id < submitted.id || review.id < gate.id) return false;
  // Once a task was blocked, only checks run after that count.
  const unblocked = latestTaskEvent(db, id, "task_unblocked");
  if (unblocked !== null && gate.id < unblocked.id) return false;
  const passedFor = (payload: Record<string, unknown>) =>
    payload.passed === true && payload.commit === commit && payload.mayStillRun !== true;
  if (!passedFor(gate.payload) || !passedFor(review.payload)) return false;
  return review.payload.verdict === "pass" && isCompared(db, id, review);
}

// The caller must have checked that this work passed and that the task's branch still points to it.
export function recordApproval(
  db: Database,
  id: string,
  { commit, baseCommit }: SubmittedWork,
  by: Approver = "user",
): void {
  saveEvent(db, { type: "task_approved", taskId: id, payload: { commit, baseCommit, by } });
}

// Who accepted a task's work into its plan.
export type Approver = "user" | "lead";

export function approvedBy(db: Database, id: string): Approver | null {
  const approved = latestTaskEvent(db, id, "task_approved");
  if (approved === null) return null;
  return approved.payload.by === "lead" ? "lead" : "user";
}

// The commit the user or the Lead approved, or null if there is no approval that still counts. Anything the log
// says about the task after the approval ends it (a check, a block, a send-back, a cancel, ...), so an
// event type added later does so too. Only a late usage count changes nothing about the work.
//
// The log cannot know that the task's branch was moved: a merge must read the branch again and
// compare it with this commit.
export function approvedCommit(db: Database, id: string): string | null {
  const approved = latestTaskEvent(db, id, "task_approved");
  if (approved === null) return null;
  const newer = db
    .prepare("SELECT 1 FROM events WHERE task_id = ? AND id > ? AND type != 'usage_recorded' LIMIT 1")
    .get(id, approved.id);
  const { commit } = approved.payload;
  if (newer !== undefined || typeof commit !== "string") return null;
  return checksPassed(db, id) && commit === submittedCommit(db, id) ? commit : null;
}

// Tasks in 'review' that passed everything and wait for somebody to accept them.
export function listTasksToDecide(db: Database): Task[] {
  return db
    .prepare("SELECT * FROM tasks WHERE status = 'review' ORDER BY rowid")
    .all()
    .map(rowToTask)
    .filter((task) => checksPassed(db, task.id) && approvedCommit(db, task.id) === null);
}

// Tasks in 'review' whose approval still counts: their work is approved but not collected.
export function listApprovedTasks(db: Database): Task[] {
  return db
    .prepare("SELECT * FROM tasks WHERE status = 'review' ORDER BY rowid")
    .all()
    .map(rowToTask)
    .filter((task) => approvedCommit(db, task.id) !== null);
}

// Tasks whose work is on their plan's branch.
export function listCollectedTasks(db: Database): Task[] {
  return db
    .prepare("SELECT * FROM tasks WHERE status = 'done' AND plan_id IS NOT NULL ORDER BY rowid")
    .all()
    .map(rowToTask);
}

export type Merge = {
  commit: string; // the approved work
  mergeCommit: string;
  into: string; // the plan's branch
  baseCommit: string; // where the task started
};

// review -> done, with the event that says where the work is now. The merge must have been made.
export function recordMerged(db: Database, id: string, merge: Merge): Task {
  return changeTaskStatus(db, id, "done", { details: { ...merge } });
}

// What was merged into the plan's branch, oldest first, as the log says.
export function planMerges(db: Database, planId: string): (Merge & { taskId: string })[] {
  return db
    .prepare(
      `SELECT events.task_id AS task, payload FROM events JOIN tasks ON tasks.id = events.task_id
       WHERE tasks.plan_id = ? AND events.type = 'merged' AND json_extract(payload, '$.mergeCommit') IS NOT NULL
       ORDER BY events.id`,
    )
    .all(planId)
    .map((row) => {
      const { commit, mergeCommit, into, baseCommit } = JSON.parse(String(row.payload)) as Merge;
      return { taskId: String(row.task), commit, mergeCommit, into, baseCommit };
    });
}

export type Collected = {
  branch: string;
  commit: string; // where the plan's branch must be now
  tasks: string[]; // the tasks whose work it holds, oldest first
};

// What is on the plan's branch according to the log, or null if nothing was collected yet.
export function planCollected(db: Database, planId: string): Collected | null {
  const merges = planMerges(db, planId);
  const last = merges.at(-1);
  if (last === undefined) return null;
  return { branch: last.into, commit: last.mergeCommit, tasks: merges.map((merge) => merge.taskId) };
}

// Ends an earlier pass, and any approval of it, because the checks are run again. Saved before they
// start, so it also holds if they are cut off: this is the newest review, and it did not pass.
export function endPass(db: Database, id: string): void {
  if (!checksPassed(db, id)) return;
  const commit = submittedCommit(db, id);
  const reason = "the user had the checks run again, so the earlier pass no longer counts";
  saveEvent(db, { type: "review_result", taskId: id, payload: { passed: false, commit, reason } });
}

// The Lead sent work back that had passed, and its agent left it as it was: working -> review, with the same
// commit. The pass was about that commit, and a commit never changes, so it still counts. It is saved
// again, because only what is newer than the submission counts (checksPassed). False, with nothing saved,
// if this is not such work.
export function handInUnchanged(db: Database, id: string, details: Record<string, unknown>): boolean {
  const submitted = latestTaskEvent(db, id, "task_submitted");
  const sentBack = latestTaskEvent(db, id, "lead_decision");
  const commit = submitted?.payload.commit;
  if (typeof commit !== "string" || sentBack?.payload.commit !== commit) return false;
  if (sentBack.payload.decision !== "change") return false;
  changeTaskStatus(db, id, "review", { details: { ...submitted!.payload, ...details } });
  // The Lead is only asked about work that passed, so that pass is the newest one before its words. If it
  // is not there after all, the work does not count as passed, and the checks run again.
  for (const type of ["gate_result", "review_result"] as const) {
    const row = db
      .prepare(
        "SELECT payload FROM events WHERE task_id = ? AND type = ? AND id < ? ORDER BY id DESC LIMIT 1",
      )
      .get(id, type, sentBack.id);
    if (row === undefined) return true;
    const payload = JSON.parse(String(row.payload)) as Record<string, unknown>;
    saveEvent(db, { type, taskId: id, payload: { ...payload, savedAgain: true } });
  }
  recordReviewCompared(db, id, commit);
  return true;
}

// The checks of a task begin, or are ended because the app is closing and nothing of them is left.
export function recordCheckRun(db: Database, id: string, state: "running" | "closed"): void {
  saveEvent(db, { type: "check_run", taskId: id, payload: { state } });
}

// True if the app ended the last checks of this work itself, so nothing of them is left behind.
export function closedCleanly(db: Database, id: string): boolean {
  const run = latestTaskEvent(db, id, "check_run");
  const submitted = latestTaskEvent(db, id, "task_submitted");
  return run !== null && run.payload.state === "closed" && run.id > (submitted?.id ?? 0);
}

export const listBlockedTaskIds = (db: Database): string[] =>
  db
    .prepare("SELECT id FROM tasks WHERE status = 'blocked' ORDER BY rowid")
    .all()
    .map((row) => String(row.id));

export const listReviewTasks = (db: Database): Task[] =>
  db.prepare("SELECT * FROM tasks WHERE status = 'review' ORDER BY rowid").all().map(rowToTask);

// Saved when the server starts, for work in review that has not passed: its checks may have been cut
// off, and then nobody knows if something they started lives on in the task's folder.
export function markInterruptedChecks(db: Database): void {
  const rows = db.prepare("SELECT id FROM tasks WHERE status = 'review' ORDER BY rowid").all();
  for (const id of rows.map((row) => String(row.id))) {
    if (checksPassed(db, id) || wasInterrupted(db, id) || closedCleanly(db, id)) continue;
    saveEvent(db, { type: "error", taskId: id, payload: { kind: INTERRUPTED } });
  }
}
const INTERRUPTED = "checks_interrupted";

export function wasInterrupted(db: Database, id: string): boolean {
  const started = latestTaskEvent(db, id, "task_started");
  const row = db
    .prepare(
      `SELECT 1 FROM events WHERE task_id = ? AND id > ? AND type = 'error'
       AND json_extract(payload, '$.kind') = ? LIMIT 1`,
    )
    .get(id, started?.id ?? 0, INTERRUPTED);
  return row !== undefined;
}

// Tasks whose agent may go on in its folder although the app was restarted. The log proves that all
// that ever ran for this try has ended: a run that is going on would have ended the pass (endPass). Only
// the Lead may still have been looking, and it reads a copy of its own.
export function listQuietTasks(db: Database): string[] {
  const rows = db.prepare("SELECT id FROM tasks WHERE status = 'review' ORDER BY rowid").all();
  return rows
    .map((row) => String(row.id))
    .filter((id) => checksPassed(db, id) && !wasInterrupted(db, id))
    .filter((id) => latestSubmission(db, id)?.mayStillRun === false);
}

const MAX_NOTES = 5;

// What the user asked for when sending this task's work back, in any try: the newest few, oldest first.
export function userNotes(db: Database, id: string): string[] {
  return db
    .prepare(
      `SELECT json_extract(payload, '$.note') AS note FROM events
       WHERE task_id = ? AND type = 'rejected' ORDER BY id DESC LIMIT ?`,
    )
    .all(id, MAX_NOTES)
    .map((row) => row.note)
    .filter((note) => typeof note === "string")
    .reverse();
}

// What the user wants the next try of a blocked task to do. `note` must be cleaned already.
export function saveUserNote(db: Database, id: string, note: string): void {
  if (note !== "") saveEvent(db, { type: "rejected", taskId: id, payload: { note } });
}

// The user sends finished work back: review -> working, in one step with the event. It is a choice
// and not a failed round, so all automatic fix rounds are free again.
// `note` must be cleaned already.
export function sendTaskBack(
  db: Database,
  id: string,
  { commit, note }: { commit: string; note: string },
): Task {
  return inTransaction(db, () => {
    const task = getTaskOrThrow(db, id);
    // From 'review' only: a blocked task may return to 'working' too, but that is a new try.
    if (task.status !== "review") throw new Error(`task ${id}: only work in review can be sent back`);
    // Kept in the log, as the column is overwritten.
    const reset = task.failedReviews > 0 ? { failedReviewsReset: task.failedReviews } : {};
    db.prepare("UPDATE tasks SET status = 'working', failed_reviews = 0, updated_at = ? WHERE id = ?").run(
      new Date().toISOString(),
      id,
    );
    const payload = { commit, note, ...reset, from: "review", to: "working" };
    saveEvent(db, { type: "rejected", taskId: id, payload });
    return getTaskOrThrow(db, id);
  });
}

function getTaskOrThrow(db: Database, id: string): Task {
  const task = getTask(db, id);
  if (!task) throw new Error(`no task with id ${id}`);
  return task;
}

// Which event records a move from one state to another.
function eventFor(from: TaskStatus, to: TaskStatus): EventType {
  if (to === "blocked") return "task_blocked";
  if (to === "cancelled") return "task_cancelled";
  if (from === "blocked") return "task_unblocked";
  if (to === "claimed") return "task_claimed";
  if (to === "working") return from === "review" ? "review_result" : "task_started";
  if (to === "review") return "task_submitted";
  return "merged"; // review -> done: merged into the integration branch
}

export type StatusChange = {
  agentId?: string | null;
  reason?: string; // shown in the log, e.g. review findings or why it was blocked
  details?: Record<string, unknown>; // extra facts for the event, e.g. the commit a task started from
  continued?: boolean; // a paused task goes on with the same try, which keeps its count of failed rounds
};

// Moves a task to a new state, enforcing the rules in task-states.ts.
//
// Going from 'blocked' back to work (not to 'review' or 'cancelled') begins a new try, which gets all
// its fix rounds again. Not so for a paused task that goes on (`continued`).
//
// review -> working means the review failed: the task goes back to the same agent. (Work the user
// sends back takes the same step, but through sendTaskBack.)
// After MAX_FIX_ROUNDS failed reviews, the next failure moves it to blocked instead.
export function changeTaskStatus(db: Database, id: string, to: TaskStatus, change: StatusChange = {}): Task {
  if (!(TASK_STATUSES as readonly string[]).includes(to))
    throw new Error(`unknown task status: ${String(to)}`);

  return inTransaction(db, () => {
    const task = getTaskOrThrow(db, id);
    const check = checkTransition(task.status, to, task.statusBeforeBlock);
    if (!check.ok) throw new Error(`task ${id}: ${check.reason}`);

    const agentId = change.agentId ?? task.assignedAgent;
    const reason = change.reason ?? null;
    let target = to;
    let failedReviews = task.failedReviews;
    const details = { ...change.details };
    if (change.continued) details.continued = true;
    const newTry =
      task.status === "blocked" && to !== "review" && to !== "cancelled" && change.continued !== true;
    if (newTry && failedReviews > 0) {
      details.failedReviewsReset = failedReviews; // kept in the log, as the column is overwritten
      failedReviews = 0;
    }

    if (task.status === "review" && to === "working") {
      failedReviews += 1;
      saveEvent(db, {
        type: "review_result",
        agentId,
        taskId: id,
        payload: { passed: false, round: failedReviews, reason },
      });
      if (failedReviews > MAX_FIX_ROUNDS) target = "blocked";
    }

    const statusBeforeBlock = target === "blocked" ? task.status : null;
    db.prepare(
      `UPDATE tasks SET status = ?, status_before_block = ?, failed_reviews = ?, updated_at = ? WHERE id = ?`,
    ).run(target, statusBeforeBlock, failedReviews, new Date().toISOString(), id);

    // The failed review was already logged above; log the move only if it is something more.
    const alreadyLogged = task.status === "review" && target === "working";
    if (!alreadyLogged) {
      saveEvent(db, {
        type: eventFor(task.status, target),
        agentId,
        taskId: id,
        payload: { ...details, from: task.status, to: target, reason },
      });
    }
    return getTaskOrThrow(db, id);
  });
}

function parseStringArray(json: unknown): string[] {
  const value: unknown = JSON.parse(String(json));
  return Array.isArray(value) ? value.map(String) : [];
}

function rowToTask(row: Record<string, unknown>): Task {
  const text = (value: unknown) => (value === null || value === undefined ? null : String(value));
  return {
    id: String(row.id),
    parentId: text(row.parent_id),
    goal: String(row.goal),
    allowedFiles: parseStringArray(row.allowed_files),
    acceptanceTest: String(row.acceptance_test),
    dependencies: parseStringArray(row.dependencies),
    role: text(row.role),
    assignedAgent: text(row.assigned_agent),
    assignmentReason: text(row.assignment_reason),
    status: String(row.status) as TaskStatus,
    statusBeforeBlock: text(row.status_before_block) as TaskStatus | null,
    failedReviews: Number(row.failed_reviews),
    branch: text(row.branch),
    worktreePath: text(row.worktree_path),
    planId: text(row.plan_id),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}
