// The one place the app runs git: argument arrays, no shell, no git settings or repository overrides
// inherited from the environment, and no program that the settings name, unless the caller asks for the
// user's filters. The project's checks are code an agent wrote, and they can reach those settings.
import { execFile, spawnSync, type SpawnSyncReturns } from "node:child_process";
import { lstatSync, mkdirSync, readdirSync, unlinkSync, writeFileSync, type Stats } from "node:fs";
import { resolve } from "node:path";
import { cleanEnv } from "../claude.ts";
import { getEnv, resolveExecutable, safePath } from "../exec-path.ts";
import { descendants, killTree, listProcesses } from "../process-tree.ts";
import { switchedOff } from "./git-settings.ts";

// These variables could point git at another repository or make it run extra programs.
const DANGEROUS =
  /^(GIT_DIR|GIT_WORK_TREE|GIT_INDEX_FILE|GIT_OBJECT_DIRECTORY|GIT_ALTERNATE_OBJECT_DIRECTORIES|GIT_CONFIG.*|GIT_EXTERNAL_DIFF|GIT_GRAFT_FILE)$/i;

export function gitEnv(): NodeJS.ProcessEnv {
  const own = Object.entries(cleanEnv(process.env)).filter(
    ([key]) => !DANGEROUS.test(key) && key.toUpperCase() !== "PATH",
  );
  return {
    ...Object.fromEntries(own),
    // Git looks here for the user's filters (such as git-lfs), so no folder a check can write to.
    PATH: safePath(getEnv(process.env, "PATH") ?? ""),
    // Grafts (.git/info/grafts) are an old way to give commits other parents. Code from an agent could
    // write one, and work would look merged that is not. A file that does not exist means: none.
    GIT_GRAFT_FILE: NO_GRAFTS,
    // Real objects only: refs/replace can show other content under the same commit id.
    GIT_NO_REPLACE_OBJECTS: "1",
    // For a missing object git would ask a remote, with the program the settings name for that.
    GIT_NO_LAZY_FETCH: "1",
  };
}

// Lists of changed files can be long; more than this is an error, never a silently cut list.
const MAX_GIT_OUTPUT = 64 * 1024 * 1024;

const NO_GRAFTS = resolve(import.meta.dirname, "no-such-file");

// An empty folder used as core.hooksPath, so no hook from the repository (or one an agent wrote)
// runs when we call git. It lives in the app's .tmp folder (git-ignored).
export const DEFAULT_EMPTY_HOOKS_DIR = resolve(
  import.meta.dirname,
  "..",
  "..",
  "..",
  "..",
  ".tmp",
  "git-no-hooks",
);

export function emptyHooksDir(dir: string): string {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- our own folder under .tmp (or a test's temp folder)
  mkdirSync(dir, { recursive: true });
  // If anything was put in it, it no longer means "no hooks".
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- same folder as above
  if (readdirSync(dir).length > 0) throw new Error(`the empty hooks folder is not empty: ${dir}`);
  return dir.replaceAll("\\", "/");
}

// spawnSync holds up the whole server, so a filter or lock that hangs must end some day. Only tests
// change these.
export const GIT_LIMITS_MS = { quick: 60_000, long: 10 * 60_000 };
const QUICK = new Set(
  "config version rev-parse symbolic-ref for-each-ref update-ref merge-base rev-list commit-tree".split(" "),
);

// These only read git's own data and never reach a hook or a filter (git-safety.test.ts tries each of
// them), so the settings need not be read for them. A command that is not listed here is only slower.
// `diff-tree -p` is only safe with --no-ext-diff and --no-textconv.
export const READS_ONLY = new Set(
  "config version rev-parse for-each-ref merge-base rev-list diff-tree".split(" "),
);

// The git command was ended because it took too long. What it had to do may be half done.
export class GitTimeout extends Error {
  // True if git could not be ended for sure, so it may still go on with its work.
  readonly mayStillRun: boolean;
  constructor(message: string, mayStillRun = false) {
    super(message);
    this.mayStillRun = mayStillRun;
  }
}

// The git.exe on PATH of Git for Windows is a small starter: the real git is its child, and lives on
// when the starter is ended. Windows still knows who started it. Returns false if that did not work.
// Exported for tests, which also pass the other parameters.
export function endReal(
  pid: number,
  platform: NodeJS.Platform = process.platform,
  list = listProcesses,
  kill: (pid: number) => unknown = killTree,
): boolean {
  if (platform !== "win32") return true;
  try {
    // Only the direct children: each kill takes a whole tree, and every further one costs time.
    for (const child of list().filter((p) => p.parentPid === pid)) kill(child.pid);
    return descendants(list(), pid).length === 0;
  } catch (err) {
    console.error(`could not look for a git that still runs: ${String(err)}`);
    return false;
  }
}

// How a git that takes too long is ended. Only tests change these.
export const GIT_STOP = {
  // Git removes its lock files on SIGTERM. Windows has no signals: there it is ended at once.
  signal: "SIGTERM" as NodeJS.Signals,
  ended: (pid: number): boolean => endReal(pid),
};

// The commands of the app that hold index.lock while they work, where a filter or a slow drive can
// stall them. Others (such as diff or checkout-index) do not, so a lock found after them is not theirs.
const HOLDS_INDEX = new Set("add commit merge read-tree reset status".split(" "));
// A command takes the lock as one of its first steps. A much later lock is probably from another git.
const LOCKS_WITHIN_MS = 10_000;
// File times come from a coarser clock than Date.now(), so they can seem a little early. This allows
// nothing extra: a lock that was there before the start is seen by the look before it.
const CLOCK_SLACK_MS = 100;

function fileAt(path: string): Stats | undefined {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the lock path that git itself gave
  return lstatSync(path, { throwIfNoEntry: false });
}

// Where this folder's index.lock would be, if there is none now and our git could leave one behind.
// Otherwise null, and then nothing is removed.
function freeIndexLock(cwd: string, args: string[], hooksPath: string): string | null {
  if (!HOLDS_INDEX.has(subcommand(args)) || args.includes("--no-optional-locks")) return null;
  // A git that could tidy up removed its own lock, so one that is left belongs to someone else.
  if (process.platform !== "win32" && GIT_STOP.signal !== "SIGKILL") return null;
  try {
    // A linked worktree has its own, so git is asked. Without --path-format=absolute, which would
    // follow a link that lies at this path, and name the file it leads to.
    const result = start(cwd, ["rev-parse", "--git-path", "index.lock"], hooksPath, {});
    const said = result.stdout.replace(/\r?\n$/, "");
    if (result.error || result.status !== 0 || said === "") return null;
    const path = resolve(cwd, said);
    return fileAt(path) === undefined ? path : null;
  } catch (err) {
    console.error(`could not look for index.lock: ${String(err)}`);
    return null;
  }
}

// Removes the lock that our ended git left behind. Only call it when that git no longer runs.
function removeLeftLock(path: string, started: number): boolean {
  try {
    const found = fileAt(path);
    if (!found?.isFile()) return false;
    // The time of the last write, not of creation: Windows (NTFS "tunneling") can give a new file the
    // creation time of one of the same name that was removed or renamed a few seconds before.
    const after = found.mtimeMs - started;
    if (after < -CLOCK_SLACK_MS || after > LOCKS_WITHIN_MS) return false;
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- checked just above
    unlinkSync(path);
    return true;
  } catch (err) {
    console.error(`could not remove the index.lock that git left: ${String(err)}`);
    return false;
  }
}

// The same for calls that run the user's filters: a path that is a file, so nothing can be put in it.
// Git LFS writes its own hooks in the hooks folder when its filter runs. In the empty folder they would
// make emptyHooksDir refuse every later git call of the app.
function noHooksPath(hooksDir: string): string {
  const file = `${emptyHooksDir(hooksDir)}.file`;
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- next to our own folder
  if (!lstatSync(file, { throwIfNoEntry: false })) writeFileSync(file, "");
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- same file
  if (!lstatSync(file).isFile()) throw new Error(`the place for no hooks is not a file: ${file}`);
  return file;
}

export type GitOptions = {
  hooksDir?: string; // only tests change this
  // true only for the user's own project folder: files there come out wrong without the filters the user
  // set up. In a folder an agent worked in, a filter could be a script that the agent wrote.
  userFilters?: boolean;
};

// "commit" from ["-c", "a=b", "commit", ...].
function subcommand(args: string[]): string {
  let i = 0;
  while (args.at(i) === "-c") i += 2;
  while (args.at(i)?.startsWith("--")) i += 1; // such as --no-optional-locks
  return args.at(i) ?? "";
}

const inTime = (ms: number) => (ms < 60_000 ? `${ms / 1000} seconds` : `${ms / 60_000} minutes`);

function start(
  cwd: string,
  args: string[],
  hooksPath: string,
  off: Record<string, string>,
): SpawnSyncReturns<string> {
  const what = subcommand(args);
  const limit = QUICK.has(what) ? GIT_LIMITS_MS.quick : GIT_LIMITS_MS.long;
  const config = [
    `core.hooksPath=${hooksPath}`,
    "core.fsmonitor=false",
    // A file next to the objects that says which parents a commit has. It could be forged.
    "core.commitGraph=false",
    "log.showSignature=false", // would start gpg.program
  ].flatMap((setting) => ["-c", setting]);
  const lock = freeIndexLock(cwd, args, hooksPath);
  const started = Date.now();
  const result = spawnSync(resolveExecutable("git"), [...config, "-C", cwd, ...args], {
    encoding: "utf8",
    windowsHide: true,
    shell: false,
    // Also stops the fetching of missing objects in a git that does not know GIT_NO_LAZY_FETCH (older
    // than 2.45). Only a release makes a copy of a repository, from its folder.
    env: { ...gitEnv(), ...off, GIT_ALLOW_PROTOCOL: what === "clone" ? "file" : "none" },
    maxBuffer: MAX_GIT_OUTPUT,
    timeout: limit,
    killSignal: GIT_STOP.signal,
  });
  if ((result.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT") {
    const ended = GIT_STOP.ended(result.pid);
    const removed = ended && lock !== null && removeLeftLock(lock, started);
    const tidied = removed ? "; the index.lock it left behind was removed" : "";
    throw new GitTimeout(
      `git ${what} was stopped after ${inTime(limit)}; a lock, a slow drive or a filter program may be holding it up${tidied}`,
      !ended,
    );
  }
  return result;
}

export function gitFailed(args: string[], result: SpawnSyncReturns<string>): Error {
  // result.error first: git's own words do not say that its output was too long, for example.
  const reason = result.error?.message || result.stderr || "";
  return new Error(`git ${subcommand(args)} failed: ${reason.trim()}`);
}

// What is switched off is read again for every command. A memory would be quicker, but the settings can
// lie in many files (also ones that do not exist yet), and a check could add a filter in between.
// Read in the same folder, because settings can depend on the folder and its branch (includeIf).
function programsOff(cwd: string, args: string[], hooksDir: string, filters: boolean) {
  if (READS_ONLY.has(subcommand(args))) return {};
  const list = ["config", "--list", "--name-only", "-z"];
  try {
    const result = start(cwd, list, emptyHooksDir(hooksDir), {});
    if (result.error || result.status !== 0) throw gitFailed(list, result);
    return switchedOff(result.stdout, { filters });
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    const text = `git ${subcommand(args)} was not started, because the hooks and filters in git's settings could not be read: ${why}`;
    // Reading changes nothing, so it does not matter whether that git still runs.
    throw err instanceof GitTimeout ? new GitTimeout(text) : new Error(text);
  }
}

// Throws when git may not be started or took too long. Any other failure is in the result.
export function runGit(cwd: string, args: string[], options: GitOptions = {}): SpawnSyncReturns<string> {
  const { hooksDir = DEFAULT_EMPTY_HOOKS_DIR, userFilters = false } = options;
  const hooksPath = userFilters ? noHooksPath(hooksDir) : emptyHooksDir(hooksDir);
  // Git for Windows refuses paths of 260 characters and more, and the app's folders lie deeper than the
  // project. Elsewhere git ignores this. Not where the user's own files are written: a file that their git
  // cannot reach must not appear there, so their own setting counts.
  const longPaths = userFilters ? [] : ["-c", "core.longpaths=true"];
  return start(cwd, [...longPaths, ...args], hooksPath, programsOff(cwd, args, hooksDir, !userFilters));
}

export function git(cwd: string, args: string[], options?: GitOptions): string {
  const result = runGit(cwd, args, options);
  if (result.error || result.status !== 0) throw gitFailed(args, result);
  return result.stdout;
}

// For a long answer, or bytes that are no text: the rest of the app goes on while git works. The same
// protections as above, but the user's filters are not switched off. So only for commands that read what git
// itself stores, or the names of files. After an error `output` is what had come until then.
export type GitRead = { output: Buffer; error: Error | null };
export type GitReadOptions = { hooksDir?: string; maxBytes?: number; signal?: AbortSignal };

export async function readGit(cwd: string, args: string[], options: GitReadOptions = {}): Promise<GitRead> {
  const { hooksDir = DEFAULT_EMPTY_HOOKS_DIR, maxBytes = MAX_GIT_OUTPUT, signal } = options;
  const settings = [`core.hooksPath=${emptyHooksDir(hooksDir)}`, "core.fsmonitor=false"];
  return new Promise((resolve) => {
    execFile(
      resolveExecutable("git"),
      [...settings.flatMap((setting) => ["-c", setting]), "-C", cwd, ...args],
      {
        encoding: "buffer",
        shell: false,
        windowsHide: true,
        env: { ...gitEnv(), GIT_ALLOW_PROTOCOL: "none" },
        maxBuffer: maxBytes,
        signal,
      },
      (error, output) => resolve({ output, error }),
    );
  });
}
