/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by these tests */
// Collecting approved work on the plan's branch, in throwaway git repositories. Most tasks here are
// made ready for approval directly, without any agent; the rest uses the fake one (fake-claude.mjs).
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readyRegistry } from "../agents/test-helpers.ts";
import { git } from "../gate/test-helpers.ts";
import { openDatabase, type Database } from "../storage/db.ts";
import { listEvents, saveEvent, type EventType } from "../storage/events.ts";
import { closeProposedPlan, createPlan, markPlanProposed } from "../storage/plans.ts";
import {
  changeTaskStatus,
  getTask,
  insertTask,
  latestBlockedReason,
  latestSubmission,
  planCollected,
  recordApproval,
  recordTaskStarted,
  setTaskWorkspace,
} from "../storage/tasks.ts";
import { gitVersionProblem, planBranch } from "./plan-branch.ts";
import { blockTasksFromLastRun, createTaskRunner, type TaskRunner } from "./task-runner.ts";
import { removeFolder } from "../remove-folder.ts";

// The real spawnSync, but a test can make `git version` print something else.
const fakeVersion = vi.hoisted(() => ({ text: "" }));
vi.mock("node:child_process", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:child_process")>();
  const spawnSync = (command: string, args: string[], options: object) =>
    fakeVersion.text !== "" && args.at(-1) === "version"
      ? { status: 0, stdout: fakeVersion.text, stderr: "" }
      : real.spawnSync(command, args, options);
  return { ...real, spawnSync };
});

const agents = await readyRegistry();
const fixtures = join(import.meta.dirname, "..", "runner", "fixtures");
const WAIT = { timeout: 20_000 };
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

type Files = Record<string, string>;
let dir: string;
let repo: string;
let root: string;
let db: Database;
let runners: TaskRunner[];

function write(folder: string, files: Files) {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    writeFileSync(join(folder, name), text);
  }
}
function commitAll(folder: string, files: Files): string {
  write(folder, files);
  git(folder, "add", "--all");
  git(folder, "commit", "-q", "-m", "x");
  return git(folder, "rev-parse", "HEAD");
}

// Only in git, not on disk: Windows cannot hold "src" and "SRC" side by side, but a branch can.
function commitInGit(folder: string, files: Files): string {
  git(folder, "read-tree", "HEAD");
  for (const [name, text] of Object.entries(files)) {
    writeFileSync(join(dir, "content.tmp"), text);
    const blob = git(folder, "hash-object", "-w", "--no-filters", join(dir, "content.tmp"));
    const entry = `100644,${blob},${name}`;
    git(folder, "-c", "core.ignorecase=false", "update-index", "--add", "--cacheinfo", entry);
  }
  git(folder, "-c", "core.ignorecase=false", "commit", "-q", "-m", "x");
  return git(folder, "rev-parse", "HEAD");
}

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "collect-work-")));
  repo = join(dir, "repo");
  root = join(dir, "data", "worktrees");
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "core.autocrlf", "false"); // Git for Windows would change the files
  commitAll(repo, { "readme.txt": "hello\n", "src/old.txt": "old\n" });
  db = openDatabase(":memory:");
  runners = [];
  fakeVersion.text = "";
});
afterEach(async () => {
  for (const runner of runners) await runner.stopRunning();
  db.close();
  removeFolder(dir);
});

// `writes` says what the fake builder does for a task with that goal.
function makeRunner(writes: Record<string, Files> = {}, database = db): TaskRunner {
  const actions = Object.entries(writes).map(([match, files]) => ({ match, write: files }));
  writeFileSync(join(dir, "actions.json"), JSON.stringify(actions));
  const fake = [join(fixtures, "fake-claude.mjs"), "--fixture", join(fixtures, "builder.jsonl")];
  const runner = createTaskRunner(database, {
    worktreesRoot: root,
    agents,
    command: process.execPath,
    extras: { prefixArgs: [...fake, "--actions", join(dir, "actions.json")] },
    emptyHooksDir: join(dir, "no-hooks"),
    shadow: { command: join(dir, "no-shadow-agent"), extras: {} },
    agentsAtOnce: { setting: 3 }, // never what this computer is big enough for
  });
  runners.push(runner);
  return runner;
}

function newPlan(goal = "g"): string {
  const { id } = createPlan(db, { goal, projectDir: repo, model: "opus" });
  markPlanProposed(db, id, []);
  closeProposedPlan(db, id, 1, "approved");
  return id;
}
function newTask(
  planId: string,
  goal: string,
  dependencies: string[] = [],
  allowedFiles = [`src/${goal}.txt`],
) {
  const task = { goal, allowedFiles, acceptanceTest: "t", dependencies, assignedAgent: "claude-haiku" };
  return insertTask(db, task, null, { planId }).id;
}

const tip = (planId: string) => git(repo, "rev-parse", `plan/${planId}`);
const branches = () => git(repo, "for-each-ref", "--format=%(refname) %(objectname)", "refs/heads");
const show = (planId: string, file: string) => git(repo, "show", `plan/${planId}:${file}`);
const status = (id: string) => getTask(db, id)?.status;
const events = (id: string, type: EventType) => listEvents(db, { taskId: id }).filter((e) => e.type === type);
const submittedOf = (id: string) => latestSubmission(db, id)!;
const refusal = (reason: RegExp) => ({ ok: false, kind: "refused", reason: expect.stringMatching(reason) });
const approve = (runner: TaskRunner, id: string) => runner.approve(id, submittedOf(id).commit);

// Handed in and passed, as the log shows it when all checks are over.
function pass(id: string, commit: string) {
  saveEvent(db, { type: "gate_result", taskId: id, payload: { passed: true, commit } });
  saveEvent(db, { type: "review_result", taskId: id, payload: { passed: true, verdict: "pass", commit } });
}

// A task that waits for approval, with a real branch and worktree. Starts at the project's HEAD.
// Without a commit on disk its folder stays empty.
function finished(
  planId: string,
  goal: string,
  files: Files = { [`src/${goal}.txt`]: `${goal}\n` },
  onDisk = true,
) {
  const id = newTask(planId, goal);
  const base = git(repo, "rev-parse", "HEAD");
  const branch = `task/${id}`;
  const worktreePath = join(root, id);
  git(
    repo,
    "worktree",
    "add",
    "-q",
    onDisk ? "--checkout" : "--no-checkout",
    "-b",
    branch,
    worktreePath,
    base,
  );
  const commit = onDisk ? commitAll(worktreePath, files) : commitInGit(worktreePath, files);
  changeTaskStatus(db, id, "claimed");
  setTaskWorkspace(db, id, { branch, worktreePath });
  recordTaskStarted(db, id, { baseCommit: base, gitLink: "g" });
  changeTaskStatus(db, id, "review", { details: { commit } });
  pass(id, commit);
  return id;
}

// Everything of the user's project that collecting must not touch, byte for byte.
function project(): Map<string, string> {
  const found = new Map<string, string>();
  const read = (path: string) => found.set(path, readFileSync(join(repo, path)).toString("base64"));
  const walk = (folder: string) => {
    for (const entry of readdirSync(join(repo, folder), { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (path === ".git") continue;
      if (entry.isDirectory()) walk(path);
      else read(path);
    }
  };
  walk(".");
  for (const name of ["HEAD", "index", "config", "refs/heads/main"]) read(join(".git", name));
  return found;
}

describe("collecting approved work", () => {
  it.each(["main", "other"])(
    "with %s checked out and uncommitted changes, only the plan's branch changes",
    (on) => {
      const planId = newPlan();
      if (on === "other") git(repo, "switch", "-q", "-c", "other");
      const id = finished(planId, "alpha");
      write(repo, { "readme.txt": "staged\n", "src/alpha.txt": "the user's own\n" });
      git(repo, "add", "readme.txt");
      write(repo, { "readme.txt": "not staged\n", "loose.txt": "new\n" });
      const before = project();
      const others = branches();
      const base = git(repo, "rev-parse", "HEAD");
      const { commit } = submittedOf(id);

      const result = approve(makeRunner(), id);
      const mergeCommit = tip(planId);
      expect(result).toEqual({ ok: true, branch: `plan/${planId}`, mergeCommit, folderLeftBehind: false });
      expect(project()).toEqual(before);
      expect(branches().replace(`refs/heads/plan/${planId} ${mergeCommit}\n`, "")).toBe(others);

      expect(git(repo, "log", "-1", "--format=%P", mergeCommit)).toBe(`${base} ${commit}`);
      const app = "Agent Control Room <app@agent-control-room.invalid>";
      expect(git(repo, "log", "-1", "--format=%an <%ae>|%cn <%ce>", mergeCommit)).toBe(`${app}|${app}`);
      expect(git(repo, "log", "-1", "--format=%s", mergeCommit)).toBe(`Collect task ${id}`);
      expect(git(repo, "log", "-1", "--format=%B", mergeCommit)).not.toContain("alpha");
      expect(git(repo, "diff", "--name-only", base, mergeCommit)).toBe("src/alpha.txt");
      expect(show(planId, "src/alpha.txt")).toBe("alpha");

      expect(status(id)).toBe("done");
      expect(events(id, "merged").map((e) => e.payload)).toEqual([
        {
          commit,
          mergeCommit,
          into: `plan/${planId}`,
          baseCommit: base,
          from: "review",
          to: "done",
          reason: null,
        },
      ]);
      expect(planCollected(db, planId)).toEqual({
        branch: `plan/${planId}`,
        commit: mergeCommit,
        tasks: [id],
      });
      // The folder is gone, the branch stays.
      expect(existsSync(join(root, id))).toBe(false);
      expect(git(repo, "worktree", "list")).not.toContain(id);
      expect(git(repo, "rev-parse", `task/${id}`)).toBe(commit);
    },
  );

  it("two tasks in a row, also when the project's HEAD moved on in between", () => {
    const planId = newPlan();
    const alpha = finished(planId, "alpha");
    const newer = commitAll(repo, { "user.txt": "by the user\n", "src/old.txt": "newer\n" });
    const bravo = finished(planId, "bravo");
    expect(submittedOf(bravo).baseCommit).toBe(newer);
    const runner = makeRunner();
    expect(approve(runner, alpha).ok).toBe(true);
    const first = tip(planId);
    expect(git(repo, "ls-tree", "-r", "--name-only", first)).not.toContain("user.txt");
    expect(approve(runner, bravo).ok).toBe(true);

    expect(git(repo, "log", "-1", "--format=%P", tip(planId))).toBe(`${first} ${submittedOf(bravo).commit}`);
    const changed = git(repo, "diff", "--name-only", first, tip(planId)).split("\n");
    expect(changed).toEqual(["src/bravo.txt", "src/old.txt", "user.txt"]);
    expect(show(planId, "src/alpha.txt")).toBe("alpha");
    expect(show(planId, "src/old.txt")).toBe("newer");
    expect(planCollected(db, planId)?.tasks).toEqual([alpha, bravo]);
  });

  it("a moved file is collected as it is, and nothing else moves along with it", () => {
    const planId = newPlan();
    // Git would guess from this that the whole folder was renamed, and move bravo's new file too.
    const alpha = finished(planId, "alpha");
    const folder = join(root, alpha);
    git(folder, "mv", "src/old.txt", "new.txt");
    git(folder, "mv", "src/alpha.txt", "alpha.txt");
    git(folder, "commit", "-q", "--amend", "--no-edit");
    const commit = git(folder, "rev-parse", "HEAD");
    saveEvent(db, { type: "task_submitted", taskId: alpha, payload: { commit } });
    pass(alpha, commit);
    const bravo = finished(planId, "bravo");
    const runner = makeRunner();
    expect(approve(runner, alpha).ok).toBe(true);
    expect(approve(runner, bravo)).toMatchObject({ ok: true });
    const files = git(repo, "ls-tree", "-r", "--name-only", tip(planId)).split("\n");
    expect(files).toEqual(["alpha.txt", "new.txt", "readme.txt", "src/bravo.txt"]);
  });

  it("a dependent task starts by itself after the merge, on top of the earlier work", async () => {
    const planId = newPlan();
    const alpha = newTask(planId, "alpha");
    const bravo = newTask(planId, "bravo", [alpha]);
    const runner = makeRunner({ bravo: { "src/bravo.txt": "b\n" }, alpha: { "src/alpha.txt": "a\n" } });
    runner.start(planId);
    await expect.poll(() => status(alpha), WAIT).toBe("review");
    pass(alpha, submittedOf(alpha).commit);
    await expect.poll(() => approve(runner, alpha).ok, WAIT).toBe(true);
    commitAll(repo, { "later.txt": "x\n" }); // the project's HEAD does not count any more

    await expect.poll(() => status(bravo), WAIT).toBe("review");
    const { baseCommit, commit } = submittedOf(bravo);
    expect(baseCommit).toBe(tip(planId));
    expect(git(repo, "show", `${commit}:src/alpha.txt`)).toBe("a");
    expect(git(repo, "diff", "--name-only", `${baseCommit}...${commit}`)).toBe("src/bravo.txt");
    pass(bravo, commit);
    await expect.poll(() => approve(runner, bravo).ok, WAIT).toBe(true);
    expect(git(repo, "diff", "--name-only", "main~1", tip(planId))).toBe("src/alpha.txt\nsrc/bravo.txt");
  });
});

// Changes the finished work of a task: `change` runs in its folder, and the result is handed in anew.
function rework(id: string, change: (folder: string) => void) {
  const folder = join(root, id);
  change(folder);
  git(folder, "add", "--all");
  git(folder, "commit", "-q", "--amend", "--no-edit");
  const commit = git(folder, "rev-parse", "HEAD");
  saveEvent(db, { type: "task_submitted", taskId: id, payload: { commit } });
  pass(id, commit);
}

describe("changes that are easy to lose", () => {
  // The project was at H1 when alpha started. Then the user rewrote H1, and bravo started there.
  function rewritten(files: Files, change: (folder: string) => void) {
    const planId = newPlan();
    commitAll(repo, files);
    const alpha = finished(planId, "alpha");
    git(repo, "commit", "-q", "--amend", "-m", "other words");
    const bravo = finished(planId, "bravo");
    rework(bravo, change);
    const runner = makeRunner();
    expect(approve(runner, alpha).ok).toBe(true);
    return { planId, bravo, runner };
  }

  it.each([
    ["a deletion", { "generated.txt": "x\n" }, (f: string) => rmSync(join(f, "generated.txt")), "generated"],
    ["an edit", { "src/old.txt": "new\n" }, (f: string) => write(f, { "src/old.txt": "old\n" }), "old"],
  ])("%s that restores what a rewritten commit changed is a conflict", (_name, files, change, name) => {
    const { bravo, runner } = rewritten(files as Files, change);
    const refs = branches();
    const result = approve(runner, bravo);
    expect(result).toEqual(refusal(/both changed .*; press Try again/));
    expect(result).toMatchObject({ reason: expect.stringContaining(`${name}.txt`) });
    expect(branches()).toBe(refs);
    expect(status(bravo)).toBe("blocked");
  });

  it("work that only takes back a newer project commit is collected, and reaches main later", () => {
    const planId = newPlan();
    const alpha = finished(planId, "alpha");
    commitAll(repo, { "src/old.txt": "newer\n" });
    const bravo = finished(planId, "bravo");
    rework(bravo, (folder) => {
      rmSync(join(folder, "src/bravo.txt"));
      write(folder, { "src/old.txt": "old\n" });
    });
    const runner = makeRunner();
    expect(approve(runner, alpha).ok).toBe(true);
    expect(approve(runner, bravo)).toMatchObject({ ok: true });
    expect(show(planId, "src/old.txt")).toBe("old");
    git(repo, "merge", "-q", "--no-edit", `plan/${planId}`);
    expect(readFileSync(join(repo, "src/old.txt"), "utf8")).toBe("old\n");
  });

  it("deleted files and changed modes are collected", () => {
    const planId = newPlan();
    const alpha = finished(planId, "alpha");
    const bravo = finished(planId, "bravo");
    rework(bravo, (folder) => {
      rmSync(join(folder, "src/old.txt"));
      git(folder, "update-index", "--chmod=+x", "readme.txt");
      chmodSync(join(folder, "readme.txt"), 0o755);
    });
    const runner = makeRunner();
    expect(approve(runner, alpha).ok).toBe(true);
    expect(approve(runner, bravo)).toMatchObject({ ok: true });
    const files = git(repo, "ls-tree", "-r", "--format=%(objectmode) %(path)", tip(planId)).split("\n");
    expect(files).toEqual(["100755 readme.txt", "100644 src/alpha.txt", "100644 src/bravo.txt"]);
  });

  it("a replaced object does not change what is collected", () => {
    const planId = newPlan();
    const id = finished(planId, "alpha");
    const fake = commitAll(repo, { "src/alpha.txt": "not approved\n" });
    git(repo, "replace", submittedOf(id).commit, fake);
    const result = approve(makeRunner(), id);
    git(repo, "replace", "-d", submittedOf(id).commit);
    expect(result).toMatchObject({ ok: true });
    expect(show(planId, "src/alpha.txt")).toBe("alpha");
    expect(git(repo, "log", "--format=%H", tip(planId))).not.toContain(fake);
  });
});

describe("work that does not fit", () => {
  // The user changed files of the first task in the project before the second one started.
  function clash(userFiles: Files, onDisk = true) {
    const planId = newPlan();
    const alpha = finished(planId, "alpha", {
      "src/alpha.txt": "alpha\n",
      ...Object.fromEntries(["w", "x", "y", "z"].map((n) => [`src/${n}.txt`, "a\n"])),
    });
    if (onDisk) commitAll(repo, userFiles);
    else commitInGit(repo, userFiles);
    const bravo = finished(planId, "bravo", undefined, onDisk);
    const runner = makeRunner({ bravo: { "src/bravo.txt": "again\n" } });
    expect(approve(runner, alpha).ok).toBe(true);
    return { planId, bravo, runner };
  }

  it("blocks the task and leaves the branch alone; Try again builds it on top of the plan", async () => {
    const all = ["alpha", "w", "x", "y", "z"].map((n) => [`src/${n}.txt`, "user\n"]);
    const { planId, bravo, runner } = clash(Object.fromEntries(all) as Files);
    const [before, refs] = [project(), branches()];
    const reason = /both changed src\/alpha\.txt, src\/w\.txt, src\/x\.txt and 2 more; press Try again/;
    expect(approve(runner, bravo)).toEqual(refusal(reason));
    expect(branches()).toBe(refs);
    expect(project()).toEqual(before);
    expect(status(bravo)).toBe("blocked");
    expect(latestBlockedReason(db, bravo)).toMatch(reason);
    expect(events(bravo, "merged")).toEqual([]);

    expect(runner.retry(bravo)).toEqual({ ok: true, queued: false });
    await expect.poll(() => status(bravo), WAIT).toBe("review");
    expect(submittedOf(bravo).baseCommit).toBe(tip(planId));
    pass(bravo, submittedOf(bravo).commit);
    await expect.poll(() => approve(runner, bravo).ok, WAIT).toBe(true);
    expect(show(planId, "src/alpha.txt")).toBe("alpha");
    expect(show(planId, "src/bravo.txt")).toBe("again");
    // Both tries had a folder.
    expect(readdirSync(root)).toEqual([]);
  });

  it.each([
    ["the same change on both sides", { "src/alpha.txt": "alpha\n" }],
    ["names that differ only in case", { "SRC/Alpha.txt": "user\n" }],
    ["folders that differ only in case", { "SRC/other.txt": "user\n" }],
    ["a file where the other side has a folder in another case", { SRC: "user\n" }],
    ["a folder where the other side has a file", { "src/alpha.txt/inner.txt": "user\n" }],
  ])("%s is a conflict too", (_name, files) => {
    const { bravo, runner } = clash(files, false);
    const refs = branches();
    expect(approve(runner, bravo)).toEqual(refusal(/both changed src/i));
    expect(status(bravo)).toBe("blocked");
    expect(branches()).toBe(refs);
  });

  it("work whose history splits in more than one place is refused in the same way", () => {
    const planId = newPlan();
    const base = git(repo, "rev-parse", "HEAD");
    const one = commitAll(repo, { "one.txt": "1\n" });
    git(repo, "reset", "-q", "--hard", base);
    const two = commitAll(repo, { "two.txt": "2\n" });
    const startAt = (first: string, second: string, goal: string) => {
      git(repo, "reset", "-q", "--hard", first);
      git(repo, "merge", "-q", "--no-edit", second);
      return finished(planId, goal);
    };
    const [alpha, bravo] = [startAt(one, two, "alpha"), startAt(two, one, "bravo")];
    const runner = makeRunner();
    expect(approve(runner, alpha).ok).toBe(true);
    expect(approve(runner, bravo)).toEqual(refusal(/no single commit where they split/));
  });

  it("work with another history is refused in the same way", () => {
    const planId = newPlan();
    const alpha = finished(planId, "alpha");
    git(repo, "switch", "-q", "--orphan", "fresh");
    commitAll(repo, { "other.txt": "x\n" });
    const bravo = finished(planId, "bravo");
    const runner = makeRunner();
    approve(runner, alpha);
    expect(approve(runner, bravo)).toEqual(refusal(/no single commit where they split/));
    expect(status(bravo)).toBe("blocked");
  });
});

it("nothing the repository names is run, and its settings do not change the result", () => {
  const planId = newPlan();
  const alpha = finished(planId, "alpha");
  commitAll(repo, { "src/alpha.txt": "user\n" });
  const bravo = finished(planId, "bravo");
  const later = finished(newPlan(), "alpha");
  const marker = join(dir, "it-ran");
  const evil = join(dir, "evil.sh");
  writeFileSync(evil, `#!/bin/sh\necho "$0 $*" >> "${marker}"\nexit 0\n`);
  chmodSync(evil, 0o755);
  const hooks = join(repo, ".git", "hooks");
  mkdirSync(hooks, { recursive: true });
  for (const hook of ["reference-transaction", "post-commit", "pre-merge-commit", "commit-msg"]) {
    writeFileSync(join(hooks, hook), `#!/bin/sh\necho ${hook} >> "${marker}"\n`);
    chmodSync(join(hooks, hook), 0o755);
  }
  const settings = {
    "merge.evil.driver": `${evil} %O %A %B`,
    "merge.text.driver": `${evil} %O %A %B`,
    "merge.default": "evil",
    "merge.renormalize": "true",
    "filter.evil.clean": evil,
    "filter.evil.smudge": evil,
    "filter.evil.process": evil,
    "diff.evil.textconv": evil,
    "diff.evil.command": evil,
    "diff.external": evil,
    "commit.gpgSign": "true",
    "gpg.program": evil,
    "core.fsmonitor": evil,
    "core.hooksPath": hooks,
    "core.pager": evil,
    "core.editor": evil,
    "user.name": "Somebody",
    "author.name": "Somebody",
    "diff.renames": "copies",
    "diff.noprefix": "true",
    "i18n.commitEncoding": "latin1",
  };
  for (const [name, value] of Object.entries(settings)) git(repo, "config", name, value);
  const attributes = "* merge=evil filter=evil diff=evil text eol=crlf\n";
  writeFileSync(join(repo, ".gitattributes"), attributes);
  appendFileSync(join(repo, ".git", "info", "attributes"), attributes);
  vi.stubEnv("GIT_AUTHOR_NAME", "Somebody");
  vi.stubEnv("GIT_EXTERNAL_DIFF", evil);
  try {
    const before = project();
    const runner = makeRunner();
    expect(approve(runner, alpha).ok).toBe(true);
    // A file that both sides changed is what would reach a merge driver.
    expect(approve(runner, bravo)).toEqual(refusal(/both changed src\/alpha\.txt/));
    expect(approve(runner, later).ok).toBe(true);
    expect(existsSync(marker) ? readFileSync(marker, "utf8") : "").toBe("");
    expect(project()).toEqual(before);
  } finally {
    vi.unstubAllEnvs();
  }
  const raw = git(repo, "cat-file", "commit", tip(planId));
  expect(raw).toMatch(/^author Agent Control Room </m);
  expect(raw).not.toMatch(/^(?:gpgsig|encoding)/m);
  expect(show(planId, "src/alpha.txt")).toBe("alpha");
});

describe("only once", () => {
  it("a second press and every other action on a done task are refused and change nothing", async () => {
    const planId = newPlan();
    const id = finished(planId, "alpha");
    const { commit } = submittedOf(id);
    const runner = makeRunner();
    expect([runner.approve(id, commit).ok, runner.approve(id, commit).ok]).toEqual([true, false]);
    const before = [branches(), listEvents(db, { taskId: id })];
    const already = refusal(/is done; its work is already approved and collected/);
    expect(runner.approve(id, commit)).toEqual(already);
    expect(runner.sendBack(id, commit, "x")).toEqual(already);
    for (const result of [runner.check(id), runner.stop(id), runner.retry(id), await runner.cancel(id)]) {
      expect(result).toEqual(refusal(/the task is done; /));
    }
    expect(runner.reviewState(getTask(db, id)!)).toBeNull();
    expect([branches(), listEvents(db, { taskId: id })]).toEqual(before);
    expect(events(id, "task_approved")).toHaveLength(1);
  });

  it("a task's branch that moved after the checks is not collected", () => {
    const id = finished(newPlan(), "alpha");
    const { commit } = submittedOf(id);
    commitAll(join(root, id), { "src/alpha.txt": "sneaky\n" });
    const refs = branches();
    expect(makeRunner().approve(id, commit)).toEqual(refusal(/branch was changed by something else/));
    expect(branches()).toBe(refs);
  });

  it("work approved earlier but not collected is collected by pressing approve again", () => {
    const planId = newPlan();
    const id = finished(planId, "alpha");
    recordApproval(db, id, submittedOf(id));
    blockTasksFromLastRun(db, root);
    const runner = makeRunner();
    // Starting the app only makes up for lost events; it merges nothing by itself.
    expect(runner.finishCollecting()).toEqual([]);
    expect(runner.reviewState(getTask(db, id)!)).toBe("approved");
    expect(approve(runner, id).ok).toBe(true);
    expect(status(id)).toBe("done");
    expect(events(id, "task_approved")).toHaveLength(1);
  });
});

describe("a merge without its event", () => {
  it("if the event cannot be saved, the branch goes back and approving again works", () => {
    const planId = newPlan();
    const [alpha, bravo] = [finished(planId, "alpha"), finished(planId, "bravo")];
    const runner = makeRunner();
    for (const id of [alpha, bravo]) {
      const refs = branches();
      db.exec(`CREATE TEMP TRIGGER full BEFORE INSERT ON events WHEN NEW.type = 'merged'
               BEGIN SELECT RAISE(ABORT, 'disk full'); END`);
      expect(approve(runner, id)).toEqual(refusal(/could not be collected: disk full/));
      expect(branches()).toBe(refs);
      expect(status(id)).toBe("review");
      expect(existsSync(join(root, id))).toBe(true);
      db.exec("DROP TRIGGER full");
      expect(approve(runner, id).ok).toBe(true);
      expect(events(id, "task_approved")).toHaveLength(1);
    }
  });

  // The app dies right after the branch moved: git has the merge, the database does not know it.
  function diedAfterMerge(before: string[] = []) {
    const planId = newPlan();
    const ids = [...before, "alpha"].map((goal) => finished(planId, goal));
    const id = ids.pop()!;
    const runner = makeRunner();
    for (const earlier of ids) expect(approve(runner, earlier).ok).toBe(true);
    recordApproval(db, id, submittedOf(id));
    const file = join(dir, "died.db");
    db.exec(`VACUUM INTO '${file.replaceAll("'", "''")}'`);
    expect(approve(runner, id).ok).toBe(true);
    db.close();
    db = openDatabase(file);
    expect(status(id)).toBe("review");
    return { planId, id };
  }

  it.each([[[]], [["bravo"]]])("after a crash the start of the app records it (before it: %j)", (before) => {
    const { planId, id } = diedAfterMerge(before);
    const refs = branches();
    blockTasksFromLastRun(db, root);
    const runner = makeRunner();
    expect(runner.finishCollecting()).toEqual([id]);
    expect(branches()).toBe(refs);
    expect(status(id)).toBe("done");
    expect(events(id, "merged")[0]!.payload).toMatchObject({
      ...{ commit: git(repo, "rev-parse", `task/${id}`), mergeCommit: tip(planId), into: `plan/${planId}` },
    });
    expect(existsSync(join(root, id))).toBe(false);
    expect(runner.finishCollecting()).toEqual([]);
    // The plan goes on from there.
    expect(approve(runner, finished(planId, "charlie")).ok).toBe(true);
    expect(planCollected(db, planId)?.tasks).toHaveLength(before.length + 2);
  });

  it("a folder left behind by a collected task is removed at the next start", () => {
    const id = finished(newPlan(), "alpha");
    const { commit, baseCommit } = submittedOf(id);
    changeTaskStatus(db, id, "done", { details: { commit, baseCommit } });
    expect(existsSync(join(root, id))).toBe(true);
    expect(makeRunner().finishCollecting()).toEqual([]);
    expect(existsSync(join(root, id))).toBe(false);
    expect(git(repo, "worktree", "list")).not.toContain(id);
  });

  it("pressing approve again records it too, without a second merge", () => {
    const { planId, id } = diedAfterMerge(["bravo"]);
    const merge = tip(planId);
    expect(approve(makeRunner(), id)).toMatchObject({ ok: true, mergeCommit: merge });
    expect(tip(planId)).toBe(merge);
    expect(events(id, "merged")).toHaveLength(1);
  });

  it("a commit that only looks like the merge is not trusted", () => {
    const { planId, id } = diedAfterMerge();
    const [base, commit] = git(repo, "log", "-1", "--format=%P", tip(planId)).split(" ") as [string, string];
    const sneaky = commitAll(join(dir, "repo"), { "sneaky.txt": "x\n" });
    const fake = git(repo, "commit-tree", `${sneaky}^{tree}`, "-p", base, "-p", commit, "-m", "x");
    git(repo, "update-ref", `refs/heads/plan/${planId}`, fake);
    const runner = makeRunner();
    expect(runner.finishCollecting()).toEqual([]);
    expect(approve(runner, id)).toEqual(refusal(/that this app did not make/));
    expect(tip(planId)).toBe(fake);
    expect(status(id)).toBe("review");
  });

  it("a project that is gone does not stop the app from starting", () => {
    const { id } = diedAfterMerge();
    rmSync(join(repo, ".git"), { recursive: true });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(makeRunner().finishCollecting()).toEqual([]);
    expect(log).toHaveBeenCalledOnce();
    log.mockRestore();
    expect(status(id)).toBe("review");
  });
});

describe("a plan's branch in an unknown state", () => {
  // One task is collected, one waits for approval.
  function halfDone() {
    const planId = newPlan();
    const [alpha, bravo] = [finished(planId, "alpha"), finished(planId, "bravo")];
    const runner = makeRunner({ charlie: { "src/charlie.txt": "c\n" } });
    expect(approve(runner, alpha).ok).toBe(true);
    return { planId, bravo, runner, ref: `refs/heads/plan/${planId}`, good: tip(planId) };
  }
  function refusedAndUnchanged(runner: TaskRunner, id: string, reason: RegExp) {
    const before = [branches(), listEvents(db, { taskId: id }), getTask(db, id)];
    const files = project();
    expect(approve(runner, id)).toEqual(refusal(reason));
    expect([branches(), listEvents(db, { taskId: id }), getTask(db, id)]).toEqual(before);
    expect(project()).toEqual(files);
  }

  it("moved: nothing is collected or started, until it is put back", async () => {
    const { planId, bravo, runner, ref, good } = halfDone();
    const charlie = newTask(planId, "charlie");
    git(repo, "update-ref", ref, git(repo, "commit-tree", `${good}^{tree}`, "-p", good, "-m", "x"));
    const reason = /was changed by something else; put it back at commit [0-9a-f]{40} to go on/;
    refusedAndUnchanged(runner, bravo, reason);
    expect(runner.start(planId)).toEqual(refusal(reason));
    changeTaskStatus(db, charlie, "claimed");
    changeTaskStatus(db, charlie, "blocked");
    expect(runner.retry(charlie)).toEqual(refusal(reason));
    expect(status(charlie)).toBe("blocked");
    git(repo, "update-ref", ref, good);
    expect(approve(runner, bravo).ok).toBe(true);
    expect(runner.retry(charlie)).toEqual({ ok: true, queued: false });
    await expect.poll(() => status(charlie), WAIT).toBe("review");
    expect(submittedOf(charlie).baseCommit).toBe(tip(planId));
  });

  it("moved while a task waits for its turn: the task is blocked with that reason", async () => {
    const { planId, runner, ref } = halfDone();
    const charlie = newTask(planId, "charlie");
    expect(runner.start(planId)).toMatchObject({ started: [charlie] });
    git(repo, "update-ref", ref, "main"); // its builder begins only after this
    await expect.poll(() => status(charlie), WAIT).toBe("blocked");
    expect(latestBlockedReason(db, charlie)).toMatch(/was changed by something else/);
  });

  it("deleted", () => {
    const { bravo, runner, ref } = halfDone();
    git(repo, "update-ref", "-d", ref);
    refusedAndUnchanged(runner, bravo, /was removed by something else/);
  });

  it("made by somebody else before the first merge", () => {
    const planId = newPlan();
    const id = finished(planId, "alpha");
    git(repo, "branch", `plan/${planId}`);
    refusedAndUnchanged(makeRunner(), id, /that this app did not make/);
    expect(makeRunner().start((newTask(planId, "bravo"), planId))).toEqual(refusal(/did not make/));
  });

  it("a link to another branch: that branch does not move", () => {
    const { bravo, runner, ref, good } = halfDone();
    git(repo, "branch", "victim", good);
    git(repo, "symbolic-ref", ref, "refs/heads/victim");
    refusedAndUnchanged(runner, bravo, /replaced by a link/);
  });

  it.each(["in the project", "in another worktree"])("checked out %s", (where) => {
    const { planId, bravo, runner } = halfDone();
    if (where === "in the project") git(repo, "switch", "-q", `plan/${planId}`);
    else git(repo, "worktree", "add", "-q", join(dir, "own"), `plan/${planId}`);
    refusedAndUnchanged(runner, bravo, /is checked out somewhere/);
  });

  it("a branch called plan is in the way", () => {
    const id = finished(newPlan(), "alpha");
    git(repo, "branch", "plan");
    refusedAndUnchanged(makeRunner(), id, /a branch called "plan"/);
  });

  it("a git that is too old is refused before anything is saved", () => {
    const id = finished(newPlan(), "alpha");
    fakeVersion.text = "git version 2.37.1.windows.1\n";
    refusedAndUnchanged(makeRunner(), id, /needs git 2\.38 or newer; this is 2\.37$/);
  });
});

it("knows which git versions can merge without a folder", () => {
  for (const good of ["2.38.0", "2.43.0.windows.1", "2.100.1 (Apple Git-1)", "3.0.0"]) {
    expect(gitVersionProblem(`git version ${good}\n`), good).toBeNull();
  }
  for (const old of ["git version 2.37.9", "git version 1.99.0", "", "something else"]) {
    expect(gitVersionProblem(old), old).toMatch(/needs git 2\.38/);
  }
});

it("a plan's branch name is made of a real plan id only", () => {
  expect(planBranch("0a1b2c3d-0000-4000-8000-000000000000")).toBe(
    "plan/0a1b2c3d-0000-4000-8000-000000000000",
  );
  const bad = ["", "x", "../main", "--all", "0A1B2C3D-0000-4000-8000-000000000000", `${"0".repeat(36)}`];
  for (const id of [...bad, "0a1b2c3d-0000-4000-8000-000000000000\n"]) expect(() => planBranch(id)).toThrow();
});

describe("files of collected work", () => {
  it("stay locked for tasks of other plans, not for their own plan", async () => {
    const one = newPlan("Build the\nlogin page");
    const alpha = finished(one, "alpha");
    const two = newPlan();
    const other = newTask(two, "bravo", [], ["src/alpha.txt"]);
    const free = newTask(two, "charlie");
    const runner = makeRunner({ bravo: { "src/alpha.txt": "b\n" }, charlie: { "src/charlie.txt": "c\n" } });
    expect(approve(runner, alpha).ok).toBe(true);
    const why =
      'finished work of another plan ("Build the login page") changes the same files and is not in the main branch yet';
    expect(runner.start(two)).toEqual({ ok: true, started: [free], queued: [other], waitsFor: why });
    await expect.poll(() => status(free), WAIT).toBe("review");
    // Another plan's collected work is not in there.
    expect(submittedOf(free).baseCommit).toBe(git(repo, "rev-parse", "main"));
    expect(runner.startReady()).toEqual([]);
    expect(runner.start(two)).toMatchObject({ ok: false, reason: expect.stringContaining(why) });
    expect(status(other)).toBe("todo");

    // The same for a retry and for a check again of work that was blocked.
    const late = newTask(two, "delta", [], ["src/alpha.txt"]);
    changeTaskStatus(db, late, "claimed");
    changeTaskStatus(db, late, "blocked");
    expect(runner.retry(late)).toEqual({ ok: true, queued: true, waitsFor: why });
    expect(status(late)).toBe("blocked");

    const own = newTask(one, "echo", [], ["src/alpha.txt"]);
    expect(runner.start(one)).toEqual({ ok: true, started: [own], queued: [] });
  });
});
