// The last step of bringing a plan into the project's main branch, and of undoing one: main moves from
// one commit to a newer one, and what a move that was cut off left behind is settled.
import { shortReason } from "./findings.ts";
import { isAncestor, moveBranch, readBranch, type PlanRepo } from "./plan-branch.ts";
import { leftOf, putBack, updateProject, type UpdateResult } from "./update-project.ts";
import { busyReason, fileChanges, inWords, type FileChange } from "./way-clear.ts";

// `inProject`: main is checked out in the project folder, so the user's files change too.
export type Move = { branch: string; from: string; to: string; inProject: boolean };

export function moveMain(
  repo: PlanRepo,
  { branch, from, to, inProject }: Move,
  changes: FileChange[],
  why: string, // for git's own history of the branch
): UpdateResult {
  if (inProject) return updateProject(repo, { branch, from, to, changes });
  // The branch is checked out nowhere: only its name moves.
  let trouble = "git did not move it";
  try {
    moveBranch(repo, branch, to, from, why);
  } catch (err) {
    trouble = shortReason(err);
  }
  if (readBranch(repo, branch)?.commit === to) return { moved: true, leftover: [] };
  return { moved: false, reason: `${trouble}; nothing was changed` };
}

export const isInMain = (repo: PlanRepo, { branch, to }: Move): boolean => {
  const main = readBranch(repo, branch);
  return main !== null && isAncestor(repo, to, main.commit);
};

// For a move that was begun and never recorded, and that main does not hold (isInMain): the app died.
// Puts the files back. `left`: what the user should look at first, or null. `what` names what is not in
// main. Throws if it cannot be settled yet.
export function settleMove(
  repo: PlanRepo,
  { branch, from, to, inProject }: Move,
  what: string,
): { left: string | null; ending: string } {
  let ending = `${branch} was not changed`;
  if (!inProject) return { left: null, ending };
  // The git of the last run may still be busy with the files, or the user is.
  const busy = busyReason(repo);
  if (busy !== null) throw new Error(busy);
  const changes = fileChanges(repo, from, to);
  if (readBranch(repo, branch)?.commit === from) {
    return { left: putBack(repo, { branch, from, to, changes }, "later"), ending };
  }
  // The user went on working, so nothing is touched. But half of it must not slip into a commit.
  const files = leftOf(repo, changes);
  ending = `${branch} was changed by something else since, and ${what} is not in it`;
  if (files.length === 0) return { left: null, ending };
  return { left: `${ending}; look at these files, they may be left from it: ${inWords(files)}`, ending };
}
