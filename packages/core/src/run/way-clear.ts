/* eslint-disable security/detect-non-literal-fs-filename -- files of the project, and fixed names in its git folder */
// Looks whether the project's main branch may be moved now, and whether the user's own files are out
// of the way. Only looks: nothing is changed, not even git's index.
import { existsSync, lstatSync, readdirSync, readFileSync, type Dirent, type Stats } from "node:fs";
import { join, relative } from "node:path";
import { shortList } from "./commit-work.ts";
import { plainText } from "./findings.ts";
import { planGit, projectGit, rawDiff, refOf, type PlanRepo } from "./plan-branch.ts";

export type FileChange = {
  path: string;
  oldId: string | null; // the content's id, null if the file is not there
  newId: string | null;
  modeChanged: boolean;
  isSubmodule: boolean; // before or after
};

export function fileChanges(repo: PlanRepo, from: string, to: string): FileChange[] {
  const parts = rawDiff(repo, from, to).split("\0");
  const changes: FileChange[] = [];
  const idOf = (mode: string, id: string) => (/^0+$/.test(mode) ? null : id);
  // Pairs: ":oldmode newmode oldid newid status", then the path.
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [oldMode = "", newMode = "", oldId = "", newId = ""] = parts.at(i)!.slice(1).split(" ");
    changes.push({
      path: parts.at(i + 1)!,
      oldId: idOf(oldMode, oldId),
      newId: idOf(newMode, newId),
      modeChanged: oldMode !== newMode,
      isSubmodule: oldMode === "160000" || newMode === "160000",
    });
  }
  return changes;
}

// What is at this path of the project, or undefined. Links are not followed.
export function look({ projectDir }: PlanRepo, path: string): Stats | undefined {
  try {
    return lstatSync(join(projectDir, path), { throwIfNoEntry: false });
  } catch (err) {
    // A file lies where the path has a folder, so there is nothing below it.
    if ((err as NodeJS.ErrnoException).code === "ENOTDIR") return undefined;
    throw err;
  }
}

// The first part of the path's folders that is no real folder: a file, or a link that could lead out of
// the project. Nothing below it is git's, so nothing there may be read, written or removed.
export function blockedBy({ projectDir }: PlanRepo, path: string): string | null {
  const names = path.split("/");
  for (let i = 1; i < names.length; i++) {
    const folder = names.slice(0, i).join("/");
    const found = lstatSync(join(projectDir, folder), { throwIfNoEntry: false });
    if (found === undefined) return null; // nothing there, so nothing below it either
    if (!found.isDirectory()) return folder;
  }
  return null;
}

// True if there is a file (or link) of exactly this name. Windows and macOS also find "Readme.txt"
// when asked for "readme.txt", so the folder's own list is read.
export function isFileThere(repo: PlanRepo, path: string): boolean {
  if (blockedBy(repo, path) !== null) return false;
  const at = path.lastIndexOf("/") + 1;
  return list(join(repo.projectDir, path.slice(0, at))).some(
    (entry) => entry.name === path.slice(at) && !entry.isDirectory(),
  );
}

// Names for a sentence. They come from an agent, or are the user's own.
export const inWords = (files: string[]) =>
  shortList(files.map((file) => plainText(file, 80).replace(/[\n\t]/g, "?")));

const folderOf = (repo: PlanRepo, what: string) =>
  planGit(repo, ["rev-parse", "--path-format=absolute", what]).trim();

export const hasIndexLock = (repo: PlanRepo) => existsSync(join(folderOf(repo, "--git-dir"), "index.lock"));
export const INDEX_LOCK =
  "another git program is working in the project, or was cut off there; if none is running, delete the file index.lock in the project's .git folder";

function readText(file: string): string {
  try {
    return readFileSync(file, "utf8").trim();
  } catch {
    return ""; // not there: nothing is going on
  }
}

const OPERATIONS = [
  ["MERGE_HEAD", "a merge"],
  ["rebase-merge", "a rebase"],
  ["rebase-apply", "a rebase"],
  ["CHERRY_PICK_HEAD", "a cherry-pick"],
  ["REVERT_HEAD", "a revert"],
  ["sequencer", "a cherry-pick or revert"],
  ["BISECT_LOG", "a bisect"],
] as const;

// During a rebase or bisect git shows no branch as checked out, but it goes back to it at the end.
function isBusyWith(gitDir: string, branch: string): boolean {
  const names = [
    readText(join(gitDir, "rebase-merge", "head-name")),
    readText(join(gitDir, "rebase-apply", "head-name")),
    readText(join(gitDir, "BISECT_START")),
  ];
  return names.some((name) => name === branch || name === refOf(branch));
}

function linkedGitDirs(commonDir: string): string[] {
  const folder = join(commonDir, "worktrees");
  return existsSync(folder) ? readdirSync(folder).map((name) => join(folder, name)) : [];
}

export type Whereabouts = { ok: true; inProject: boolean } | { ok: false; reason: string };

const samePath = (a: string, b: string) => relative(a, b) === ""; // ignores case on Windows

// Where the branch is checked out. Only "nowhere" and "in the project folder" are fine.
export function whereIs(repo: PlanRepo, branch: string): Whereabouts {
  const busy: Whereabouts = {
    ok: false,
    reason: `a rebase or bisect of ${branch} is in progress; finish it first`,
  };
  const common = folderOf(repo, "--git-common-dir");
  if ([common, ...linkedGitDirs(common)].some((gitDir) => isBusyWith(gitDir, branch))) return busy;
  const project = folderOf(repo, "--show-toplevel");
  let inProject = false;
  for (const entry of planGit(repo, ["worktree", "list", "--porcelain", "-z"]).split("\0\0")) {
    const lines = entry.split("\0");
    if (!lines.includes(`branch ${refOf(branch)}`)) continue;
    const folder = lines.find((line) => line.startsWith("worktree "))?.slice("worktree ".length) ?? "";
    if (!samePath(folder, project)) {
      return {
        ok: false,
        reason: `${branch} is checked out in another worktree (${plainText(folder, 200)}); switch to another branch there first`,
      };
    }
    inProject = true;
  }
  return { ok: true, inProject };
}

// Compared like Windows and macOS do, where names that differ only in case are one file.
const sameName = (name: string) => name.normalize("NFC").toLowerCase();

// What is on disk where the new version puts a file that the old one does not have. `leaving` are the
// files the update removes itself.
function inTheWay(projectDir: string, added: string[], leaving: Set<string>): string[] {
  const listings = new Map<string, Dirent[]>();
  const entries = (folder: string) => {
    let found = listings.get(folder);
    if (found === undefined) listings.set(folder, (found = list(join(projectDir, folder))));
    return found;
  };
  const staysIn = (folder: string): string[] =>
    entries(folder).flatMap((entry) => {
      const path = `${folder}/${entry.name}`;
      if (entry.isDirectory()) return staysIn(path);
      return leaving.has(path) ? [] : [path];
    });

  const found = new Set<string>();
  for (const file of added) {
    const names = file.split("/");
    let folders = [""];
    for (const [i, name] of names.entries()) {
      const isLast = i === names.length - 1;
      const next: string[] = [];
      for (const folder of folders) {
        for (const entry of entries(folder)) {
          if (sameName(entry.name) !== sameName(name)) continue;
          const path = folder === "" ? entry.name : `${folder}/${entry.name}`;
          if (!entry.isDirectory()) {
            // Also a link to a folder: git would have to replace it.
            if (!leaving.has(path)) found.add(path);
          } else if (isLast) staysIn(path).forEach((inside) => found.add(inside));
          else next.push(path);
        }
      }
      folders = next;
    }
  }
  return [...found].sort();
}

function list(folder: string): Dirent[] {
  return lstatSync(folder, { throwIfNoEntry: false })?.isDirectory()
    ? readdirSync(folder, { withFileTypes: true })
    : [];
}

// Tracked files with changes, staged or not. A submodule is not entered: git would run there.
export function changedInProject(repo: PlanRepo): string[] {
  const options = [
    "--porcelain=v1",
    "-z",
    "--untracked-files=no",
    "--no-renames",
    "--ignore-submodules=dirty",
  ];
  // Without optional locks: this must not write the index, not even to remember file times.
  return projectGit(repo, ["--no-optional-locks", "status", ...options])
    .split("\0")
    .filter(Boolean)
    .map((entry) => entry.slice(3));
}

// Files the user told git to look away from. Changes in them do not show as changes. Also the files a
// sparse checkout leaves out.
function flaggedFiles(repo: PlanRepo): string[] {
  const lines = planGit(repo, ["ls-files", "-v", "-z"]).split("\0");
  return lines.filter((line) => /^[a-zS] /.test(line)).map((line) => line.slice(2));
}

function ignoredChanges(repo: PlanRepo, changes: FileChange[]): string[] {
  const touched = new Set(changes.map((change) => change.path));
  // What a sparse checkout leaves out is not on disk, and git keeps it that way.
  return flaggedFiles(repo).filter((file) => touched.has(file) && look(repo, file) !== undefined);
}

// Why the project's files must not be touched because the user, or another git, is busy there, or null.
export function busyReason(repo: PlanRepo): string | null {
  const gitDir = folderOf(repo, "--git-dir");
  const operation = OPERATIONS.find(([name]) => existsSync(join(gitDir, name)));
  if (operation) return `${operation[1]} is in progress in the project; finish it first`;
  return hasIndexLock(repo) ? INDEX_LOCK : null;
}

// Why the project folder cannot be brought from one version to the other now without touching something
// of the user's, or null if it can.
export function projectProblem(repo: PlanRepo, changes: FileChange[]): string | null {
  const busy = busyReason(repo);
  if (busy !== null) return busy;
  const dirty = changedInProject(repo);
  if (dirty.length > 0) {
    return `the project has changes that are not committed: ${inWords(dirty)}; commit or stash them first`;
  }
  const flagged = ignoredChanges(repo, changes);
  if (flagged.length > 0) {
    return `the plan changes files that git was told not to look at (assume-unchanged or skip-worktree): ${inWords(flagged)}; undo that with git update-index first`;
  }
  const added = changes.filter((c) => c.oldId === null).map((c) => c.path);
  const leaving = new Set(changes.filter((c) => c.newId === null).map((c) => c.path));
  const blocking = inTheWay(repo.projectDir, added, leaving);
  if (blocking.length > 0) {
    return `files or folders are in the way of new ones from the plan: ${inWords(blocking)}; move or rename them first`;
  }
  return null;
}
