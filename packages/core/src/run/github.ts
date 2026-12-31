// The project on GitHub: what is there, and what is not sent yet. Everything that leaves the computer
// happens only when the user presses a button, and only with what the page showed them: each action
// names the repository, if it is public, and the commit. Agents have no way in here. Built on gh.
/* eslint-disable security/detect-non-literal-fs-filename -- folders in the app's own data folder */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";
import { runBriefly, type BriefRun } from "../agents/check-installed.ts";
import { findSecrets, LOG_FLAGS, secretsText } from "../gate/secret-scan.ts";
import { git, runGit } from "../gate/git.ts";
import { holdsKey, holdsLikelySecret } from "../runner/redact.ts";
import { removeFolder } from "../remove-folder.ts";
import type { Database } from "../storage/db.ts";
import { listEvents, saveEvent } from "../storage/events.ts";
import { planEnd } from "../storage/plan-final.ts";
import { getPlan } from "../storage/plans.ts";
import { allowedAnywhere } from "../storage/secrets.ts";
import { listPlanTasks, planCollected } from "../storage/tasks.ts";
import { plainText, shortReason } from "./findings.ts";
import { netGit, type NetResult } from "./github-git.ts";
import { moveMain } from "./move-main.ts";
import { readBranch, type PlanRepo } from "./plan-branch.ts";
import { readTarget } from "./plan-target.ts";
import { GITHUB_NAME, githubOf, type Project } from "./projects.ts";
import { fileChanges, projectProblem, whereIs } from "./way-clear.ts";

export type GithubState = "ready" | "no_tool" | "signed_out" | "offline";
export type Account = { state: GithubState; login: string | null };
export type Repo = { name: string; isPrivate: boolean; canPush: boolean; url: string };
// How the project's main branch and GitHub's compare. "new": GitHub has nothing of it yet.
export type Relation = "new" | "same" | "ahead" | "behind" | "diverged";
export type ProjectState = Account & {
  project: string; // the folder's name
  branch: string | null; // main or master
  commit: string | null; // its newest commit
  repo: Repo | null; // null: it is not on GitHub
  otherRemote: boolean; // it has an origin that is not on GitHub, which the app leaves alone
  relation: Relation | null;
  unsent: number; // commits GitHub does not have
  newer: number; // commits only GitHub has
  problem: string | null;
};
export type PlanPreview = {
  repo: Repo;
  base: string;
  branch: string;
  commit: string;
  title: string;
  body: string;
  url: string | null; // the pull request, if it is open already
};
export type Done = { ok: true; url: string };
export type Refused = { ok: false; reason: string };
export type Result = Done | Refused;

export type Github = {
  account: () => Promise<Account>;
  state: () => Promise<ProjectState>;
  publish: (name: string, isPrivate: boolean, commit: string) => Promise<Result>;
  send: (repo: string, isPrivate: boolean, commit: string) => Promise<Result>;
  getNewer: (repo: string, commit: string) => Promise<Result>;
  preview: (planId: string) => Promise<{ ok: true; preview: PlanPreview } | Refused>;
  openPullRequest: (planId: string, repo: string, isPrivate: boolean, commit: string) => Promise<Result>;
  stopRunning: () => Promise<void>;
};

export type GithubOptions = {
  currentProject: () => Project;
  dataDir: string; // absolute; the app's clean repositories are made here and removed again
  emptyHooksDir?: string;
  // Only for tests: a program in place of gh, and a folder of bare repositories in place of github.com.
  gh?: { program: string; prefixArgs?: string[] };
  remote?: { base: string; protocol: string };
};

const NO_TOOL = "GitHub's tool (gh) is not installed";
const SIGNED_OUT = "GitHub's tool is not signed in; run gh auth login in a terminal";
const OFFLINE = "GitHub could not be reached; check your internet connection and try again";
const NO_RIGHTS = "GitHub says you may not do this in that repository";
const NEWER = "GitHub has newer work than this computer; get it first";
const CHANGED = "something changed since you looked at it; look again";
const BUSY = "GitHub is still busy with the last thing you asked for";
const NOT_ON_GITHUB = "this project is not on GitHub yet";
const REPO_NAME = /^(?!\.{1,2}$)[A-Za-z0-9._][A-Za-z0-9._-]{0,99}$/;
const LOGIN = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
const WEB = "https://github.com/";
const MAX_BODY = 4000;
const MAX_STEPS = 20;

// What went wrong, in the app's own words. The program's words are never shown: they can name anything.
export function problemOf(text: string): string {
  if (/could not read Username|Authentication failed|HTTP 401|gh auth login/i.test(text)) return SIGNED_OUT;
  if (
    /could not resolve|timed out|unable to access.*(connect|resolve)|connection (refused|reset)|error connecting|network is unreachable/i.test(
      text,
    )
  )
    return OFFLINE;
  if (/non-fast-forward|fetch first|\[rejected\]|stale info/i.test(text)) return NEWER;
  if (/name already exists/i.test(text)) return "you already have a repository with that name";
  if (
    /HTTP 403|HTTP 404|permission.*denied|repository not found|protected branch|\[remote rejected\]|not permitted/i.test(
      text,
    )
  )
    return NO_RIGHTS;
  return "GitHub refused it; try again, or do this with git in a terminal";
}

class Stopped extends Error {}
const stop = (reason: string): never => {
  throw new Stopped(reason);
};

export function createGithub(db: Database, options: GithubOptions): Github {
  const { currentProject, dataDir, emptyHooksDir, gh = { program: "gh" } } = options;
  const { base = WEB, protocol = "https" } = options.remote ?? {};
  if (!isAbsolute(dataDir)) throw new Error("dataDir must be an absolute path");
  const closing = new AbortController();
  let busy: Promise<unknown> | null = null;

  const askGh = (args: string[]): Promise<BriefRun> =>
    runBriefly(gh.program, args, 30_000, closing.signal, { prefixArgs: gh.prefixArgs });

  // The answer of gh, or the reason why there is none.
  async function api(args: string[]): Promise<string> {
    const run = await askGh(["api", ...args]);
    if (run.kind === "not_installed") return stop(NO_TOOL);
    if (run.kind === "no_answer") return stop(OFFLINE);
    if (run.code === 4) return stop(SIGNED_OUT);
    if (run.code !== 0) return stop(problemOf(run.errors));
    return run.output.trim();
  }

  async function account(): Promise<Account> {
    const run = await askGh(["api", "user", "--jq", ".login"]);
    const no = (state: GithubState): Account => ({ state, login: null });
    if (run.kind === "not_installed") return no("no_tool");
    if (run.kind === "no_answer") return no("offline");
    if (run.code !== 0) {
      return no(run.code === 4 || problemOf(run.errors) === SIGNED_OUT ? "signed_out" : "offline");
    }
    const login = run.output.trim();
    return LOGIN.test(login) ? { state: "ready", login } : no("offline");
  }

  async function repoInfo(name: string): Promise<Repo> {
    const said = await api([`repos/${name}`, "--jq", '"\\(.private) \\(.permissions.push)"']);
    const [isPrivate, canPush] = said.split(" ");
    // Anything but a clear "true" is shown as public, the more careful thing to say.
    return { name, isPrivate: isPrivate === "true", canPush: canPush === "true", url: `${WEB}${name}` };
  }

  const urlOf = (name: string) => `${base}${name}.git`;
  const net = (args: string[]): Promise<NetResult> =>
    netGit(args, { hooksDir: hooksDir(), gh: gh.program, protocol, signal: closing.signal });

  function hooksDir(): string {
    const dir = emptyHooksDir ?? join(dataDir, "github-no-hooks");
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  const repoOf = (projectDir: string): PlanRepo => ({ projectDir, emptyHooksDir });
  const run = (dir: string, args: string[]) => git(dir, args, { hooksDir: emptyHooksDir });
  const succeeds = (dir: string, args: string[]) =>
    runGit(dir, args, { hooksDir: emptyHooksDir }).status === 0;
  const count = (dir: string, range: string[]) =>
    Number(run(dir, ["rev-list", "--count", ...range, "--"]).trim());

  // A repository of the app's own that can see the project's commits and has none of its settings.
  async function withClean<T>(projectDir: string, work: (dir: string) => Promise<T>): Promise<T> {
    mkdirSync(dataDir, { recursive: true });
    const dir = mkdtempSync(join(dataDir, "github-"));
    try {
      const common = run(projectDir, ["rev-parse", "--git-common-dir"]).trim();
      const objects = join(resolve(projectDir, common), "objects");
      if (objects.includes("\n")) stop("the project's folder name cannot be used");
      run(dataDir, ["init", "--bare", "-q", "--template=", dir]);
      mkdirSync(join(dir, "objects", "info"), { recursive: true });
      writeFileSync(join(dir, "objects", "info", "alternates"), `${objects.replaceAll("\\", "/")}\n`);
      return await work(dir);
    } finally {
      try {
        removeFolder(dir);
      } catch {
        console.error("could not remove a temporary repository");
      }
    }
  }

  // Looks at GitHub's branch and brings its commits into the clean repository. Null: it has none.
  async function lookAt(dir: string, name: string, branch: string, have: string): Promise<string | null> {
    const listed = await net(["-C", dir, "ls-remote", urlOf(name), `refs/heads/${branch}`]);
    if (listed.code !== 0) return stop(problemOf(listed.errors));
    const tip = /^([0-9a-f]{40})\s/.exec(listed.output)?.[1];
    if (tip === undefined) return null;
    // What both have is not downloaded again.
    run(dir, ["update-ref", "refs/heads/have", have]);
    const fetched = await net([
      ...["-C", dir, "fetch", "--no-tags", "--no-recurse-submodules", urlOf(name)],
      `+refs/heads/${branch}:refs/heads/incoming`,
    ]);
    if (fetched.code !== 0) return stop(problemOf(fetched.errors));
    return run(dir, ["rev-parse", "--verify", "refs/heads/incoming^{commit}"]).trim();
  }

  function compare(dir: string, local: string, remote: string | null) {
    if (remote === null) return { relation: "new" as const, unsent: count(dir, [local]), newer: 0 };
    const unsent = count(dir, [local, `^${remote}`]);
    const newer = count(dir, [remote, `^${local}`]);
    const relation: Relation =
      unsent === 0 ? (newer === 0 ? "same" : "behind") : newer === 0 ? "ahead" : "diverged";
    return { relation, unsent, newer };
  }

  function originOf(dir: string): { name: string | null; isOther: boolean } {
    const has = runGit(dir, ["config", "--local", "--get", "remote.origin.url"], { hooksDir: emptyHooksDir });
    const found = githubOf(dir);
    const name = found !== null && GITHUB_NAME.test(found) ? found : null;
    return { name, isOther: name === null && has.status === 0 };
  }

  async function stateOf(project: Project): Promise<ProjectState> {
    const who = await account();
    const nothing: ProjectState = {
      ...who,
      ...{ project: project.name, branch: null, commit: null, repo: null, otherRemote: false },
      ...{ relation: null, unsent: 0, newer: 0, problem: null },
    };
    if (who.state !== "ready") return nothing;
    try {
      const target = readTarget(repoOf(project.dir));
      if (!target.ok) return { ...nothing, problem: target.reason };
      const local = { ...nothing, branch: target.branch, commit: target.tip };
      const origin = originOf(project.dir);
      if (origin.name === null) return { ...local, otherRemote: origin.isOther };
      const repo = await repoInfo(origin.name);
      const compared = await withClean(project.dir, async (dir) =>
        compare(dir, target.tip, await lookAt(dir, origin.name!, target.branch, target.tip)),
      );
      return { ...local, repo, ...compared };
    } catch (err) {
      const problem =
        err instanceof Stopped ? err.message : `the project could not be read: ${shortReason(err)}`;
      return { ...nothing, problem };
    }
  }

  // Stops if what would be sent holds something that looks like a key or password. In git it would stay
  // for ever, and on GitHub others may see it.
  function refuseSecrets(dir: string, range: string[]): void {
    const tooBig = "there is too much to look through for keys and passwords, so it was not sent";
    let diff: string;
    let messages: string;
    try {
      diff = run(dir, ["log", ...LOG_FLAGS, "--diff-merges=first-parent", ...range, "--"]);
      messages = run(dir, ["log", "--format=%B", ...range, "--"]);
    } catch {
      return stop(tooBig);
    }
    const found = findSecrets(diff, allowedAnywhere(db));
    if (found.length > 0) stop(`not sent: ${secretsText(found)}. Take it out of the history first.`);
    if (holdsLikelySecret(messages)) stop("not sent: a commit message seems to hold a real key or password");
  }

  async function push(dir: string, name: string, commit: string, branch: string): Promise<void> {
    // Without --force and without a "+": GitHub refuses anything but newer work on top of its own.
    const pushed = await net([
      "-C",
      dir,
      "push",
      "--porcelain",
      urlOf(name),
      `${commit}:refs/heads/${branch}`,
    ]);
    if (pushed.code !== 0) stop(problemOf(`${pushed.errors}\n${pushed.output}`));
  }

  // One thing at a time, and whatever goes wrong becomes a reason the user can read.
  async function act(work: () => Promise<Done>): Promise<Result> {
    if (closing.signal.aborted) return { ok: false, reason: "the app is closing" };
    if (busy !== null) return { ok: false, reason: BUSY };
    const result = work().catch((err: unknown): Refused => {
      if (err instanceof Stopped) return { ok: false, reason: err.message };
      return { ok: false, reason: `that did not work: ${shortReason(err)}` };
    });
    busy = result;
    try {
      return await result;
    } finally {
      busy = null;
    }
  }

  const sent = (payload: Record<string, unknown>) => saveEvent(db, { type: "github_sent", payload });

  // The state as it is now, which must be the one the user said yes to.
  async function shown(repo: string, isPrivate: boolean | null, commit: string) {
    const project = currentProject();
    const state = await stateOf(project);
    if (state.state !== "ready")
      stop(state.state === "no_tool" ? NO_TOOL : state.state === "offline" ? OFFLINE : SIGNED_OUT);
    if (state.problem !== null) stop(state.problem);
    if (state.repo === null) stop(NOT_ON_GITHUB);
    const found = state.repo!;
    if (found.name !== repo || (isPrivate !== null && found.isPrivate !== isPrivate)) stop(CHANGED);
    return { project, state, repo: found, branch: state.branch!, local: state.commit!, commit };
  }

  const send: Github["send"] = (repo, isPrivate, commit) =>
    act(async () => {
      const { project, state, branch, local } = await shown(repo, isPrivate, commit);
      if (local !== commit) stop(CHANGED);
      if (state.relation === "same") stop("GitHub has all of it already");
      if (state.relation === "behind" || state.relation === "diverged") stop(NEWER);
      await withClean(project.dir, async (dir) => {
        const remote = await lookAt(dir, repo, branch, commit);
        refuseSecrets(dir, remote === null ? [commit] : [commit, `^${remote}`]);
        await push(dir, repo, commit, branch);
      });
      sent({ action: "send", repo, commit, project: project.name });
      return { ok: true, url: `${WEB}${repo}` };
    });

  const publish: Github["publish"] = (name, isPrivate, commit) =>
    act(async () => {
      const project = currentProject();
      const who = await account();
      if (who.state !== "ready")
        stop(who.state === "no_tool" ? NO_TOOL : who.state === "offline" ? OFFLINE : SIGNED_OUT);
      if (!REPO_NAME.test(name)) stop("a name can have letters, numbers, dots, dashes and underlines");
      const target = readTarget(repoOf(project.dir));
      if (!target.ok) return stop(target.reason);
      if (target.tip !== commit) stop(CHANGED);
      const origin = originOf(project.dir);
      if (origin.name !== null) stop("this project is on GitHub already");
      if (origin.isOther)
        stop('this project already has an "origin" that is not on GitHub; the app leaves it alone');
      const full = `${who.login}/${name}`;
      await withClean(project.dir, async (dir) => {
        // Looked at before anything is made on GitHub. All of the history goes.
        refuseSecrets(dir, [commit]);
        await api([
          ...["-X", "POST", "user/repos", "-f", `name=${name}`],
          ...["-F", `private=${isPrivate}`, "--jq", ".full_name"],
        ]);
        // Noted in the project now, so that Send can finish it if the upload fails.
        run(project.dir, ["remote", "add", "origin", `${WEB}${full}.git`]);
        await push(dir, full, commit, target.branch);
      });
      sent({ action: "publish", repo: full, commit, isPrivate, project: project.name });
      return { ok: true, url: `${WEB}${full}` };
    });

  const getNewer: Github["getNewer"] = (repo, commit) =>
    act(async () => {
      const { project, state, branch, local } = await shown(repo, null, commit);
      if (local !== commit) stop(CHANGED);
      if (state.relation === "diverged") {
        stop(
          `this computer and GitHub both have work the other does not; join them with git in a terminal (git pull)`,
        );
      }
      if (state.relation !== "behind") stop("GitHub has nothing newer");
      const planRepo = repoOf(project.dir);
      let tip = "";
      await withClean(project.dir, async (dir) => {
        tip = (await lookAt(dir, repo, branch, commit)) ?? stop(CHANGED);
        // As a file, so that the project's git takes the commits in without talking to anybody.
        const bundle = join(dir, "newer.bundle");
        run(dir, ["bundle", "create", "-q", bundle, "refs/heads/incoming", `^${commit}`]);
        run(project.dir, ["bundle", "unbundle", bundle]);
      });
      // Only a plain fast-forward: nothing of this computer is rewritten or joined.
      if (!succeeds(project.dir, ["merge-base", "--is-ancestor", commit, tip])) stop(CHANGED);
      const where = whereIs(planRepo, branch);
      if (!where.ok) return stop(where.reason);
      const changes = fileChanges(planRepo, commit, tip);
      const problem = where.inProject ? projectProblem(planRepo, changes) : null;
      if (problem !== null) stop(problem);
      if (readBranch(planRepo, branch)?.commit !== commit) stop(CHANGED);
      const move = { branch, from: commit, to: tip, inProject: where.inProject };
      const moved = moveMain(planRepo, move, changes, "get newer work from GitHub");
      if (!moved.moved) return stop(moved.reason);
      sent({ action: "get", repo, commit: tip, project: project.name });
      return { ok: true, url: `${WEB}${repo}` };
    });

  const openUrl = (planId: string, commit: string): string | null => {
    const found = listEvents(db, { type: "github_sent", limit: 10_000 }).findLast(
      ({ payload }) => payload.planId === planId && payload.commit === commit,
    );
    return typeof found?.payload.url === "string" ? found.payload.url : null;
  };

  // What the pull request of a finished plan would hold. Throws Stopped when there can be none.
  async function planned(planId: string) {
    const plan = getPlan(db, planId);
    if (plan?.status !== "approved") return stop("there is no finished plan of this kind");
    if (planEnd(db, planId)?.kind === "dropped") stop("this plan was dropped");
    const tasks = listPlanTasks(db, planId);
    const collected = planCollected(db, planId);
    if (collected === null || tasks.some((t) => t.status !== "done" && t.status !== "cancelled")) {
      return stop("the plan is not finished yet");
    }
    const who = await account();
    if (who.state !== "ready")
      stop(who.state === "no_tool" ? NO_TOOL : who.state === "offline" ? OFFLINE : SIGNED_OUT);
    const origin = originOf(plan.projectDir).name;
    if (origin === null) return stop(`${NOT_ON_GITHUB}; put it there first`);
    const target = readTarget(repoOf(plan.projectDir));
    if (!target.ok) return stop(target.reason);
    const repo = await repoInfo(origin);
    const title = plainText(plan.goal, 100).replace(/\s+/g, " ").trim() || "Finished plan";
    const steps = tasks
      .filter((task) => task.status === "done")
      .slice(0, MAX_STEPS)
      .map((task) => `- ${plainText(task.goal, 150).replace(/\s+/g, " ")}`);
    const body = [`Steps:`, ...steps, "", "Made with Xilus."].join("\n").slice(0, MAX_BODY);
    return { plan, collected, repo, base: target.branch, localTip: target.tip, title, body };
  }

  async function preview(planId: string) {
    try {
      const { collected, repo, base: baseBranch, title, body } = await planned(planId);
      const { branch, commit } = collected;
      const url = openUrl(planId, commit);
      return {
        ok: true as const,
        preview: { repo, base: baseBranch, branch, commit, title, body, url },
      };
    } catch (err) {
      const reason = err instanceof Stopped ? err.message : `that did not work: ${shortReason(err)}`;
      return { ok: false as const, reason };
    }
  }

  const openPullRequest: Github["openPullRequest"] = (planId, repoName, isPrivate, commit) =>
    act(async () => {
      const { plan, collected, repo, base: baseBranch, localTip, title, body } = await planned(planId);
      if (repo.name !== repoName || repo.isPrivate !== isPrivate || collected.commit !== commit)
        stop(CHANGED);
      const already = openUrl(planId, commit);
      if (already !== null) return { ok: true, url: already };
      if (holdsKey(title) || holdsKey(body)) stop("not sent: its text seems to hold a real key or password");
      const { branch } = collected;
      await withClean(plan.projectDir, async (dir) => {
        const remote = await lookAt(dir, repo.name, baseBranch, localTip);
        if (remote === null) stop(`GitHub has no ${baseBranch} branch yet; send the project there first`);
        refuseSecrets(dir, [commit, `^${remote!}`]);
        if (count(dir, [commit, `^${remote!}`]) === 0)
          stop(`GitHub's ${baseBranch} has all of this plan already`);
        await push(dir, repo.name, commit, branch);
      });
      const [owner] = repo.name.split("/");
      const isUrl = (url: string) => url.startsWith(`${WEB}${repo.name}/pull/`) && /\/\d+$/.test(url);
      let url: string;
      try {
        url = await api([
          ...["-X", "POST", `repos/${repo.name}/pulls`, "-f", `title=${title}`, "-f", `head=${branch}`],
          ...["-f", `base=${baseBranch}`, "-f", `body=${body}`, "--jq", ".html_url"],
        ]);
      } catch (err) {
        // There can be one for this branch already.
        url = await api([`repos/${repo.name}/pulls?head=${owner}:${branch}`, "--jq", '.[0].html_url // ""']);
        if (!isUrl(url)) throw err;
      }
      if (!isUrl(url)) stop("GitHub did not give a link to the pull request; look on GitHub");
      sent({
        action: "pull_request",
        repo: repo.name,
        commit,
        planId,
        url,
        project: basename(plan.projectDir),
      });
      return { ok: true, url };
    });

  return {
    account,
    state: () => stateOf(currentProject()),
    ...{ publish, send, getNewer, preview, openPullRequest },
    async stopRunning() {
      closing.abort();
      await busy;
    },
  };
}
