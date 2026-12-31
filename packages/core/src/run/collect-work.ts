// Collects approved work on the plan's own branch (SPEC section 8, mode B): what was approved is
// merged there at once and the task is 'done'. Bringing a whole plan to main is a later step.
//
// The log says where the branch must be: at the merge commit of the plan's last `merged` event.
// Anything else was not done by this app, and nothing is built on it. One exception: the app can die
// after the branch moved and before the event was saved. Then only the event is made up for.
import type { Database } from "../storage/db.ts";
import {
  approvedCommit,
  type Approver,
  planCollected,
  recordApproval,
  recordMerged,
  type SubmittedWork,
  type Task,
} from "../storage/tasks.ts";
import { addedCheck } from "./basic-check.ts";
import { shortReason } from "./findings.ts";
import {
  gitVersionProblem,
  isMergeOf,
  makeMerge,
  moveBranch,
  nameIsTaken,
  planBranch,
  readBranch,
  readGitVersion,
  type BranchState,
  type PlanRepo,
} from "./plan-branch.ts";
import { projectHead, type ProjectHead } from "./project.ts";

type PlanPlace = PlanRepo & { planId: string };

export function movedReason(branch: string, now: BranchState | null, expected: string | null): string | null {
  if (now?.isLink) return `the branch ${branch} was replaced by a link to another branch`;
  if ((now?.commit ?? null) === expected) return null;
  if (expected === null) return `there is a branch ${branch} that this app did not make; rename or remove it`;
  const what = now === null ? "removed" : "changed";
  return `the plan's branch ${branch} was ${what} by something else; put it back at commit ${expected} to go on`;
}

// Where a task of this plan starts: at the work collected so far, so it sees what it depends on, or
// at the project's current commit while there is none.
export function startPoint(db: Database, planId: string | null, repo: PlanRepo): ProjectHead {
  const project = projectHead(repo.projectDir, repo.emptyHooksDir);
  if (!project.ok || planId === null) return project;
  try {
    const branch = planBranch(planId);
    const expected = planCollected(db, planId)?.commit ?? null;
    const moved = movedReason(branch, readBranch(repo, branch), expected);
    if (moved !== null) return { ok: false, reason: moved };
    // With nothing collected yet: on top of the app's own check, if the project needed one (basic-check.ts).
    return { ok: true, commit: expected ?? addedCheck(db, planId)?.commit ?? project.commit };
  } catch (err) {
    return { ok: false, reason: `the plan's branch could not be read: ${shortReason(err)}` };
  }
}

export type CollectResult =
  | { ok: true; branch: string; mergeCommit: string }
  // conflict: the work itself does not fit, so only a new try helps.
  | { ok: false; conflict: boolean; reason: string };

const refuse = (reason: string): CollectResult => ({ ok: false, conflict: false, reason });

// What an earlier press or an earlier run of the app already merged, without its event.
function unrecordedMerge(db: Database, place: PlanPlace, work: SubmittedWork): string | null {
  const now = readBranch(place, planBranch(place.planId));
  const expected = planCollected(db, place.planId)?.commit ?? null;
  if (now === null || now.isLink || now.commit === expected) return null;
  const sides = { tip: expected ?? work.baseCommit, commit: work.commit, baseCommit: work.baseCommit };
  return isMergeOf(place, now.commit, sides) ? now.commit : null;
}

// The caller must have checked that the user or the Lead approves exactly this work, that it passed and that the
// task's branch still points to it. No waits in here: nothing can come between that and the event.
function collect(
  db: Database,
  place: PlanPlace,
  task: Task,
  work: SubmittedWork,
  by: Approver,
): CollectResult {
  const { commit, baseCommit } = work;
  const branch = planBranch(place.planId);
  const saveMerge = (mergeCommit: string): CollectResult => {
    recordMerged(db, task.id, { commit, mergeCommit, into: branch, baseCommit });
    return { ok: true, branch, mergeCommit };
  };
  const approveOnce = () => {
    if (approvedCommit(db, task.id) !== commit) recordApproval(db, task.id, work, by);
  };

  const earlier = unrecordedMerge(db, place, work);
  if (earlier !== null) {
    approveOnce();
    return saveMerge(earlier);
  }

  const tooOld = gitVersionProblem(readGitVersion(place));
  if (tooOld !== null) return refuse(tooOld);
  const expected = planCollected(db, place.planId)?.commit ?? null;
  const now = readBranch(place, branch);
  const moved = movedReason(branch, now, expected);
  if (moved !== null) return refuse(moved);
  // Moving it would make the files there look changed.
  if (now?.checkedOut)
    return refuse(`the branch ${branch} is checked out somewhere; switch away from it first`);
  if (now === null && nameIsTaken(place)) {
    return refuse(
      `the project has a branch called "plan", so ${branch} cannot be made; rename that one first`,
    );
  }

  const message = `Collect task ${task.id}\n\nMerged into ${branch} after the ${by === "lead" ? "Lead" : "user"}'s approval.`;
  const merge = makeMerge(place, { tip: expected ?? baseCommit, commit, baseCommit }, message);
  approveOnce(); // also before a conflict: the log then shows what was decided
  if (!merge.ok) return { ok: false, conflict: true, reason: merge.reason };

  moveBranch(place, branch, merge.mergeCommit, expected);
  try {
    return saveMerge(merge.mergeCommit);
  } catch (err) {
    // The task could now be checked, sent back or cancelled with its work already merged. If this
    // fails too, approving again makes up for the event.
    moveBranch(place, branch, expected, merge.mergeCommit);
    throw err;
  }
}

export function collectWork(
  db: Database,
  place: PlanPlace,
  task: Task,
  work: SubmittedWork,
  by: Approver = "user",
): CollectResult {
  try {
    return collect(db, place, task, work, by);
  } catch (err) {
    return refuse(`the work could not be collected: ${shortReason(err)}`);
  }
}

// For the start of the server: saves the event of a merge the last run made but could not record.
// Merges nothing. True if the task is done now.
export function recordMissedMerge(db: Database, place: PlanPlace, task: Task, work: SubmittedWork): boolean {
  const merged = unrecordedMerge(db, place, work);
  if (merged === null) return false;
  const { commit, baseCommit } = work;
  recordMerged(db, task.id, { commit, mergeCommit: merged, into: planBranch(place.planId), baseCommit });
  return true;
}
