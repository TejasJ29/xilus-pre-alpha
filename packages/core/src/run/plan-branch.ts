// The git side of collecting: one branch per plan, and merging a task's commit into it. Nothing is
// ever checked out, so main, the project's files, its index and its config stay as they are: git only
// makes new objects, and at the end one branch name moves.
//
// These commands must not start a program named by the repository. Hooks, filters and the file-system
// monitor are off (gate/git.ts). What is left are merge drivers: git only runs those when a file was
// changed on both sides. makeMerge refuses that before it merges, so no driver is ever reached, whatever
// the attributes say. Signing: see COMMIT_CONFIG.
import { parseRawDiff } from "../gate/changed-files.ts";
import { git as gitWithUserFilters } from "../gate/git.ts";
import { gitAnswer, gitIn } from "../worktree.ts";
import { COMMIT_CONFIG, shortList } from "./commit-work.ts";
import { plainText } from "./findings.ts";

// The first version with `git merge-tree --write-tree`.
const MIN_GIT = [2, 38] as const;

const FULL_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
// Plan ids are UUIDs, so a branch name can never be read as an option or lead anywhere else.
const PLAN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// No guessing: renames are not followed and nothing is converted.
const MERGE_CONFIG = [
  "merge.renames=false",
  "merge.directoryRenames=false",
  "merge.renormalize=false",
  "merge.default=text",
].flatMap((setting) => ["-c", setting]);

export type PlanRepo = { projectDir: string; emptyHooksDir?: string };

export function planBranch(planId: string): string {
  if (!PLAN_ID.test(planId)) throw new Error("the plan id is not valid, so it cannot have a branch");
  return `plan/${planId}`;
}

// Every git command about a plan goes through here or planAnswer.
export const planGit = ({ projectDir, emptyHooksDir }: PlanRepo, args: string[]) =>
  gitIn(projectDir, [...MERGE_CONFIG, ...args], emptyHooksDir);
const git = planGit;
// For commands that read or write files in the user's own project folder. Only there the filters the
// user set up (such as Git LFS) stay on, because the files would come out wrong without them.
export const projectGit = ({ projectDir, emptyHooksDir }: PlanRepo, args: string[]) =>
  gitWithUserFilters(projectDir, [...MERGE_CONFIG, ...args], { hooksDir: emptyHooksDir, userFilters: true });
export const planAnswer = ({ projectDir, emptyHooksDir }: PlanRepo, args: string[]) =>
  gitAnswer(projectDir, [...MERGE_CONFIG, ...args], emptyHooksDir);

export function fullId(text: string): string {
  const id = text.trim();
  if (!FULL_ID.test(id)) throw new Error("git gave no full commit id");
  return id;
}

export type BranchState = {
  commit: string;
  isLink: boolean; // a name that only points to another branch: moving it could move that one
  checkedOut: boolean; // in the project or any worktree of it
};

export function readRef(repo: PlanRepo, ref: string): BranchState | null {
  const format = "--format=%(refname)%00%(objectname)%00%(symref)%00%(worktreepath)";
  // The pattern also matches refs below this name, so the full name is compared.
  for (const line of git(repo, ["for-each-ref", format, ref]).split("\n")) {
    const [name, commit = "", symref, worktree] = line.split("\0");
    if (name === ref) return { commit: fullId(commit), isLink: symref !== "", checkedOut: worktree !== "" };
  }
  return null;
}

export const refOf = (branch: string) => `refs/heads/${branch}`;
export const readBranch = (repo: PlanRepo, branch: string) => readRef(repo, refOf(branch));

// Why this git cannot collect work, or null if it can. `text` is what `git version` prints.
export function gitVersionProblem(text: string): string | null {
  const [major, minor] = MIN_GIT;
  const found = /^git version (\d+)\.(\d+)/.exec(text);
  const [have, haveMinor] = [Number(found?.[1]), Number(found?.[2])];
  if (found && (have > major || (have === major && haveMinor >= minor))) return null;
  const now = found ? `; this is ${have}.${haveMinor}` : "";
  return `collecting finished work needs git ${major}.${minor} or newer${now}`;
}

export const readGitVersion = (repo: PlanRepo) => git(repo, ["version"]);

// A name nothing can be created under: git keeps "plan" and "plan/x" in the same place.
export const nameIsTaken = (repo: PlanRepo) => readRef(repo, refOf("plan")) !== null;

// The parents of a commit, first one first.
export function parentsOf(repo: PlanRepo, commit: string): string[] {
  const [, ...parents] = git(repo, ["rev-list", "--parents", "-n", "1", commit, "--"]).trim().split(" ");
  return parents;
}

// All changes between two commits, as `git diff-tree --raw -z` prints them.
export function rawDiff(repo: PlanRepo, from: string, to: string): string {
  const options = ["-r", "--raw", "--no-abbrev", "--no-renames", "--ignore-submodules=none", "-z"];
  return git(repo, ["diff-tree", ...options, fullId(from), fullId(to), "--"]);
}
export const filesBetween = (repo: PlanRepo, from: string, to: string) =>
  parseRawDiff(rawDiff(repo, from, to)).files;

// False if the project does not have the commit (any more), for example after it was cloned anew.
export const hasCommit = (repo: PlanRepo, commit: string) =>
  planAnswer(repo, ["rev-parse", "--verify", "--quiet", `${fullId(commit)}^{commit}`]).yes;

export const isAncestor = (repo: PlanRepo, commit: string, of: string) =>
  planAnswer(repo, ["merge-base", "--is-ancestor", fullId(commit), fullId(of)]).yes;

export const mergeBases = (repo: PlanRepo, a: string, b: string) =>
  planAnswer(repo, ["merge-base", "--all", fullId(a), fullId(b)])
    .output.split("\n")
    .filter(Boolean);

// Both lists are sorted. A file name cannot hold a zero byte.
const sameFiles = (a: string[], b: string[]) => a.join("\0") === b.join("\0");

// Used for a task that goes into its plan, and for a whole plan that goes into main.
export type Sides = {
  tip: string; // where the plan's branch is, or starts; for a whole plan: main
  commit: string; // the task's work; for a whole plan: its branch
} & (
  | { baseCommit: string } // where the task started
  | { ownFiles: string[] } // every file a task of the plan changed
);
type Changes = { fromTask: string[]; fromPlan: string[] };
// `what`: the bare cause, for a caller with other advice than `reason` gives.
type Conflict = { ok: false; reason: string; what: string };

const conflict = (what: string): Conflict => ({
  ok: false,
  what,
  reason: `the work cannot be added to what the plan collected so far: ${what}; press Try again to build it on top of that`,
});
// File names come from an agent.
const inWords = (files: string[]) => shortList(files.map((f) => plainText(f, 80).replace(/[\n\t]/g, "?")));

// Two names that cannot both exist on Windows and macOS, where "A.txt" and "a.txt" are one file and
// "Docs/x" and "docs" are a folder and a file of one name. Also true for one name on both sides.
function clashing(files: string[], others: string[]): string[] {
  const names = new Set(others.map((file) => file.toLowerCase()));
  const spelled = new Map<string, string>(); // every file and folder on the other side
  const paths = (file: string) => {
    const parts = file.split("/");
    return parts.map((_, i) => parts.slice(0, i + 1).join("/"));
  };
  for (const path of others.flatMap(paths)) spelled.set(path.toLowerCase(), path);
  return files.filter(
    (file) =>
      names.has(file.toLowerCase()) ||
      paths(file).some((path) => (spelled.get(path.toLowerCase()) ?? path) !== path),
  );
}

// The files each side changed since they split. A file changed on both sides is a conflict, also when
// git could combine the two: nobody has ever seen or checked the combined file.
function changesSinceSplit(repo: PlanRepo, sides: Sides): ({ ok: true } & Changes) | Conflict {
  const { tip, commit } = sides;
  const bases = mergeBases(repo, tip, commit);
  if (bases.length !== 1) return conflict("the two have no single commit where they split");
  const base = fullId(bases[0]!);
  const fromTask = filesBetween(repo, base, commit);
  const fromPlan = filesBetween(repo, base, tip);
  // The task can have started later than the split. A change that brings a file back to what it was
  // at the split is not in fromTask, but the user approved it, so it must not get lost.
  const own = "ownFiles" in sides ? sides.ownFiles : filesBetween(repo, sides.baseCommit, commit);
  if (own.length === 0) throw new Error("the work holds no changes");
  const both = clashing([...new Set([...fromTask, ...own])], fromPlan);
  if (both.length > 0) return conflict(`both changed ${inWords(both)}`);
  return { ok: true, fromTask, fromPlan };
}

// True if `result` is the plan's branch plus the task's changes and nothing else. Compared with both
// sides, so the content is proven too, not only the names. Changes the task did not make itself can
// only be those of the project commit it started from, when that is newer than the plan's.
function isExact(repo: PlanRepo, { tip, commit }: Sides, changes: Changes, result: string): boolean {
  return (
    sameFiles(filesBetween(repo, tip, result), changes.fromTask) &&
    sameFiles(filesBetween(repo, commit, result), changes.fromPlan)
  );
}

// True if `merge` is the merge commit this app would make of these two.
export function isMergeOf(repo: PlanRepo, merge: string, sides: Sides): boolean {
  const parents = parentsOf(repo, merge);
  if (parents.length !== 2 || parents[0] !== sides.tip || parents[1] !== sides.commit) return false;
  const changes = changesSinceSplit(repo, sides);
  return changes.ok && isExact(repo, sides, changes, merge);
}

// Makes the merge commit. No branch points to it yet, so nothing has changed for anybody.
export function makeMerge(
  repo: PlanRepo,
  sides: Sides,
  message: string,
): { ok: true; mergeCommit: string } | Conflict {
  const { tip, commit } = sides;
  const changes = changesSinceSplit(repo, sides);
  if (!changes.ok) return changes;
  const options = ["--write-tree", "--no-messages", "--name-only", "-z"];
  const merged = planAnswer(repo, ["merge-tree", ...options, tip, commit]);
  const [tree = "", ...files] = merged.output.split("\0").filter(Boolean);
  // Still possible: a file on one side where the other has a folder.
  if (!merged.yes) return conflict(`both changed ${inWords(files)}`);
  if (!isExact(repo, sides, changes, fullId(tree))) {
    throw new Error("the merged result is not exactly the plan's work plus the task's, so it was not used");
  }
  const parents = ["-p", tip, "-p", commit];
  const command = [...COMMIT_CONFIG, "-c", "i18n.commitEncoding=utf-8", "commit-tree", "--no-gpg-sign"];
  const mergeCommit = fullId(git(repo, [...command, ...parents, "-m", message, fullId(tree)]));
  return { ok: true, mergeCommit };
}

// Moves the branch only if it still is where we saw it (null: it must not exist). --no-deref: if the
// name was turned into a link to another branch meanwhile, that other branch is not touched.
export function moveBranch(
  repo: PlanRepo,
  branch: string,
  to: string | null,
  from: string | null,
  why = "collect a task", // for git's own history of the branch
): void {
  const nothing = "0".repeat((to ?? from)!.length);
  const change = to === null ? ["-d", refOf(branch)] : [refOf(branch), to];
  git(repo, ["update-ref", "--no-deref", "-m", why, ...change, from ?? nothing]);
}
