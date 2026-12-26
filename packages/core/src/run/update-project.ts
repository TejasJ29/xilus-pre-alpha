/* eslint-disable security/detect-non-literal-fs-filename -- files of the project that the update itself changed */
// Moves the project's main branch while it is checked out in the project folder, so the user's files
// become the new version too. Afterwards everything is new, or everything is old again; if that did
// not work either, the reason names the files. Call it only when projectProblem found nothing.
//
// What can run a program here:
// - Hooks (also those named in the settings), the file-system monitor, commit signing, automatic stashing and git's own clean-up: off.
// - No merge driver and no diff program: a fast-forward combines nothing.
// - Filters (such as Git LFS): on, here only (projectGit). They are programs the user set up, and they run on every checkout;
//   without them the files would come out wrong. Filters set up or changed since the checks began stop
//   the merge before this (settingsMark in plan-target.ts).
import { readFileSync, rmdirSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { GitTimeout } from "../gate/git.ts";
import { COMMIT_CONFIG } from "./commit-work.ts";
import { shortReason } from "./findings.ts";
import { planAnswer, planGit, projectGit, readBranch, refOf, type PlanRepo } from "./plan-branch.ts";
import {
  blockedBy,
  changedInProject,
  hasIndexLock,
  INDEX_LOCK,
  inWords,
  isFileThere,
  look,
  type FileChange,
} from "./way-clear.ts";

export type ProjectUpdate = { branch: string; from: string; to: string; changes: FileChange[] };

const isOnBranch = (repo: PlanRepo, branch: string) =>
  planAnswer(repo, ["symbolic-ref", "--quiet", "HEAD"]).output.trim() === refOf(branch);

// `leftover`: files the new version does not have, that git could not delete (on Windows a program can
// hold them open). Git moves main all the same.
// `unsettled`: git was stopped but may still hold the project, so nothing was put back. The merge must
// stay open in the log; it is settled later, from where main really is.
export type UpdateResult =
  { moved: true; leftover: string[] } | { moved: false; reason: string; unsettled?: boolean };

export function updateProject(repo: PlanRepo, update: ProjectUpdate): UpdateResult {
  const { branch, from, to, changes } = update;
  const failed = (reason: string): UpdateResult => ({ moved: false, reason });
  if (!isOnBranch(repo, branch)) return failed(`${branch} is not checked out in the project any more`);
  const off = [`branch.${branch}.mergeOptions=`, "submodule.recurse=false", "merge.verifySignatures=false"];
  const config = [...COMMIT_CONFIG, ...off.flatMap((setting) => ["-c", setting])];
  // --no-overwrite-ignore: git's own refusal, should an ignored file appear after we looked.
  const options = ["--ff-only", "--no-autostash", "--no-overwrite-ignore", "--no-stat", "--quiet"];
  let trouble = "git stopped without a reason";
  let mayStillRun = false;
  try {
    projectGit(repo, [...config, "merge", ...options, to]);
  } catch (err) {
    trouble = shortReason(err);
    mayStillRun = err instanceof GitTimeout && (err.mayStillRun || hasIndexLock(repo));
  }
  // What counts is where main is, not what git's exit code says.
  const now = readBranch(repo, branch)?.commit;
  if (now === to) {
    const gone = changes.filter((change) => change.newId === null).map((change) => change.path);
    return { moved: true, leftover: gone.filter((file) => isFileThere(repo, file)) };
  }
  if (now !== from) return failed(`${trouble}; ${branch} was moved by something else at the same time`);
  if (mayStillRun) {
    const next = `${INDEX_LOCK}; then press OK again`;
    return { moved: false, unsettled: true, reason: `${trouble}; ${next}` };
  }
  const left = putBack(repo, update, "now");
  return failed(left === null ? `${trouble}; nothing was changed` : `${trouble}; ${left}`);
}

const holds = (repo: PlanRepo, commit: string) =>
  planAnswer(repo, ["diff-index", "--cached", "--quiet", "--ignore-submodules=none", commit, "--"]).yes;

// Undoes an update that ended halfway: files were changed, but main was not moved. Only touches files
// of the update, and only if they hold nothing but a version git has. Returns null if the project is
// as it was, or what is left to do.
//
// "now": right after the update, so what git's index says is our own doing. "later": after a restart
// the user can have worked in the project. Git writes its index only after the last file, so an index
// that is not the old version any more may be the user's own work, and then nothing is touched.
export function putBack(repo: PlanRepo, update: ProjectUpdate, when: "now" | "later"): string | null {
  const { branch, from, to, changes } = update;
  try {
    if (!isOnBranch(repo, branch))
      return `the project is not on ${branch} any more; look at git status there`;
    if (holds(repo, from)) restoreFiles(repo, changes);
    // The index is ours and complete, so git can go back by its own rules.
    else if (when === "now" && holds(repo, to)) {
      projectGit(repo, ["-c", "submodule.recurse=false", "read-tree", "-m", "-u", to, from]);
    }
  } catch (err) {
    console.error(`could not put the project back: ${shortReason(err)}`);
  }
  const stuck = leftOf(repo, changes);
  const lock = hasIndexLock(repo) ? INDEX_LOCK : null;
  if (stuck.length === 0) return lock;
  const what = `${branch} is still the old version, but these files could not be put back: ${inWords(stuck)}; close programs that use them and look at them with git status. If the changes are not yours, get the old version with git restore --source=HEAD --staged --worktree and the file names, and delete those that are new`;
  return lock === null ? what : `${what}; also, ${lock}`;
}

// The files of the update that are not as in the version main is at.
export function leftOf(repo: PlanRepo, changes: FileChange[]): string[] {
  const mine = new Set(changes.map((change) => change.path));
  return [
    ...new Set([
      ...changedInProject(repo).filter((file) => mine.has(file)),
      // New files are often not tracked, and then git does not list them.
      ...changes.filter((c) => c.oldId === null && isFileThere(repo, c.path)).map((c) => c.path),
    ]),
  ];
}

// One file that cannot be written or removed, for example because a program holds it open, must not
// keep the others from going back. What is left is found afterwards.
function attempt(work: () => void): boolean {
  try {
    work();
    return true;
  } catch (err) {
    // The same filter would hold up every other file as long again, and the whole app with it.
    if (err instanceof GitTimeout) throw err;
    console.error(`could not put a file back: ${shortReason(err)}`);
    return false;
  }
}

function restoreFiles(repo: PlanRepo, changes: FileChange[]): void {
  const restore: string[] = [];
  // New files first: one can lie in a folder where the old version has a file, or the other way round.
  const isNew = (change: FileChange) => change.oldId === null;
  for (const change of [...changes.filter(isNew), ...changes.filter((c) => !isNew(c))]) {
    attempt(() => {
      if (!holdsOnlyTheUpdate(repo, change)) return;
      if (change.oldId !== null) restore.push(change.path);
      else removeFile(repo.projectDir, change.path);
    });
  }
  // The index is still the old version. This does not change it.
  const checkOut = (files: string[]) =>
    attempt(() => void projectGit(repo, ["checkout-index", "--force", "--", ...files]));
  // In groups, because Windows limits how long a command may be.
  for (let i = 0; i < restore.length; i += 50) {
    const group = restore.slice(i, i + 50);
    if (!checkOut(group)) group.forEach((file) => checkOut([file]));
  }
}

// True if nothing would be lost by replacing the file: it is missing, it is the new version, or it is
// the beginning of that (git was cut off while writing it).
function holdsOnlyTheUpdate(repo: PlanRepo, { path, oldId, newId, modeChanged }: FileChange): boolean {
  // Git would remove what is in the way to make the folder.
  if (blockedBy(repo, path) !== null) return false;
  const found = look(repo, path);
  if (found === undefined) return oldId !== null;
  if (!found.isFile()) return false;
  const id = projectGit(repo, ["hash-object", "--", path]).trim();
  if (id === oldId) return modeChanged;
  if (newId === null) return false;
  if (id === newId) return true;
  const text = readFileSync(join(repo.projectDir, path), "utf8");
  if (text.includes("\ufffd")) return false;
  // Git for Windows writes \r\n where the stored version has \n, and can be cut off between the two.
  const written = planGit(repo, ["cat-file", "blob", newId]);
  return written.startsWith(text) || written.startsWith(text.replace(/\r(?=\n|$)/g, ""));
}

// Also removes the folders that are empty after it, as git does.
function removeFile(projectDir: string, path: string): void {
  unlinkSync(join(projectDir, path));
  for (let folder = dirname(path); folder !== "."; folder = dirname(folder)) {
    try {
      rmdirSync(join(projectDir, folder));
    } catch {
      return; // not empty
    }
  }
}
