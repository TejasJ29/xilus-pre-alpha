// What the project's checks and the reviewer said about the work the user would decide on, read from
// the event log, so that a screen can say "was it checked?". Only for showing: whether work may be
// approved or merged is decided by checksPassed (tasks.ts) and latestPlanCheck (plan-final.ts).
import { gateTrouble } from "../run/check-steps.ts";
import { plainText } from "../run/findings.ts";
import type { Database } from "./db.ts";
import { latestTaskEvent } from "./events.ts";
import { planLogId, type PlanCheck } from "./plan-final.ts";
import { submittedCommit, tryMayStillRun, type Task } from "./tasks.ts";

export type CheckResult = "passed" | "failed" | "unclear" | "stopped" | "not_run";

export type Checks = {
  project: CheckResult; // the project's own checks (the gate)
  reviewer: CheckResult;
  from: "checks" | "reviewer" | null; // which one failed
  findings: string | null; // what that one said. Untrusted text, cleaned.
};

export type CheckResults = { checks: Checks; mayStillRun: boolean };

export const NOT_CHECKED: Checks = { project: "not_run", reviewer: "not_run", from: null, findings: null };

const FINDINGS_CHARS = 3500;
// As task-runner.ts and finish-plan.ts write it. More may follow it in the same reason.
const USER_STOPPED_CHECKS = "the user stopped the checks";

type Payload = Record<string, unknown>;
type Found = {
  gate: Payload | null;
  review: Payload | null;
  compared: boolean; // a reviewer's PASS counts only then (recordReviewCompared)
  stopped: boolean; // the run was ended from outside
};
const nothing = (): Found => ({ gate: null, review: null, compared: false, stopped: false });

// Follows the events after `since` (the events_by_task index makes that a short read) and keeps what
// still says something about `commit`.
function readResults(db: Database, logId: string, since: number, commit: string): Found {
  const rows = db
    .prepare(
      `SELECT type, payload FROM events WHERE task_id = ? AND id > ?
       AND type IN ('gate_result', 'review_result', 'review_compared', 'task_unblocked', 'task_blocked', 'error')
       ORDER BY id`,
    )
    .all(logId, since);
  let found = nothing();
  for (const row of rows) {
    const payload = JSON.parse(String(row.payload)) as Payload;
    switch (row.type) {
      case "gate_result":
        // A result without a commit ended before the checks could start: it is about the newest work.
        // Undoing a plan writes to the same log, about something else.
        if (payload.undo === true || (payload.commit ?? commit) !== commit) break;
        found = { ...nothing(), gate: payload }; // a review from before this run no longer counts
        break;
      case "review_result":
        if (payload.verdict === undefined) {
          // Bookkeeping, not a review. Only the one that names a commit ends an earlier pass (endPass).
          if (payload.commit !== undefined) found = nothing();
        } else if (found.gate !== null && payload.commit === commit) {
          found.review = payload;
          found.compared = payload.toCompare !== true;
        }
        break;
      case "review_compared":
        found.compared ||= payload.commit === commit;
        break;
      case "task_unblocked":
        if (payload.to === "review") found = nothing(); // the checks are run again
        break;
      case "task_blocked":
        found.stopped ||= String(payload.reason).startsWith(USER_STOPPED_CHECKS);
        break;
      default:
        found.stopped ||= payload.kind === "checks_interrupted";
    }
  }
  return found;
}

function projectResult({ gate, stopped }: Found): CheckResult {
  if (gate === null) return "not_run";
  // Something left running could still have changed what was tested.
  if (gate.passed === true) return gate.mayStillRun === true ? "unclear" : "passed";
  if (gate.timedOut === true || stopped) return "stopped";
  const trouble = gateTrouble({
    ...(gate as Parameters<typeof gateTrouble>[0]),
    outputTail: String(gate.outputTail),
  });
  return trouble === null ? "failed" : "unclear";
}

function reviewerResult({ review, compared }: Found): CheckResult {
  if (review === null) return "not_run";
  if (review.verdict === "fail") return "failed";
  if (review.verdict === "pass" && review.mayStillRun !== true) return compared ? "passed" : "not_run";
  return review.stopped === true || review.timedOut === true ? "stopped" : "unclear";
}

function toChecks(found: Found): Checks {
  const project = projectResult(found);
  const reviewer = reviewerResult(found);
  const from = project === "failed" ? "checks" : reviewer === "failed" ? "reviewer" : null;
  const raw =
    from === "checks" ? found.gate?.outputTail : from === "reviewer" ? found.review?.findings : null;
  // The end of the checks' output says what went wrong; a reviewer says it first.
  const keep = from === "checks" ? "end" : "start";
  const findings = typeof raw === "string" ? plainText(raw, FINDINGS_CHARS, keep) || null : null;
  return { project, reviewer, from, findings };
}

// For the task's present submitted commit and last try only.
export function taskCheckResults(db: Database, { id, status }: Pick<Task, "id" | "status">): CheckResults {
  const mayStillRun = tryMayStillRun(db, id);
  const commit = submittedCommit(db, id);
  if (commit === null) return { checks: NOT_CHECKED, mayStillRun };
  const submitted = latestTaskEvent(db, id, "task_submitted")?.id ?? 0;
  const checks = toChecks(readResults(db, id, submitted, commit));
  // After a key or password was found, no output is passed on: it might quote it.
  const over = status === "blocked" || status === "cancelled";
  if (over && latestTaskEvent(db, id, "task_blocked")?.payload.secrets !== undefined) {
    return { checks: { ...checks, findings: null }, mayStillRun };
  }
  return { checks, mayStillRun };
}

// Since the newest check of the plan only. `isRunning`: that check is going on right now.
export function planCheckResults(
  db: Database,
  planId: string,
  check: PlanCheck | null,
  isRunning: boolean,
): CheckResults {
  if (check === null) return { checks: NOT_CHECKED, mayStillRun: false };
  const logId = planLogId(planId);
  const left = db
    .prepare(
      `SELECT 1 FROM events WHERE task_id = ? AND id > ? AND json_extract(payload, '$.mayStillRun') = 1
       AND json_extract(payload, '$.undo') IS NULL LIMIT 1`,
    )
    .get(logId, check.eventId);
  const mayStillRun = left !== undefined;
  if (check.candidate === null) return { checks: NOT_CHECKED, mayStillRun };
  const found = readResults(db, logId, check.eventId, check.candidate);
  // Stopped by the user, or cut off: the app closed before the end could be saved.
  found.stopped =
    check.failure?.reason.startsWith(USER_STOPPED_CHECKS) === true || (!isRunning && check.result === "open");
  return { checks: toChecks(found), mayStillRun };
}
