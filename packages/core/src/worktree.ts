// Creates and removes a throwaway git worktree for the agent to work in.
import { lstatSync, readdirSync, readFileSync, unlinkSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { git, gitFailed, runGit } from "./gate/git.ts";
import { removeFolder } from "./remove-folder.ts";

// A full commit id, so a base can never be read as a git option.
const COMMIT_ID = /^[0-9a-f]{40,64}$/;

// Branches we create: a fixed prefix and a short slug, so a name can never be read as a git
// option or point outside refs/heads/task/.
const BRANCH = /^task\/[a-z0-9-]{1,60}$/;

export type WorktreeConfig = {
  worktreesRoot: string; // every worktree must sit inside this folder
  emptyHooksDir?: string; // only tests change this
};

// \\server\share and //server/share: network paths, never accepted as a place to work in.
// Mixed forms like /\server count too: Windows treats either slash the same.
export function isUncPath(path: string): boolean {
  return /^[\\/]{2}/.test(path);
}

// True when `child` is strictly inside `parent` (not the folder itself). On Windows the
// comparison ignores case, like the file system does.
export function isInsideDir(parent: string, child: string): boolean {
  const rel = relative(resolve(parent), resolve(child));
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

// Runs git in one folder. No program that git's settings name is started: no hook, no file-system monitor
// and no filter (see gate/git.ts). Output is returned untrimmed.
// In a folder an agent worked in, call gitLinkProblem and findNestedGit first.
export function gitIn(cwd: string, args: string[], hooksDir?: string): string {
  return git(cwd, args, { hooksDir });
}

// The same for commands where exit code 1 is an answer ("no", or "there is a conflict") and not a
// failure: `yes` is false then. Any other code throws.
export function gitAnswer(cwd: string, args: string[], hooksDir?: string): { yes: boolean; output: string } {
  const result = runGit(cwd, args, { hooksDir });
  if (result.error || (result.status !== 0 && result.status !== 1)) throw gitFailed(args, result);
  return { yes: result.status === 0, output: result.stdout };
}

function checkRepo(repo: string): void {
  if (!isAbsolute(repo) || isUncPath(repo)) throw new Error("repo must be an absolute local path");
}

function checkTarget(path: string, branch: string, config: WorktreeConfig): void {
  if (!BRANCH.test(branch)) throw new Error("branch must look like task/<lowercase-letters-digits-dashes>");
  if (!isAbsolute(path) || isUncPath(path)) throw new Error("worktree path must be an absolute local path");
  if (!isAbsolute(config.worktreesRoot) || isUncPath(config.worktreesRoot)) {
    throw new Error("worktreesRoot must be an absolute local path");
  }
  if (!isInsideDir(config.worktreesRoot, path)) {
    throw new Error("worktree path must be inside the worktrees folder");
  }
}

// Writes the files of a new worktree, as `git worktree add` would do itself. In a step of its own,
// because settings can count for one folder only (includeIf): they are read there, and not in the project.
function writeFiles(path: string, hooksDir?: string): void {
  gitIn(path, ["reset", "--hard", "--quiet", "--no-recurse-submodules"], hooksDir);
}

// `baseCommit` is where the branch starts; without it, git uses the repository's current commit.
export function addWorktree(
  repo: string,
  path: string,
  branch: string,
  config: WorktreeConfig,
  baseCommit?: string,
): void {
  checkRepo(repo);
  checkTarget(path, branch, config);
  if (baseCommit !== undefined && !COMMIT_ID.test(baseCommit)) {
    throw new Error("base must be a full commit id");
  }
  const base = baseCommit === undefined ? [] : [baseCommit];
  // "--" ends the options, so the path can never be read as one.
  const add = ["worktree", "add", "--no-checkout", "-b", branch, "--", resolve(path), ...base];
  gitIn(repo, add, config.emptyHooksDir);
  try {
    writeFiles(resolve(path), config.emptyHooksDir);
  } catch (err) {
    // Half a folder must not look like a task's folder. Nothing was done on the branch yet.
    try {
      removeWorktree(repo, path, branch, config);
    } catch {
      // The first error says more.
    }
    throw err;
  }
}

// A folder with exactly this commit and no branch, directly in worktreesRoot, for a reader such as
// the reviewer. Remove it with discardWorktree.
export function addDetachedWorktree(
  repo: string,
  path: string,
  commit: string,
  config: WorktreeConfig,
): void {
  checkRepo(repo);
  const root = config.worktreesRoot;
  if (!isAbsolute(root) || isUncPath(root)) throw new Error("worktreesRoot must be an absolute local path");
  if (dirname(resolve(path)) !== resolve(root)) {
    throw new Error("worktree path must be a folder directly in the worktrees folder");
  }
  if (!COMMIT_ID.test(commit)) throw new Error("commit must be a full commit id");
  const add = ["worktree", "add", "--no-checkout", "--detach", "--", resolve(path), commit];
  gitIn(repo, add, config.emptyHooksDir);
  writeFiles(resolve(path), config.emptyHooksDir);
}

export function removeWorktree(repo: string, path: string, branch: string, config: WorktreeConfig): void {
  checkRepo(repo);
  checkTarget(path, branch, config);
  const hooks = config.emptyHooksDir;
  gitIn(repo, ["worktree", "remove", "--force", "--", resolve(path)], hooks);
  gitIn(repo, ["branch", "-D", branch], hooks);
}

// A folder and branch that the app began to make and did not finish. No agent has worked there.
export function removeHalfWorktree(repo: string, path: string, branch: string, config: WorktreeConfig): void {
  if (!discardWorktree(repo, path, config)) throw new Error("an old half-made folder could not be removed");
  checkTarget(path, branch, config);
  const exists = gitIn(repo, ["branch", "--list", branch], config.emptyHooksDir).trim() !== "";
  if (exists) gitIn(repo, ["branch", "-D", branch], config.emptyHooksDir);
}

// Removes every link below `folder` (on Windows also junctions), never what it points to, so that
// no later recursive delete can follow one out of the folder.
function removeLinks(folder: string): void {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- folders listed below our own worktree
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- same entry
    if (entry.isSymbolicLink()) unlinkSync(path);
    else if (entry.isDirectory()) removeLinks(path);
  }
}

// Removes a worktree an agent has worked in and keeps its branch. No agent may still be running
// there. The folder is untrusted: git is only run from the project folder, never inside it.
// `path` must be a folder directly in worktreesRoot. Returns false if it could not be removed.
export function discardWorktree(repo: string, path: string, config: WorktreeConfig): boolean {
  checkRepo(repo);
  const root = config.worktreesRoot;
  if (!isAbsolute(root) || isUncPath(root)) throw new Error("worktreesRoot must be an absolute local path");
  const target = resolve(path);
  if (!isInsideDir(root, target) || dirname(target) !== resolve(root)) {
    throw new Error("worktree path must be a folder directly in the worktrees folder");
  }
  const hooks = config.emptyHooksDir;
  // lstat: if the folder itself was swapped for a link, only the link is removed.
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- checked above to be our own folder
  const look = () => lstatSync(target, { throwIfNoEntry: false });
  const found = look();
  if (found !== undefined) {
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- same folder
      if (!found.isDirectory()) unlinkSync(target);
      else removeLinks(target);
    } catch {
      return false; // a link may be left, so nothing here may be deleted with all that is below it
    }
  }
  if (found?.isDirectory()) {
    try {
      gitIn(repo, ["worktree", "remove", "--force", "--", target], hooks);
    } catch {
      // Git refuses, for example, a worktree whose .git file was changed.
      try {
        removeFolder(target, 5);
      } catch {
        // Reported by the return value below.
      }
    }
  }
  if (look() !== undefined) return false;
  try {
    // With the folder gone, this makes git forget this one worktree. Never `worktree prune`: that
    // also forgets the user's own worktrees whose folder is away, for example on an unplugged drive.
    gitIn(repo, ["worktree", "remove", "--force", "--", target], hooks);
  } catch {
    // Usually: git has forgotten it already.
  }
  return true;
}

export function listWorktrees(repo: string, emptyHooks?: string): string {
  checkRepo(repo);
  return gitIn(repo, ["worktree", "list"], emptyHooks).trim();
}

// In a worktree, ".git" is a small text file that says where the real git folder is. Whoever can
// change it can point git at a config of their own, and a git config can start programs.
const MAX_GIT_LINK_BYTES = 8 * 1024;

// The content of a worktree's .git file, or null if it is not a small regular file.
export function readGitLink(worktreePath: string): string | null {
  const file = join(worktreePath, ".git");
  // lstat, not stat: a link to a good file is not good enough, it could be changed later.
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed name inside our own worktree
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (!info?.isFile() || info.size > MAX_GIT_LINK_BYTES) return null;
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- same file, checked above
  return readFileSync(file, "utf8");
}

// Why git must not be run in this worktree any more, or null if its .git file is untouched.
// `expected` is what readGitLink returned before any agent worked there.
export function gitLinkProblem(worktreePath: string, expected: string): string | null {
  const now = readGitLink(worktreePath);
  if (now === null) return "the worktree's .git file was removed or replaced";
  return now === expected ? null : "the worktree's .git file was changed";
}

// ".git" as Windows would also accept it: any case, trailing dots or spaces, or its short name.
const GIT_NAME = /^(?:\.git[. ]*|git~\d+)$/i;

// Looks for a .git below the top folder. Git reads the config of a repository inside a repository,
// so one made by an agent is as dangerous as a changed .git file. Links are not followed.
// Returns the first one found (relative path), or null.
export function findNestedGit(worktreePath: string): string | null {
  const folders = [""];
  for (let folder = folders.pop(); folder !== undefined; folder = folders.pop()) {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- folders listed below our own worktree
    for (const entry of readdirSync(join(worktreePath, folder), { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (path === ".git") continue; // the worktree's own, checked by gitLinkProblem
      if (GIT_NAME.test(entry.name)) return path;
      if (entry.isDirectory()) folders.push(path);
    }
  }
  return null;
}
