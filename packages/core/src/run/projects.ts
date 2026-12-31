// Which projects the user can give the app: the git repositories on this computer, and those of the user's
// GitHub account, which can be downloaded. The page only gets ids and names, never a whole path, and can
// only choose from what is found here.
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
} from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { runBriefly } from "../agents/check-installed.ts";
import { removeFolder } from "../remove-folder.ts";
import type { Database } from "../storage/db.ts";
import { listProjectDirs } from "../storage/plans.ts";
import { payloadOrEmpty, saveEvent } from "../storage/events.ts";
import { isUncPath } from "../worktree.ts";
import { runGit } from "../gate/git.ts";
import { withCheck } from "./basic-check.ts";
import { hasCheckScript } from "./check-scripts.ts";
import { readTarget } from "./plan-target.ts";
import { projectHead } from "./project.ts";

export type Project = { id: string; name: string; dir: string };
type Found = Project & { place: string; github: string | null };
export type ProjectView = {
  id: string;
  name: string;
  place: string; // the folder it is in, short: "~/code"
  isLocked: boolean; // the running app itself
};
export type ProjectsView = {
  current: string;
  problem: string | null; // why steps in the current project would not work
  repos: ProjectView[];
  downloading: string | null; // "owner/name"
  downloadProblem: string | null;
};
export type GithubRepo = { name: string; isPrivate: boolean }; // "owner/name"
export type GithubView = {
  state: "ready" | "no_tool" | "signed_out" | "no_answer";
  repos: GithubRepo[]; // only those that are not on this computer
};
export type ChooseResult = { ok: true } | { ok: false; reason: string };

export type Projects = {
  current: () => Project;
  find: (id: string) => Project | null;
  view: () => ProjectsView;
  choose: (id: string) => ChooseResult;
  github: () => Promise<GithubView>;
  download: (name: string) => ChooseResult;
  stopRunning: () => Promise<void>;
};

export type ProjectsOptions = {
  startDir: string; // what the app works on until the user chooses
  isFixed?: boolean; // the user named it for this start, so an earlier choice does not count
  appDir: string;
  home: string;
  // Only for tests: a program in place of gh.
  gh?: { program: string; prefixArgs?: string[] };
};

// Where people keep their code. Looked at two folders deep, the home folder itself only one.
const ROOTS = [
  ...[
    "Projects",
    "projects",
    "code",
    "Code",
    "dev",
    "Developer",
    "src",
    "repos",
    "git",
    "GitHub",
    "workspace",
  ],
  ...["source/repos", "Documents/GitHub", "Documents/Projects", "Documents/code"],
];
const MAX_REPOS = 300;
const MAX_FOLDERS = 5000; // looked into for one list, so that a huge folder does not hold up the app
const NOT_INTO = new Set(["node_modules", "Library", "AppData"]);

const GITHUB_PAGES = 3;
const PER_PAGE = 100;
const GITHUB_FRESH_MS = 60_000;
const DOWNLOAD_LIMIT_MS = 10 * 60_000;
// GitHub's own rules, and never a name that could be read as an option or as another folder.
export const GITHUB_NAME = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/(?!\.{1,2}$)[A-Za-z0-9._][A-Za-z0-9._-]{0,99}$/;

const idOf = (dir: string) => createHash("sha256").update(dir).digest("hex").slice(0, 16);

/* eslint-disable security/detect-non-literal-fs-filename -- folders found under the user's home, only read; new ones have checked names */
const realDir = (dir: string): string | null => {
  try {
    const real = realpathSync.native(dir);
    return isUncPath(real) || !statSync(real).isDirectory() ? null : real;
  } catch {
    return null;
  }
};

// A worktree has a file named .git, and belongs to a repository that is listed itself.
const isRepo = (dir: string) =>
  statSync(join(dir, ".git"), { throwIfNoEntry: false })?.isDirectory() === true;

// "owner/name" when its origin is on GitHub. The address can hold a key, so nothing else of it is kept.
export function githubOf(dir: string): string | null {
  try {
    const settings = readFileSync(join(dir, ".git", "config"), "utf8");
    const origin = /^\[remote "origin"\]([^[]*)/m.exec(settings)?.[1] ?? "";
    const url = /^\s*url\s*=\s*(\S+)/m.exec(origin)?.[1] ?? "";
    return /github\.com[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(url)?.[1] ?? null;
  } catch {
    return null;
  }
}

function findRepos(home: string): string[] {
  const found = new Set<string>();
  const seen = new Set<string>();
  let looked = 0;
  function lookIn(dir: string, deeper: number): void {
    if (seen.has(dir) || looked >= MAX_FOLDERS) return;
    seen.add(dir);
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return; // not allowed, or gone
    }
    for (const entry of entries) {
      // No links: they could lead anywhere, also around in circles.
      if (!entry.isDirectory() || entry.name.startsWith(".") || NOT_INTO.has(entry.name)) continue;
      if (++looked > MAX_FOLDERS || found.size >= MAX_REPOS) return;
      const path = join(dir, entry.name);
      if (isRepo(path)) found.add(path);
      else if (deeper > 0) lookIn(path, deeper - 1);
    }
  }
  for (const root of ROOTS) {
    // Two spellings are one folder where case does not count.
    const dir = realDir(join(home, root));
    if (dir !== null) lookIn(dir, 1);
  }
  const top = realDir(home);
  if (top !== null) lookIn(top, 0);
  return [...found];
}

function savedChoice(db: Database): string | null {
  const row = db
    .prepare("SELECT payload FROM events WHERE type = 'project_chosen' ORDER BY id DESC LIMIT 1")
    .get();
  const { project } = payloadOrEmpty(row?.payload);
  return typeof project === "string" ? project : null;
}

export function createProjects(db: Database, options: ProjectsOptions): Projects {
  const { startDir, isFixed = false, appDir, home, gh = { program: "gh" } } = options;
  const app = realDir(appDir);
  const closing = new AbortController();
  let known = new Map<string, Found>();
  let onGithub: { at: number; view: GithubView } | null = null;
  let asking: Promise<GithubView> | null = null;
  let downloading: { name: string; done: Promise<void> } | null = null;
  let downloadProblem: string | null = null;

  function toFound(dir: string): Found {
    const inHome = relative(home, dirname(dir));
    const isIn = !inHome.startsWith("..") && dirname(dir).startsWith(home);
    const place = isIn ? ["~", ...inHome.split(sep).filter(Boolean)].join("/") : basename(dirname(dir));
    return { id: idOf(dir), name: basename(dir), dir, place, github: githubOf(dir) };
  }

  function look(): void {
    // Also where it has worked before, wherever that is.
    const before = listProjectDirs(db).filter((dir) => realDir(dir) === dir && isRepo(dir));
    const all = [startDir, ...before, ...findRepos(home)].map(toFound);
    known = new Map(all.map((project) => [project.id, project]));
  }
  look();

  const isApp = ({ dir }: Project) => dir === app;
  const start = known.get(idOf(startDir))!;
  const saved = isFixed ? undefined : known.get(savedChoice(db) ?? "");
  let current: Project = saved && !isApp(saved) ? saved : start;

  // What would block every step, said before the user spends anything on a plan.
  function problemOf({ dir }: Project): string | null {
    try {
      const head = projectHead(dir);
      if (!head.ok) return head.reason;
      const target = readTarget({ projectDir: dir });
      if (!target.ok) return target.reason;
      if (hasCheckScript({ projectDir: dir }, target.tip)) return null;
      // Without one the app adds it when work starts, unless the file is one it may not change.
      const listed = runGit(dir, ["cat-file", "blob", `${target.tip}:package.json`]);
      try {
        withCheck(listed.status === 0 ? listed.stdout : null);
        return null;
      } catch (err) {
        return err instanceof Error ? err.message : "its package.json could not be read";
      }
    } catch {
      return "it could not be read";
    }
  }

  function view(): ProjectsView {
    look();
    const repos = [...known.values()]
      .map((project) => ({
        ...{ id: project.id, name: project.name, place: project.place },
        isLocked: isApp(project),
      }))
      .toSorted((a, b) => a.name.localeCompare(b.name) || a.place.localeCompare(b.place));
    return {
      current: current.id,
      problem: problemOf(current),
      repos,
      downloading: downloading?.name ?? null,
      downloadProblem,
    };
  }

  function choose(id: string): ChooseResult {
    look();
    const project = known.get(id);
    if (project === undefined) return { ok: false, reason: "this project is not on this computer any more" };
    if (isApp(project)) return { ok: false, reason: "the app cannot work on itself while it runs" };
    // Without the path: the page can read the event log.
    saveEvent(db, { type: "project_chosen", payload: { project: id, name: project.name } });
    current = project;
    return { ok: true };
  }

  const ask = (args: string[], limitMs?: number) =>
    runBriefly(gh.program, args, limitMs, closing.signal, { prefixArgs: gh.prefixArgs });

  async function askGithub(): Promise<GithubView> {
    const nothing = (state: GithubView["state"]): GithubView => ({ state, repos: [] });
    const repos: GithubRepo[] = [];
    for (let page = 1; page <= GITHUB_PAGES; page++) {
      const from = `user/repos?per_page=${PER_PAGE}&sort=pushed&page=${page}`;
      const run = await ask(["api", from, "--jq", '.[] | "\\(.full_name) \\(.private)"']);
      if (run.kind === "not_installed") return nothing("no_tool");
      if (run.kind === "no_answer") return nothing("no_answer");
      // 4 is how gh says that nobody is signed in.
      if (run.code !== 0)
        return nothing(run.code === 4 || /HTTP 401/.test(run.errors) ? "signed_out" : "no_answer");
      // Whole lines only: a very long answer is cut off.
      const lines = run.output.split("\n").slice(0, -1);
      for (const line of lines) {
        const [name = "", isPrivate] = line.trim().split(" ");
        if (GITHUB_NAME.test(name)) repos.push({ name, isPrivate: isPrivate !== "false" });
      }
      if (lines.length < PER_PAGE) break;
    }
    return { state: "ready", repos };
  }

  async function allOnGithub(): Promise<GithubView> {
    if (onGithub !== null && Date.now() - onGithub.at < GITHUB_FRESH_MS) return onGithub.view;
    asking ??= askGithub().finally(() => (asking = null));
    const answer = await asking;
    // Someone who has just signed in should not have to wait.
    onGithub = answer.state === "ready" ? { at: Date.now(), view: answer } : null;
    return answer;
  }

  async function github(): Promise<GithubView> {
    const all = await allOnGithub();
    const here = new Set([...known.values()].map((project) => project.github?.toLowerCase()));
    return { ...all, repos: all.repos.filter(({ name }) => !here.has(name.toLowerCase())) };
  }

  // Beside the user's other projects: where most of them are.
  function downloadRoot(): string {
    const counts = new Map<string, number>();
    for (const { dir } of known.values()) {
      const root = dirname(dir);
      if (dir !== startDir && root !== home) counts.set(root, (counts.get(root) ?? 0) + 1);
    }
    return [...counts].toSorted((a, b) => b[1] - a[1])[0]?.[0] ?? join(home, "Projects");
  }

  async function clone(name: string, target: string): Promise<void> {
    // Under another name until all of it is here, so half a project is never listed.
    const half = join(dirname(target), `.xilus-download-${randomBytes(6).toString("hex")}`);
    try {
      mkdirSync(dirname(target), { recursive: true });
      const run = await ask(["repo", "clone", `https://github.com/${name}.git`, half], DOWNLOAD_LIMIT_MS);
      if (run.kind !== "ended" || run.code !== 0 || !isRepo(half)) {
        downloadProblem = `${name} could not be downloaded. Check your internet connection and try again.`;
        return;
      }
      renameSync(half, target);
      const dir = realDir(target);
      if (dir !== null && !closing.signal.aborted) {
        look();
        choose(idOf(dir));
      }
    } catch {
      downloadProblem = `${name} could not be saved on this computer.`;
    } finally {
      try {
        removeFolder(half, 2);
      } catch {
        console.error("could not remove an unfinished download");
      }
    }
  }

  function download(name: string): ChooseResult {
    if (closing.signal.aborted) return { ok: false, reason: "the app is closing" };
    if (downloading !== null) return { ok: false, reason: `${downloading.name} is still being downloaded` };
    // Only what the user was shown, not whatever a request names.
    if (!GITHUB_NAME.test(name) || onGithub?.view.repos.some((repo) => repo.name === name) !== true) {
      return { ok: false, reason: "this is none of your GitHub projects; look again" };
    }
    const target = join(downloadRoot(), name.split("/")[1]!);
    if (existsSync(target)) {
      return { ok: false, reason: `there is already a folder "${basename(target)}" where it would go` };
    }
    downloadProblem = null;
    downloading = { name, done: clone(name, target).finally(() => (downloading = null)) };
    return { ok: true };
  }

  return {
    current: () => current,
    find: (id) => known.get(id) ?? null,
    ...{ view, choose, github, download },
    async stopRunning() {
      closing.abort();
      await downloading?.done;
    },
  };
}
