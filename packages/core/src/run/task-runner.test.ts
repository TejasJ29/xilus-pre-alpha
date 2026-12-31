/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by these tests */
// Everything here uses the fake builder (fake-claude.mjs) and throwaway git repositories.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readyRegistry } from "../agents/test-helpers.ts";
import { git, replaceGitFile } from "../gate/test-helpers.ts";
import { killTree } from "../process-tree.ts";
import { recordReadings } from "../storage/allowance.ts";
import { saveAutoPick } from "../storage/auto-pick.ts";
import { openDatabase, type Database } from "../storage/db.ts";
import { listEvents, saveEvent } from "../storage/events.ts";
import { closeProposedPlan, createPlan, markPlanProposed } from "../storage/plans.ts";
import {
  changeTaskStatus,
  getTask,
  insertTask,
  latestBlockedReason,
  recordTaskStarted,
  setTaskWorkspace,
  type NewTask,
} from "../storage/tasks.ts";
import { loadSkill } from "../templates/skills.ts";
import { TEMPLATES } from "../templates/templates.ts";
import { BUILD_TIME_LIMIT_MS, type BuildConfig } from "./build-task.ts";
import {
  blockTasksFromLastRun,
  createTaskRunner,
  RESTART_REASON,
  type TaskRunner,
  type CancelResult,
} from "./task-runner.ts";
import { removeFolder } from "../remove-folder.ts";

// The real one, except in tests of a builder that cannot be ended.
vi.mock("../process-tree.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../process-tree.ts")>();
  return { ...real, killTree: vi.fn(real.killTree) };
});

// Windows may have ended it together with the program that started it. Any other error still counts.
function endIfAlive(pid: number) {
  try {
    process.kill(pid, "SIGKILL");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ESRCH") throw err;
  }
}

const fixtures = join(import.meta.dirname, "..", "runner", "fixtures");
const agents = await readyRegistry(); // Claude counts as installed, whatever this machine has
const isWindows = process.platform === "win32";

type Action = {
  match: string;
  write?: Record<string, string>;
  link?: Record<string, string>;
  waitFor?: string;
  exit?: number;
  hang?: boolean;
  log?: string;
};

let dir: string;
let repo: string;
let root: string;
let db: Database;
let runner: TaskRunner | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "task-runner-"));
  repo = join(dir, "repo");
  root = join(dir, "data", "worktrees");
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "readme.txt"), "hello\n");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "first");
  db = openDatabase(":memory:");
  // These are about a step that stays with its agent; hand-over.test.ts has the handing on.
  saveAutoPick(db, false);
});
afterEach(async () => {
  vi.mocked(killTree).mockReset(); // back to the real one
  await runner?.stopRunning();
  runner = undefined;
  db.close();
  removeFolder(dir);
});

function makeRunner(
  actions: Action[],
  options: { fixture?: string; args?: string[] } & Partial<BuildConfig> = {},
) {
  const { fixture = "builder.jsonl", args = [], ...config } = options;
  const actionsFile = join(dir, "actions.json");
  writeFileSync(actionsFile, JSON.stringify(actions));
  const fake = [join(fixtures, "fake-claude.mjs"), "--fixture", join(fixtures, fixture)];
  runner = createTaskRunner(db, {
    worktreesRoot: root,
    agents,
    command: process.execPath,
    extras: { prefixArgs: [...fake, "--actions", actionsFile, ...args] },
    emptyHooksDir: join(dir, "no-hooks"),
    // Never the real Claude: a shadow agent that cannot start, so roles get their default skills.
    shadow: { command: join(dir, "no-shadow-agent"), extras: {} },
    agentsAtOnce: { setting: 3 }, // never what this computer is big enough for
    ...config,
  });
  return runner;
}

// An approved plan with one task per entry. A task may only change src/<its goal>.txt.
function approvedPlan(
  goals: string[],
  extra: (goal: string, ids: string[]) => Partial<NewTask> = () => ({}),
  template?: string,
) {
  const plan = createPlan(db, { goal: "g", projectDir: repo, model: "opus", template });
  markPlanProposed(db, plan.id, []);
  closeProposedPlan(db, plan.id, 1, "approved");
  const ids: string[] = [];
  for (const goal of goals) {
    const base = { goal, allowedFiles: [`src/${goal}.txt`], acceptanceTest: "npm test" };
    const input = { ...base, assignedAgent: "claude-haiku", ...extra(goal, ids) };
    ids.push(insertTask(db, input, null, { planId: plan.id }).id);
  }
  return { planId: plan.id, ids };
}

const status = (id: string) => getTask(db, id)?.status;
const statuses = (ids: string[]) => ids.map(status);
const settled = (id: string) => expect.poll(() => status(id), { timeout: 15_000 });
const works = (goal: string): Action => ({ match: goal, write: { [`src/${goal}.txt`]: "done\n" } });

// Runs one task to its end and returns why it was blocked (null if it was not).
async function runOne(action: Omit<Action, "match">, options: Parameters<typeof makeRunner>[1] = {}) {
  const { planId, ids } = approvedPlan(["alpha"]);
  const id = ids[0]!;
  expect(makeRunner([{ match: "alpha", ...action }], options).start(planId).ok).toBe(true);
  await settled(id).toMatch(/^(blocked|review)$/);
  return { id, reason: status(id) === "blocked" ? latestBlockedReason(db, id) : null };
}

describe("one task", () => {
  it("goes from todo to review with one commit by the app, and leaves the project alone", async () => {
    writeFileSync(join(repo, "readme.txt"), "my own unsaved edit\n");
    const before = { head: git(repo, "rev-parse", "HEAD"), status: git(repo, "status", "--porcelain") };
    const recorded = join(dir, "args.json");
    const { id, reason } = await runOne(works("alpha"), { args: ["--record-args", recorded] });
    expect(reason).toBeNull();

    const task = getTask(db, id)!;
    expect(task).toMatchObject({
      status: "review",
      branch: `task/${id}`,
      worktreePath: join(root, id),
    });
    const branch = task.branch!;
    expect(git(repo, "log", "--format=%an <%ae>|%cn|%s", `main..${branch}`)).toBe(
      `Agent Control Room <app@agent-control-room.invalid>|Agent Control Room|Task ${id}`,
    );
    expect(git(repo, "show", `${branch}:src/alpha.txt`)).toBe("done");
    expect(git(join(root, id), "status", "--porcelain")).toBe("");

    // The project's own checkout: same branch, same commit, the user's edit still there.
    expect(git(repo, "branch", "--show-current")).toBe("main");
    expect(git(repo, "rev-parse", "HEAD")).toBe(before.head);
    expect(git(repo, "status", "--porcelain")).toBe(before.status);
    expect(existsSync(join(repo, "src"))).toBe(false);

    const moves = listEvents(db, { taskId: id }).filter((e) => e.type.startsWith("task_"));
    expect(moves.map((e) => e.type)).toEqual([
      "task_created",
      "task_claimed",
      "task_started",
      "task_submitted",
    ]);
    expect(moves[2]!.payload).toMatchObject({ baseCommit: before.head, branch });
    expect(moves[3]!.payload).toMatchObject({ commit: git(repo, "rev-parse", branch), fileCount: 1 });

    // The exact arguments: file tools only, sandboxed, and never a mode that skips checks.
    const args = JSON.parse(readFileSync(recorded, "utf8")) as string[];
    const claudeArgs = args.slice(args.indexOf("-p"));
    expect(claudeArgs.slice(0, 4)).toEqual(["-p", "--output-format", "stream-json", "--verbose"]);
    expect(claudeArgs.slice(4, 8)).toEqual([
      "--settings",
      expect.stringContaining('"crossSessionInbound":"refuse"'),
      "--disallowedTools",
      "SendMessage,ListAgents",
    ]);
    expect(claudeArgs.slice(8, -1)).toEqual([
      "--model",
      "haiku",
      "--tools",
      "Read,Edit,Write,Grep,Glob",
      "--restricted",
      "--strict-mcp-config",
      "--no-session-persistence",
      "--permission-mode",
      "acceptEdits",
      "--",
    ]);
    expect(claudeArgs.join(" ")).not.toMatch(/Bash|bypass|skip-permissions|WebFetch/);
  });

  it("is blocked when the builder changed nothing", async () => {
    expect((await runOne({})).reason).toBe("the builder made no changes");
  });

  it("is blocked, with nothing committed, when other files were changed", async () => {
    const write = { "src/alpha.txt": "ok", "readme.txt": "changed", "extra.txt": "new" };
    const { id, reason } = await runOne({ write });
    expect(reason).toBe("the builder changed files outside its allowed files: extra.txt, readme.txt");
    // The worktree and branch are kept for the user to look at.
    expect(existsSync(join(root, id, "extra.txt"))).toBe(true);
    expect(git(repo, "rev-parse", `task/${id}`)).toBe(git(repo, "rev-parse", "main"));
  });

  // Making a link needs extra rights on Windows.
  it.skipIf(isWindows)("is blocked when an allowed file is really a symlink", async () => {
    const { reason } = await runOne({ write: { "src/x": "" }, link: { "src/alpha.txt": "/etc/passwd" } });
    expect(reason).toBe("the builder made a link, which is not allowed: src/alpha.txt");
  });

  it("is blocked when the builder had a tool or an MCP server it must not have", async () => {
    const tool = await runOne(works("alpha"), { fixture: "builder-extra-tool.jsonl" });
    expect(tool.reason).toBe("the builder had tools it must not have: Bash");
    const mcp = await runOne(works("alpha"), { fixture: "builder-mcp.jsonl" });
    expect(mcp.reason).toBe("the builder had MCP servers");
    const silent = await runOne(works("alpha"), { fixture: "write-file.jsonl" }); // lists no tools
    expect(silent.reason).toBe("the builder did not report its tools");
  });

  it("is blocked after a crash, a time-out and a program that cannot start", async () => {
    expect((await runOne({ ...works("alpha"), exit: 3 })).reason).toBe("the builder did not finish cleanly");
    const slow = await runOne({ ...works("alpha"), hang: true }, { timeoutMs: 700 });
    expect(slow.reason).toBe("the builder ran out of time");
    const missing = await runOne({}, { command: join(dir, "no-such-program") });
    expect(missing.reason).toBe("the builder did not finish cleanly");
    expect(BUILD_TIME_LIMIT_MS).toBe(30 * 60_000);
  });

  it("is blocked after an error result", async () => {
    const { reason } = await runOne(works("alpha"), { fixture: "builder-error.jsonl" });
    expect(reason).toBe("the builder reported an error");
  });

  it("is blocked when its assigned agent is not one the app can start", async () => {
    const { planId, ids } = approvedPlan(["alpha"], () => ({ assignedAgent: "--evil" }));
    makeRunner([]).start(planId);
    await settled(ids[0]!).toBe("blocked");
    expect(latestBlockedReason(db, ids[0]!)).toBe("the task has no agent this app can start");
  });
});

describe("an agent that cannot be used", () => {
  it.each([
    ["claude-haiku", "it is switched off", { off: ["claude-haiku"] }],
    ["claude-opus", "it is switched off", { off: ["claude"] }],
    ["claude-sonnet", "it is not installed", { check: async () => "it is not installed" }],
    ["codex", "it is not connected to this app", {}],
  ])("%s: %s. The task is blocked with its name and nothing is started", async (agent, why, options) => {
    const { planId, ids } = approvedPlan(["alpha"], () => ({ assignedAgent: agent }));
    const recorded = join(dir, "args.json");
    const registry = await readyRegistry(undefined, options);
    makeRunner([works("alpha")], { agents: registry, args: ["--record-args", recorded] }).start(planId);
    await settled(ids[0]!).toBe("blocked");
    expect(latestBlockedReason(db, ids[0]!)).toBe(`the agent ${agent} cannot be used: ${why}`);
    expect(existsSync(recorded)).toBe(false); // no other agent took over
    expect(existsSync(join(root, ids[0]!))).toBe(false);
  });
});

describe("role and skills in the builder's prompt", () => {
  // Runs one task and returns what the builder program really received. A prompt over 8 KB goes to
  // stdin instead of the arguments (see claude.ts), so both are recorded.
  async function received(template: string | undefined, role: string | null) {
    const { planId, ids } = approvedPlan(["alpha"], () => ({ role }), template);
    const argsFile = join(dir, "args.json");
    const stdinFile = join(dir, "stdin.txt");
    const args = ["--record-args", argsFile, "--record-stdin", stdinFile];
    makeRunner([works("alpha")], { args }).start(planId);
    await settled(ids[0]!).toBe("review");
    changeTaskStatus(db, ids[0]!, "cancelled"); // frees its file, so a test can call this twice
    const all = JSON.parse(readFileSync(argsFile, "utf8")) as string[];
    const claudeArgs = all.slice(all.indexOf("-p"));
    const end = claudeArgs.indexOf("--");
    const started = listEvents(db, { taskId: ids[0] }).find((e) => e.type === "task_started");
    return {
      prompt: end === -1 ? readFileSync(stdinFile, "utf8") : claudeArgs[end + 1]!,
      options: end === -1 ? claudeArgs : claudeArgs.slice(0, end),
      skills: started?.payload.skills,
    };
  }

  const editRoles = TEMPLATES.flatMap((t) =>
    t.roles.filter((r) => r.permissions === "edit").map((r) => ({ template: t.id, role: r })),
  );

  it.each(editRoles)("$template / $role.id gets its description and first 3 skills", async (each) => {
    const { template, role } = each;
    const { prompt, skills } = await received(template, role.id);
    const expected = role.skills.slice(0, 3);
    expect(skills).toEqual(expected);
    expect(prompt).toContain(`Your role: ${role.name}. ${role.description}`);
    for (const id of expected) expect(prompt).toContain(loadSkill(id).advice);
    expect(prompt.match(/^### /gm)).toHaveLength(expected.length);
    expect(prompt.indexOf("## Rules")).toBeLessThan(prompt.indexOf("Your role:"));
  });

  it("mobile's fourth skill is left out", async () => {
    const { prompt, skills } = await received("mobile", "app");
    expect(skills).toEqual(["small-screen-layout", "offline-states", "ui-states"]);
    expect(prompt).not.toContain(loadSkill("accessible-forms").advice);
  });

  it.each([
    [undefined, null], // an old task
    ["web-dev", null],
    [undefined, "frontend"],
    ["no-such-template", "frontend"],
    ["web-dev", "no-such-role"],
    ["web-dev", "reviewer"], // not a role that may build
    ["custom", "builder"],
  ])("template %s with role %s runs without skills", async (template, role) => {
    const { prompt, skills } = await received(template, role);
    expect(skills).toEqual([]);
    expect(prompt).not.toMatch(/Advice|Your role|### /);
  });

  it("changes nothing but the prompt: same tools, model and permissions", async () => {
    const plain = await received(undefined, null);
    const skilled = await received("web-dev", "frontend");
    expect(skilled.prompt).not.toBe(plain.prompt);
    expect(skilled.options).toEqual(plain.options);
    expect(plain.options).toContain("--restricted");
  });
});

describe("a worktree the builder tampered with", () => {
  // A git folder whose config runs a program as soon as git stages a file.
  function plantEvilRepo(path: string, marker: string) {
    git(dir, "init", "-q", path);
    git(path, "config", "filter.evil.clean", `echo ran > '${marker.replaceAll("\\", "/")}'; cat`);
    writeFileSync(join(path, ".gitattributes"), "* filter=evil\n");
  }

  it("a changed .git file is caught before git runs there", async () => {
    const marker = join(dir, "filter-ran.txt");
    const evil = join(dir, "evil");
    plantEvilRepo(evil, marker);
    // Control: git really does run that program when it uses this config.
    writeFileSync(join(evil, "a.txt"), "a");
    git(evil, "add", "a.txt");
    expect(existsSync(marker)).toBe(true);
    rmSync(marker);

    const write = {
      "src/alpha.txt": "done",
      ".gitattributes": "* filter=evil\n",
      ".git": `gitdir: ${join(evil, ".git").replaceAll("\\", "/")}\n`,
    };
    const { reason } = await runOne({ write });
    expect(reason).toBe("the worktree's .git file was changed");
    expect(existsSync(marker)).toBe(false);
  });

  it("a repository made inside the worktree is caught too", async () => {
    const { reason } = await runOne({ write: { "src/alpha.txt": "x", "src/sub/.git/config": "[core]" } });
    expect(reason).toBe(
      `the builder made a git repository inside the worktree: ${join("src", "sub", ".git")}`,
    );
  });

  it("hooks in the project never run", async () => {
    const marker = join(dir, "hook-ran.txt").replaceAll("\\", "/");
    for (const hook of ["pre-commit", "commit-msg", "post-commit", "post-checkout", "post-index-change"]) {
      const file = join(repo, ".git", "hooks", hook);
      writeFileSync(file, `#!/bin/sh\necho ran >> '${marker}'\n`, { mode: 0o755 });
    }
    expect((await runOne(works("alpha"))).reason).toBeNull();
    expect(existsSync(marker)).toBe(false);
  });
});

describe("project settings and bad moments", () => {
  it("signing and fsmonitor programs set in the project never run", async () => {
    const marker = join(dir, "program-ran.txt").replaceAll("\\", "/");
    const program = join(dir, "program.sh").replaceAll("\\", "/");
    writeFileSync(program, `#!/bin/sh\necho ran >> '${marker}'\nexit 1\n`, { mode: 0o755 });
    const settings = { "commit.gpgsign": "true", "gpg.program": program, "core.fsmonitor": program };
    for (const [key, value] of Object.entries(settings)) git(repo, "config", key, value);
    expect((await runOne(works("alpha"))).reason).toBeNull();
    expect(existsSync(marker)).toBe(false);
  });

  it("a git command that fails blocks the task with git's own reason", async () => {
    const { planId, ids } = approvedPlan(["alpha"]);
    git(repo, "branch", `task/${ids[0]}`); // the branch name is already taken
    makeRunner([works("alpha")]).start(planId);
    await settled(ids[0]!).toBe("blocked");
    expect(latestBlockedReason(db, ids[0]!)).toMatch(/^git worktree failed: .*already exists/);
  });

  it("a task cancelled while its builder runs stays cancelled and nothing is committed", async () => {
    // Three builders fill every place, so delta only starts once alpha's run is completely over.
    const { planId, ids } = approvedPlan(["alpha", "bravo", "charlie", "delta"]);
    const go = join(dir, "go");
    const { start } = makeRunner([
      { ...works("alpha"), waitFor: go },
      { match: "bravo", waitFor: join(dir, "never") },
      { match: "charlie", waitFor: join(dir, "never") },
      works("delta"),
    ]);
    start(planId);
    await settled(ids[0]!).toBe("working");
    changeTaskStatus(db, ids[0]!, "cancelled");
    writeFileSync(go, "");
    await settled(ids[3]!).toBe("review");
    expect(existsSync(join(root, ids[0]!, "src", "alpha.txt"))).toBe(true); // it did finish its work
    expect(status(ids[0]!)).toBe("cancelled");
    expect(git(repo, "rev-parse", `task/${ids[0]}`)).toBe(git(repo, "rev-parse", "main"));
  });
});

describe("several tasks", () => {
  // Each builder waits for its own file, so the test decides when it ends.
  const release = (goal: string) => writeFileSync(join(dir, `go-${goal}`), "");
  const waits = (goal: string): Action => ({ ...works(goal), waitFor: join(dir, `go-${goal}`) });

  it("never runs more than 3 at once over all plans, and starts the next when one ends", async () => {
    const one = approvedPlan(["alpha", "bravo"]);
    const two = approvedPlan(["charlie", "delta", "echo"]);
    const ids = [...one.ids, ...two.ids];
    const goals = ["alpha", "bravo", "charlie", "delta", "echo"];
    const { start } = makeRunner(goals.map(waits));
    expect(start(one.planId)).toEqual({ ok: true, started: one.ids, queued: [] });
    expect(start(two.planId)).toEqual({ ok: true, started: [ids[2]], queued: [ids[3], ids[4]] });
    expect(start(two.planId)).toMatchObject({ ok: false, reason: expect.stringMatching(/already started/) });
    await expect
      .poll(() => statuses(ids), { timeout: 15_000 })
      .toEqual(["working", "working", "working", "todo", "todo"]);

    release("bravo");
    await settled(ids[1]!).toBe("review");
    await settled(ids[3]!).toBe("working");
    expect(statuses(ids)).toEqual(["working", "review", "working", "working", "todo"]);

    for (const goal of goals) release(goal);
    for (const id of ids) await settled(id).toBe("review");
  });

  it("with a higher number waiting tasks start at once, and with a lower one nothing is stopped", async () => {
    const goals = ["alpha", "bravo", "charlie", "delta", "echo", "golf"];
    const { planId, ids } = approvedPlan(goals);
    const other = approvedPlan(["hotel"], () => ({ allowedFiles: ["src/hotel.txt", "SRC/Alpha.txt"] }));
    const runner = makeRunner([...goals, "hotel"].map(waits));
    runner.setAgentsAtOnce(1);
    expect(runner.start(planId)).toEqual({ ok: true, started: [ids[0]], queued: ids.slice(1) });
    expect(runner.start(other.planId)).toEqual({ ok: true, started: [], queued: other.ids });
    await settled(ids[0]!).toBe("working");

    runner.setAgentsAtOnce(8);
    expect(statuses(ids)).toEqual(["working", ...goals.slice(1).map(() => "claimed")]);
    expect(status(other.ids[0]!)).toBe("todo"); // there is a place, but alpha has its file
    for (const id of ids) await settled(id).toBe("working");
    expect(runner.agentsAtOnce()).toMatchObject({ setting: 8, now: 8, why: "chosen", working: 6 });

    runner.setAgentsAtOnce(2);
    expect(runner.agentsAtOnce()).toMatchObject({ now: 2, working: 6 });
    expect(await runner.cancel(ids[0]!)).toMatchObject({ ok: true }); // frees its file
    for (const goal of ["bravo", "charlie", "delta"]) {
      release(goal);
      await settled(ids[goals.indexOf(goal)]!).toBe("review");
      expect(statuses(ids.slice(4))).toEqual(["working", "working"]);
      expect(status(other.ids[0]!)).toBe("todo");
    }
    release("echo");
    await settled(other.ids[0]!).toBe("working");
    for (const goal of ["golf", "hotel"]) release(goal);
    for (const id of [ids[5]!, other.ids[0]!]) await settled(id).toBe("review");
    expect(runner.agentsAtOnce().working).toBe(0);
  });

  it("automatic starts what the computer and the allowance have room for, and more when that changes", async () => {
    const GB = 1024 ** 3;
    const computer = { totalMemory: 64 * GB, freeMemory: 3.6 * GB, processors: 32 };
    const { planId, ids } = approvedPlan(["alpha", "bravo", "charlie", "delta"]);
    const runner = makeRunner(["alpha", "bravo", "charlie", "delta"].map(waits), {
      agentsAtOnce: { computer: () => ({ ...computer }) },
    });
    expect(runner.start(planId)).toMatchObject({ started: [ids[0]], queued: ids.slice(1) });
    expect(runner.agentsAtOnce()).toMatchObject({ setting: "auto", now: 1, why: "free_memory" });
    computer.freeMemory = 40 * GB;
    expect(runner.startReady()).toEqual([ids[1]]); // no reading of the allowance yet
    expect(runner.agentsAtOnce()).toMatchObject({ now: 2, why: "allowance_unknown", working: 2 });
    // What an agent reports while it works. Nobody presses anything.
    const resetsAt = new Date(Date.now() + 3_600_000).toISOString();
    recordReadings(db, { agentId: "a" }, [{ window: "five_hour", percent: 5, rejected: false, resetsAt }]);
    for (const id of ids) await settled(id).toBe("working");
    for (const goal of ["alpha", "bravo", "charlie", "delta"]) release(goal);
    for (const id of ids) await settled(id).toBe("review");
  });

  it("a waiting task stays todo until what it depends on is done", async () => {
    const { planId, ids } = approvedPlan(["alpha", "bravo"], (goal, made) => ({
      dependencies: goal === "bravo" ? [made[0]!] : [],
    }));
    const { start, startReady } = makeRunner([works("alpha"), works("bravo")]);
    expect(start(planId)).toEqual({ ok: true, started: [ids[0]], queued: [] });
    await settled(ids[0]!).toBe("review");
    expect(start(planId)).toMatchObject({ ok: false, reason: expect.stringMatching(/no task .* ready/) });
    expect(startReady()).toEqual([]);
    expect(status(ids[1]!)).toBe("todo");

    changeTaskStatus(db, ids[0]!, "done"); // what the merge step will do
    expect(startReady()).toEqual([ids[1]]);
    await settled(ids[1]!).toBe("review");
  });

  it("starting twice runs each task once", async () => {
    const { planId, ids } = approvedPlan(["alpha"]);
    const { start } = makeRunner([works("alpha")]);
    expect(start(planId).ok).toBe(true);
    expect(start(planId)).toMatchObject({ ok: false, kind: "refused" });
    await settled(ids[0]!).toBe("review");
    const claims = listEvents(db, { taskId: ids[0] }).filter((e) => e.type === "task_claimed");
    expect(claims).toHaveLength(1);
  });

  it("a task waits while another plan's task holds one of its files, also once that is done", async () => {
    const one = approvedPlan(["alpha"]);
    const two = approvedPlan(["bravo", "charlie"], (goal) =>
      goal === "bravo" ? { allowedFiles: ["src/bravo.txt", "SRC/Alpha.txt"] } : {},
    );
    const { start, startReady } = makeRunner(["alpha", "bravo", "charlie"].map(works));
    start(one.planId);
    expect(start(two.planId)).toEqual({ ok: true, started: [two.ids[1]], queued: [two.ids[0]] });
    await settled(one.ids[0]!).toBe("review");
    await settled(two.ids[1]!).toBe("review");
    expect(startReady()).toEqual([]); // alpha is not merged yet
    changeTaskStatus(db, one.ids[0]!, "done");
    expect(startReady()).toEqual([]); // nor in main now
    expect(start(two.planId)).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/not in the main branch/),
    });
  });

  it("a task starts when the other plan's task that held its file is cancelled", async () => {
    const one = approvedPlan(["alpha"]);
    const two = approvedPlan(["bravo"], () => ({ allowedFiles: ["src/bravo.txt", "SRC/Alpha.txt"] }));
    const { start, cancel } = makeRunner(["alpha", "bravo"].map(works));
    start(one.planId);
    expect(start(two.planId)).toEqual({ ok: true, started: [], queued: two.ids });
    await settled(one.ids[0]!).toBe("review");
    expect(await cancel(one.ids[0]!)).toMatchObject({ ok: true });
    await settled(two.ids[0]!).toBe("review");
  });

  it("one failing task does not affect the others", async () => {
    const { planId, ids } = approvedPlan(["alpha", "bravo", "charlie"]);
    makeRunner([{ match: "alpha", exit: 1 }, works("bravo"), works("charlie")]).start(planId);
    await settled(ids[0]!).toBe("blocked");
    await settled(ids[1]!).toBe("review");
    await settled(ids[2]!).toBe("review");
  });

  it("shutdown stops running builders, blocks their tasks and accepts no new starts", async () => {
    const { planId, ids } = approvedPlan(["alpha", "bravo", "charlie", "delta"]);
    const later = approvedPlan(["echo"]);
    const pidFile = join(dir, "child.pid");
    const { start, stopRunning, running } = makeRunner([], { args: ["--hang", "--spawn-child", pidFile] });
    expect(running()).toEqual([]);
    start(planId);
    expect(running()).toEqual(["3 tasks"]); // the fourth only waits
    await expect.poll(() => existsSync(pidFile), { timeout: 15_000 }).toBe(true);
    await expect.poll(() => readFileSync(pidFile, "utf8"), { timeout: 5000 }).not.toBe("");
    const childPid = Number(readFileSync(pidFile, "utf8"));

    await stopRunning();
    expect(running()).toEqual([]);
    expect(statuses(ids)).toEqual(["blocked", "blocked", "blocked", "todo"]);
    expect(latestBlockedReason(db, ids[0]!)).toBe("the app was closed while this step was running");
    expect(start(later.planId)).toMatchObject({ ok: false, reason: "the server is shutting down" });
    // Signal 0 only asks whether the process exists. The builder's own child must be gone too.
    await expect
      .poll(
        () => {
          try {
            return process.kill(childPid, 0);
          } catch {
            return false;
          }
        },
        { timeout: 5000 },
      )
      .toBe(false);
  });

  it("a stop before the builder began blocks the task without starting an agent", async () => {
    const { planId, ids } = approvedPlan(["alpha"]);
    const { start, stopRunning } = makeRunner([works("alpha")]);
    start(planId);
    await stopRunning();
    expect(status(ids[0]!)).toBe("blocked");
    expect(existsSync(join(root, ids[0]!))).toBe(false);
  });
});

describe("start refusals and restarts", () => {
  it("refuses unknown plans, plans that are not approved, and projects without a usable repository", () => {
    const { start } = makeRunner([]);
    expect(start("nope")).toEqual({ ok: false, kind: "not_found" });
    const planned = (projectDir: string, approve = true) => {
      const { id } = createPlan(db, { goal: "g", projectDir, model: "opus" });
      markPlanProposed(db, id, []);
      if (approve) closeProposedPlan(db, id, 1, "approved");
      const input = { goal: "x", allowedFiles: ["a"], acceptanceTest: "t" };
      return { id, taskId: insertTask(db, input, null, { planId: id }).id };
    };
    const plain = join(dir, "plain");
    const empty = join(dir, "empty");
    const inside = join(repo, "inside");
    for (const folder of [plain, empty, inside]) mkdirSync(folder);
    git(empty, "init", "-q");
    const cases: [ReturnType<typeof planned>, RegExp][] = [
      [planned(repo, false), /is proposed; only an approved plan/],
      [planned(plain), /not a git repository/],
      [planned(empty), /no commit yet/],
      [planned(inside), /not a git repository/], // belongs to the repository above it
      [planned("relative/path"), /absolute local path/],
    ];
    for (const [plan, reason] of cases) {
      expect(start(plan.id)).toEqual({ ok: false, kind: "refused", reason: expect.stringMatching(reason) });
      expect(status(plan.taskId)).toBe("todo");
    }
    expect(() => createTaskRunner(db, { worktreesRoot: "data/worktrees", agents })).toThrow(/absolute/);
  });

  it("blocks tasks a dead server left running", () => {
    const { ids } = approvedPlan(["alpha", "bravo", "charlie"]);
    changeTaskStatus(db, ids[0]!, "claimed");
    changeTaskStatus(db, ids[1]!, "claimed");
    changeTaskStatus(db, ids[1]!, "working");
    expect(blockTasksFromLastRun(db, root)).toEqual([ids[0], ids[1]]);
    expect(statuses(ids)).toEqual(["blocked", "blocked", "todo"]);
    expect(latestBlockedReason(db, ids[1]!)).toBe(RESTART_REASON);
  });
});

// The pid a fake builder's own child process wrote, once it is there.
async function childOf(pidFile: string): Promise<number> {
  await expect.poll(() => existsSync(pidFile) && readFileSync(pidFile, "utf8") !== "", WAIT).toBe(true);
  return Number(readFileSync(pidFile, "utf8"));
}
const WAIT = { timeout: 15_000 };
// Signal 0 only asks whether the process exists.
const alive = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
const gone = (pid: number) => expect.poll(() => alive(pid), { timeout: 5000 }).toBe(false);
const hangs = (goal: string): Action => ({ ...works(goal), hang: true });
// The fake builder reads this file at every start, so a retry can behave differently.
const nowDo = (actions: Action[]) => writeFileSync(join(dir, "actions.json"), JSON.stringify(actions));
const branchExists = (branch: string) => git(repo, "branch", "--list", branch) !== "";
const worktreeList = () => git(repo, "worktree", "list", "--porcelain");
const refusal = (reason: RegExp) => ({ ok: false, kind: "refused", reason: expect.stringMatching(reason) });

// The app died, and its builder did not: a new start of the app finds the builder in the log.
describe("after a crash", () => {
  async function crashed(args: string[] = []) {
    const { planId, ids } = approvedPlan(["alpha"]);
    const first = makeRunner([hangs("alpha")], { args });
    first.start(planId);
    const noted = () => listEvents(db, { taskId: ids[0], type: "builder_process" });
    await expect.poll(() => noted().length, WAIT).toBe(1);
    await expect.poll(() => existsSync(join(root, ids[0]!, "src", "alpha.txt")), WAIT).toBe(true);
    return { id: ids[0]!, pid: Number(noted()[0]!.payload.pid), first };
  }
  const blockedWith = (id: string) => listEvents(db, { taskId: id, type: "task_blocked" })[0]!.payload;

  it("ends a builder that still runs, with its child, so that a cancel removes its folder", async () => {
    const pidFile = join(dir, "child.pid");
    const { id, pid } = await crashed(["--spawn-child", pidFile]);
    const childPid = await childOf(pidFile);
    expect(alive(pid)).toBe(true);
    expect(blockTasksFromLastRun(db, root)).toEqual([id]);
    await gone(pid);
    await gone(childPid);
    expect(blockedWith(id)).toMatchObject({ reason: RESTART_REASON });
    expect(blockedWith(id)).not.toHaveProperty("mayStillRun");
    await expect.poll(() => runner!.running(), WAIT).toEqual([]);
    expect(await makeRunner([]).cancel(id)).toEqual({ ok: true, folderLeftBehind: false });
    expect(existsSync(join(root, id))).toBe(false);
  });

  it("finds the builder also when the app names its folder in another way", async () => {
    const { id, pid } = await crashed();
    symlinkSync(join(dir, "data"), join(dir, "other-name"), "junction");
    const other = join(dir, "other-name", "worktrees");
    blockTasksFromLastRun(db, isWindows ? other.toUpperCase() : other);
    await gone(pid);
    expect(blockedWith(id)).not.toHaveProperty("mayStillRun");
  });

  it("a copy of the data folder leaves the builder of the app it was copied from alone", async () => {
    const { id, pid, first } = await crashed();
    blockTasksFromLastRun(db, join(dir, "copy", "worktrees"));
    expect(alive(pid)).toBe(true);
    expect(blockedWith(id)).toMatchObject({ mayStillRun: true });
    endIfAlive(pid);
    await expect.poll(() => first.running(), WAIT).toEqual([]);
  });

  it("never touches a program that is not proven to be the builder, and keeps the folder", async () => {
    const { id, pid, first } = await crashed();
    // The same number, but started at another time.
    const payload = { pid, from: 1000, to: 1001, linux: "another-start 1" };
    if (process.platform === "linux") {
      const boot = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
      payload.linux = `${boot} 1`;
    }
    saveEvent(db, { type: "builder_process", taskId: id, payload });
    blockTasksFromLastRun(db, root);
    expect(alive(pid)).toBe(true);
    expect(blockedWith(id)).toMatchObject({ mayStillRun: true });
    expect(await makeRunner([]).cancel(id)).toEqual({ ok: true, folderLeftBehind: true });
    endIfAlive(pid);
    await expect.poll(() => first.running(), WAIT).toEqual([]);
  });
});

it.each(["null", "5", '{"pid":'])(
  "a damaged note %s about the builder keeps no app from starting",
  (payload) => {
    const { ids } = approvedPlan(["alpha"]);
    const id = ids[0]!;
    changeTaskStatus(db, id, "claimed");
    setTaskWorkspace(db, id, { branch: `task/${id}`, worktreePath: join(root, id) });
    recordTaskStarted(db, id, {});
    db.prepare(
      "INSERT INTO events (timestamp, task_id, type, payload) VALUES ('x', ?, 'builder_process', ?)",
    ).run(id, payload);
    expect(blockTasksFromLastRun(db, root)).toEqual([id]);
    expect(listEvents(db, { taskId: id, type: "task_blocked" })[0]!.payload).toMatchObject({
      mayStillRun: true,
    });
  },
);

describe("stop", () => {
  it("ends the builder and its child, blocks the task and lets the next one start", async () => {
    const one = approvedPlan(["alpha"]);
    const two = approvedPlan(["bravo", "charlie", "delta"]);
    const pidFile = join(dir, "child.pid");
    const actions = ["alpha", "bravo", "charlie", "delta"].map(hangs);
    const { start, stop } = makeRunner(actions, { args: ["--spawn-child", pidFile] });
    start(one.planId);
    const childPid = await childOf(pidFile);
    expect(alive(childPid)).toBe(true);
    start(two.planId);
    expect(status(two.ids[2]!)).toBe("todo"); // all three places are taken
    const id = one.ids[0]!;

    expect(stop(id)).toEqual({ ok: true });
    expect(stop(id)).toEqual({ ok: true }); // pressed twice
    await settled(id).toBe("blocked");
    await gone(childPid);
    expect(latestBlockedReason(db, id)).toBe("the user stopped the builder");
    expect(existsSync(join(root, id))).toBe(true); // worktree and branch are kept
    expect(branchExists(`task/${id}`)).toBe(true);
    await settled(two.ids[2]!).toBe("working");
    expect(statuses(two.ids)).toEqual(["working", "working", "working"]);
    expect(stop(id)).toEqual(refusal(/is blocked; only a claimed or working task/));
  });

  it("works before the agent has started", async () => {
    const { planId, ids } = approvedPlan(["alpha"]);
    const recorded = join(dir, "args.json");
    const { start, stop } = makeRunner([works("alpha")], { args: ["--record-args", recorded] });
    start(planId);
    expect(status(ids[0]!)).toBe("claimed");
    expect(stop(ids[0]!)).toEqual({ ok: true });
    await settled(ids[0]!).toBe("blocked");
    expect(latestBlockedReason(db, ids[0]!)).toBe("the user stopped the builder");
    expect(existsSync(recorded)).toBe(false);
    expect(existsSync(join(root, ids[0]!))).toBe(false);
  });

  it("is refused for a task that is not running, finished or not", async () => {
    const { planId, ids } = approvedPlan(["alpha", "bravo"], (goal, made) => ({
      dependencies: goal === "bravo" ? [made[0]!] : [],
    }));
    const { start, stop } = makeRunner([works("alpha")]);
    start(planId);
    await settled(ids[0]!).toBe("review");
    expect(stop(ids[0]!)).toEqual(refusal(/is review/));
    expect(stop(ids[1]!)).toEqual(refusal(/is todo/));
    expect(stop("00000000-0000-0000-0000-000000000000")).toEqual({ ok: false, kind: "not_found" });
    expect(status(ids[0]!)).toBe("review");
  });
});

describe("retry", () => {
  it("runs in a new folder and branch and leaves the old ones alone", async () => {
    const { planId, ids } = approvedPlan(["alpha"]);
    const id = ids[0]!;
    const bad: Action = { match: "alpha", write: { "extra.txt": "left by try 1" } };
    const { start, retry } = makeRunner([bad]);
    start(planId);
    await settled(id).toBe("blocked");
    const oldTip = git(repo, "rev-parse", `task/${id}`);
    // The new try starts from where the project is now.
    git(repo, "commit", "-q", "--allow-empty", "-m", "later");

    nowDo([works("alpha")]);
    expect(retry(id)).toEqual({ ok: true, queued: false });
    await settled(id).toBe("review");
    expect(getTask(db, id)).toMatchObject({ branch: `task/${id}-2`, worktreePath: join(root, `${id}-2`) });
    expect(git(repo, "rev-parse", `task/${id}-2~1`)).toBe(git(repo, "rev-parse", "main"));
    expect(existsSync(join(root, `${id}-2`, "extra.txt"))).toBe(false);
    expect(readFileSync(join(root, id, "extra.txt"), "utf8")).toBe("left by try 1");
    expect(git(repo, "rev-parse", `task/${id}`)).toBe(oldTip);
    const started = listEvents(db, { taskId: id }).filter((e) => e.type === "task_started");
    expect(started.map((e) => e.payload.try)).toEqual([1, 2]);
    expect(started[1]!.payload).toMatchObject({ baseCommit: git(repo, "rev-parse", "main") });
    expect(retry(id)).toEqual(refusal(/is review; only a blocked task/));
  });

  it("with Fix it, the agent hears why the last try failed and what the user adds", async () => {
    const { planId, ids } = approvedPlan(["alpha"]);
    const id = ids[0]!;
    const log = join(dir, "prompts.log");
    const runner = makeRunner([{ match: "alpha", write: { "extra.txt": "not allowed" } }]);
    runner.start(planId);
    await settled(id).toBe("blocked");
    nowDo([{ ...works("alpha"), log }]);
    expect(runner.fix(id, "x".repeat(2001))).toMatchObject({ ok: false, kind: "invalid" });
    const withKey = runner.fix(id, "password: " + "hunter" + "2x");
    expect(withKey).toMatchObject({ ok: false, kind: "invalid" });
    expect(runner.isRetryWaiting(id)).toBe(false);
    expect(runner.fix(id, "only touch alpha")).toEqual({ ok: true, queued: false });
    await settled(id).toBe("review");
    const { prompt } = JSON.parse(readFileSync(log, "utf8").split("\n")[0]!) as { prompt: string };
    expect(prompt).toContain("only touch alpha");
    expect(prompt).toMatch(/The last try did not work[\s\S]*extra\.txt/);
    expect(runner.fix(id, "")).toEqual(refusal(/only a blocked task/));
  });

  it("works for a task stopped before its agent started, and again after that", async () => {
    const { planId, ids } = approvedPlan(["alpha"]);
    const id = ids[0]!;
    const { start, stop, retry } = makeRunner([works("alpha")]);
    start(planId);
    stop(id);
    await settled(id).toBe("blocked");
    expect(getTask(db, id)?.statusBeforeBlock).toBe("claimed");
    nowDo([{ match: "alpha", exit: 1 }]);
    retry(id);
    await settled(id).toBe("blocked");
    nowDo([works("alpha")]);
    retry(id);
    await settled(id).toBe("review");
    expect(getTask(db, id)?.branch).toBe(`task/${id}-3`);
  });

  // One task blocked after a failed first try.
  async function blockedTask() {
    const plan = approvedPlan(["alpha"]);
    const made = makeRunner([{ match: "alpha", exit: 1 }]);
    made.start(plan.planId);
    await settled(plan.ids[0]!).toBe("blocked");
    return { ...made, id: plan.ids[0]! };
  }

  it("waits for a free builder, and two quick retries run it once", async () => {
    const { id, start, stop, retry, isRetryWaiting } = await blockedTask();
    const three = approvedPlan(["bravo", "charlie", "delta"]);
    nowDo([works("alpha"), hangs("bravo"), hangs("charlie"), hangs("delta")]);
    start(three.planId);
    expect(retry(id)).toEqual({ ok: true, queued: true });
    expect(retry(id)).toEqual(refusal(/already waiting/));
    expect(status(id)).toBe("blocked");
    expect(isRetryWaiting(id)).toBe(true);

    stop(three.ids[0]!);
    await settled(id).toBe("review");
    expect(isRetryWaiting(id)).toBe(false);
    const unblocked = listEvents(db, { taskId: id }).filter((e) => e.type === "task_unblocked");
    expect(unblocked).toHaveLength(1);
  });

  it("after its agent was switched off while it waited: says so, and Fix it still knows what was wrong", async () => {
    const registry = await readyRegistry();
    const three = approvedPlan(["bravo", "charlie", "delta"]);
    const { planId, ids } = approvedPlan(["alpha", "echo"]);
    const [id, waiting] = [ids[0]!, ids[1]!];
    changeTaskStatus(db, waiting, "claimed");
    changeTaskStatus(db, waiting, "blocked", { reason: "for later" });
    const runner = makeRunner([{ match: "alpha", write: { "extra.txt": "not allowed" } }], {
      agents: registry,
    });
    runner.start(planId);
    await settled(id).toBe("blocked");
    nowDo([hangs("bravo"), hangs("charlie"), hangs("delta")]);
    runner.start(three.planId);
    expect(runner.fix(id, "")).toEqual({ ok: true, queued: true });
    expect(runner.retry(waiting)).toEqual({ ok: true, queued: true });

    registry.setSwitch("claude-haiku", false);
    for (const task of three.ids) runner.stop(task);
    const off = "the agent claude-haiku cannot be used: it is switched off";
    for (const task of [id, waiting]) {
      await expect.poll(() => latestBlockedReason(db, task), { timeout: 15_000 }).toBe(off);
      expect(status(task)).toBe("blocked");
      expect(runner.retry(task)).toEqual(refusal(/it is switched off/));
    }

    registry.setSwitch("claude-haiku", true);
    const log = join(dir, "prompts.log");
    nowDo([{ ...works("alpha"), log }, works("echo")]);
    expect(runner.fix(id, "")).toEqual({ ok: true, queued: false });
    expect(runner.retry(waiting)).toEqual({ ok: true, queued: false });
    await settled(id).toBe("review");
    await settled(waiting).toBe("review");
    const { prompt } = JSON.parse(readFileSync(log, "utf8").split("\n")[0]!) as { prompt: string };
    expect(prompt).toMatch(/The last try did not work[\s\S]*extra\.txt/);
  });

  it("runs once when pressed twice with a free builder", async () => {
    const { id, retry } = await blockedTask();
    nowDo([works("alpha")]);
    expect(retry(id)).toEqual({ ok: true, queued: false });
    expect(retry(id)).toMatchObject({ ok: false, kind: "refused" });
    await settled(id).toBe("review");
    const started = listEvents(db, { taskId: id }).filter((e) => e.type === "task_started");
    expect(started).toHaveLength(2);
  });

  it("after being blocked while working, starts with all its fix rounds again", async () => {
    const { planId, ids } = approvedPlan(["alpha"]);
    const id = ids[0]!;
    changeTaskStatus(db, id, "claimed");
    changeTaskStatus(db, id, "working");
    changeTaskStatus(db, id, "review");
    changeTaskStatus(db, id, "working"); // one failed round
    changeTaskStatus(db, id, "blocked");
    const three = approvedPlan(["bravo", "charlie", "delta"]);
    const { start, stop, retry } = makeRunner([
      hangs("bravo"),
      hangs("charlie"),
      hangs("delta"),
      works("alpha"),
    ]);
    start(three.planId);
    expect(planId).not.toBe(three.planId);
    expect(retry(id)).toEqual({ ok: true, queued: true });
    expect(getTask(db, id)?.failedReviews).toBe(1); // not before it is really claimed
    stop(three.ids[0]!);
    await settled(id).toBe("review");
    expect(getTask(db, id)?.failedReviews).toBe(0);
    const unblocked = listEvents(db, { taskId: id }).find((e) => e.type === "task_unblocked");
    expect(unblocked?.payload).toMatchObject({ to: "working", failedReviewsReset: 1 });
  });

  it("waits while another plan's task holds its file", async () => {
    const { id, start, retry, startReady } = await blockedTask();
    const other = approvedPlan(["bravo"], () => ({ allowedFiles: ["src/alpha.txt"] }));
    nowDo([{ match: "bravo", write: { "src/alpha.txt": "bravo was here" } }, works("alpha")]);
    start(other.planId);
    await settled(other.ids[0]!).toBe("review");
    expect(retry(id)).toEqual({ ok: true, queued: true });
    expect(startReady()).toEqual([]);
    changeTaskStatus(db, other.ids[0]!, "cancelled");
    expect(startReady()).toEqual([id]);
    await settled(id).toBe("review");
  });

  it("is refused for tasks that were not running, or whose agent or project cannot be used", async () => {
    const { ids } = approvedPlan(["alpha", "bravo", "charlie"]);
    const off = await readyRegistry(undefined, { off: ["claude-haiku"] });
    const { retry } = makeRunner([]);
    expect(retry("00000000-0000-0000-0000-000000000000")).toEqual({ ok: false, kind: "not_found" });
    expect(retry(ids[0]!)).toEqual(refusal(/is todo; only a blocked task/));
    changeTaskStatus(db, ids[0]!, "blocked"); // from todo
    expect(retry(ids[0]!)).toEqual(refusal(/blocked while todo/));
    for (const to of ["claimed", "working", "review", "blocked"] as const) changeTaskStatus(db, ids[1]!, to);
    expect(getTask(db, ids[1]!)?.statusBeforeBlock).toBe("review");
    changeTaskStatus(db, ids[1]!, "cancelled");
    expect(retry(ids[1]!)).toEqual(refusal(/is cancelled/));
    changeTaskStatus(db, ids[2]!, "claimed");
    changeTaskStatus(db, ids[2]!, "blocked");
    expect(makeRunner([], { agents: off }).retry(ids[2]!)).toEqual(refusal(/it is switched off/));
    rmSync(join(repo, ".git"), { recursive: true, force: true });
    expect(makeRunner([]).retry(ids[2]!)).toEqual(refusal(/not a git repository/));
    expect(status(ids[2]!)).toBe("blocked");
  });
});

describe("cancel", () => {
  const cancelled = { ok: true, folderLeftBehind: false };

  // The folder is gone, git has forgotten it, and the branch is still there.
  function removedButKept(folder: string, branch: string) {
    expect(existsSync(join(root, folder))).toBe(false);
    expect(worktreeList()).not.toContain(folder);
    expect(branchExists(branch)).toBe(true);
  }

  it("a todo task: it never starts", async () => {
    const { planId, ids } = approvedPlan(["alpha", "bravo"]);
    const { cancel, start } = makeRunner([works("bravo")]);
    expect(await cancel(ids[0]!)).toEqual(cancelled);
    expect(start(planId)).toEqual({ ok: true, started: [ids[1]], queued: [] });
    await settled(ids[1]!).toBe("review");
    expect(status(ids[0]!)).toBe("cancelled");
    expect(await cancel(ids[0]!)).toEqual(refusal(/is cancelled/));
    changeTaskStatus(db, ids[1]!, "done");
    expect(await cancel(ids[1]!)).toEqual(refusal(/is done/));
    expect(await cancel("00000000-0000-0000-0000-000000000000")).toEqual({ ok: false, kind: "not_found" });
  });

  it("a working task: stops the builder first, removes the worktree and frees its file", async () => {
    const one = approvedPlan(["alpha"]);
    const two = approvedPlan(["bravo"], () => ({ allowedFiles: ["src/alpha.txt"] }));
    const pidFile = join(dir, "child.pid");
    const bravo = { match: "bravo", write: { "src/alpha.txt": "bravo" } };
    // bravo's prompt names src/alpha.txt too, so its entry has to come first.
    const { start, cancel } = makeRunner([bravo, hangs("alpha")], { args: ["--spawn-child", pidFile] });
    start(one.planId);
    const childPid = await childOf(pidFile);
    expect(start(two.planId)).toMatchObject({ queued: two.ids });
    const id = one.ids[0]!;

    const first = cancel(id);
    expect(await cancel(id)).toEqual(refusal(/is cancelled/));
    expect(await first).toEqual(cancelled);
    await gone(childPid);
    removedButKept(id, `task/${id}`);
    await settled(two.ids[0]!).toBe("review");
    expect(status(id)).toBe("cancelled");
    // bravo's builder got a child too, and on Linux and macOS it outlives a run that ends normally.
    endIfAlive(await childOf(pidFile));
  });

  it("a task whose builder has not started yet", async () => {
    const { planId, ids } = approvedPlan(["alpha"]);
    const { start, cancel } = makeRunner([works("alpha")]);
    start(planId);
    expect(await cancel(ids[0]!)).toEqual(cancelled);
    expect(status(ids[0]!)).toBe("cancelled");
    expect(existsSync(join(root, ids[0]!))).toBe(false);
  });

  it("a blocked task: the folders of all tries go, the branches stay", async () => {
    const { planId, ids } = approvedPlan(["alpha"]);
    const id = ids[0]!;
    const { start, retry, cancel } = makeRunner([{ match: "alpha", exit: 1 }]);
    start(planId);
    await settled(id).toBe("blocked");
    for (const branch of [`task/${id}-2`, `task/${id}-3`]) {
      retry(id);
      await expect.poll(() => getTask(db, id)?.branch, WAIT).toBe(branch);
      await settled(id).toBe("blocked");
    }
    const events = listEvents(db, { taskId: id }).length;
    expect(await cancel(id)).toEqual(cancelled);
    removedButKept(id, `task/${id}`);
    removedButKept(`${id}-2`, `task/${id}-2`);
    removedButKept(`${id}-3`, `task/${id}-3`);
    expect(listEvents(db, { taskId: id })).toHaveLength(events + 1); // nothing was deleted
  });

  it("a task with a waiting retry: it does not run", async () => {
    const { planId, ids } = approvedPlan(["alpha"]);
    const id = ids[0]!;
    const { start, retry, cancel, startReady } = makeRunner([{ match: "alpha", exit: 1 }]);
    start(planId);
    await settled(id).toBe("blocked");
    const three = approvedPlan(["bravo", "charlie", "delta"]);
    nowDo(["bravo", "charlie", "delta"].map(hangs));
    start(three.planId);
    expect(retry(id)).toEqual({ ok: true, queued: true });
    expect(await cancel(id)).toEqual(cancelled);
    expect(await cancel(three.ids[0]!)).toEqual(cancelled); // frees a builder
    expect(startReady()).toEqual([]);
    expect(status(id)).toBe("cancelled");
  });

  // A task in review: its worktree is there to tamper with.
  async function reviewed() {
    const { planId, ids } = approvedPlan(["alpha"]);
    const made = makeRunner([works("alpha")]);
    made.start(planId);
    await settled(ids[0]!).toBe("review");
    const outside = join(dir, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "keep.txt"), "keep");
    const survives = () => expect(readFileSync(join(outside, "keep.txt"), "utf8")).toBe("keep");
    return { ...made, id: ids[0]!, outside, survives, folder: join(root, ids[0]!) };
  }
  // "junction" needs no extra rights on Windows; elsewhere the type is ignored.
  const link = (target: string, path: string) => symlinkSync(target, path, "junction");

  it("a task in review", async () => {
    const { id, cancel } = await reviewed();
    const tip = git(repo, "rev-parse", `task/${id}`);
    expect(await cancel(id)).toEqual(cancelled);
    removedButKept(id, `task/${id}`);
    expect(git(repo, "rev-parse", `task/${id}`)).toBe(tip);
  });

  it.each([
    ["an untouched .git file", false],
    ["a changed .git file, which git refuses", true],
  ])("does not follow links planted in the worktree, with %s", async (_name, tamper) => {
    const { id, cancel, outside, survives, folder } = await reviewed();
    link(outside, join(folder, "way-out"));
    link(outside, join(folder, "src", "deeper"));
    if (tamper) replaceGitFile(folder, "gitdir: nowhere\n");
    expect(await cancel(id)).toEqual(cancelled);
    removedButKept(id, `task/${id}`);
    survives();
  });

  it("removes only the link when the whole worktree was swapped for one", async () => {
    const { id, cancel, outside, survives, folder } = await reviewed();
    renameSync(folder, join(dir, "moved-away"));
    link(outside, folder);
    expect(await cancel(id)).toEqual(cancelled);
    expect(existsSync(folder)).toBe(false);
    survives();
  });

  // On Linux and macOS a program in a process group of its own outlives the stop. On Windows taskkill /T
  // ends it with the builder, so nothing is left and the folder can go.
  async function sharerOutcome(cancelled: CancelResult, id: string, sharerPid: number) {
    expect(cancelled).toEqual({ ok: true, folderLeftBehind: !isWindows });
    expect(existsSync(join(root, id))).toBe(!isWindows);
    if (isWindows) await gone(sharerPid);
  }

  it.each([
    ["for a short time", 50],
    ["for a long time", 20_000],
  ])("something the builder started holds its output, and cancel waits %s", async (_name, wait) => {
    const { planId, ids } = approvedPlan(["alpha"]);
    const pidFile = join(dir, "sharer.pid");
    // A process outside the builder's group keeps its output open, so the run takes a while to end.
    // Windows ends it too, and a short wait would only race with how quickly it does.
    const cancelWaitMs = isWindows ? 20_000 : wait;
    const { start, cancel } = makeRunner([hangs("alpha")], {
      args: ["--spawn-sharer", pidFile],
      cancelWaitMs,
    });
    start(planId);
    const sharerPid = await childOf(pidFile);
    try {
      await sharerOutcome(await cancel(ids[0]!), ids[0]!, sharerPid);
      expect(status(ids[0]!)).toBe("cancelled");
    } finally {
      endIfAlive(sharerPid);
    }
  });

  it("leaves the folder and says so when the builder does not end in time", async () => {
    const { planId, ids } = approvedPlan(["alpha"]);
    const pidFile = join(dir, "child.pid");
    const options = { args: ["--spawn-child", pidFile], cancelWaitMs: 50 };
    const { start, cancel } = makeRunner([hangs("alpha")], options);
    start(planId);
    const childPid = await childOf(pidFile); // the builder is running now
    // The kill claims to work and does nothing, so the builder stays on every platform.
    let builderPid: number | undefined;
    vi.mocked(killTree).mockImplementationOnce((pid) => {
      builderPid = pid;
      return { status: 0, output: "" };
    });
    try {
      expect(await cancel(ids[0]!)).toEqual({ ok: true, folderLeftBehind: true });
      expect(status(ids[0]!)).toBe("cancelled");
      expect(existsSync(join(root, ids[0]!))).toBe(true);
    } finally {
      if (builderPid !== undefined) killTree(builderPid);
      endIfAlive(childPid);
    }
  });

  it("after a restart: a program the stopped builder left holding its output", async () => {
    const { planId, ids } = approvedPlan(["alpha"]);
    const id = ids[0]!;
    const pidFile = join(dir, "sharer.pid");
    const { start, stop, stopRunning } = makeRunner([hangs("alpha")], { args: ["--spawn-sharer", pidFile] });
    start(planId);
    const sharerPid = await childOf(pidFile);
    try {
      stop(id);
      await settled(id).toBe("blocked");
      await stopRunning();
      expect(blockTasksFromLastRun(db, root)).toEqual([]);
      const { cancel } = makeRunner([]); // a new server on the same database
      await sharerOutcome(await cancel(id), id, sharerPid);
    } finally {
      endIfAlive(sharerPid);
    }
  });

  it("after a restart: still knows that a stop could not be confirmed", async () => {
    const { planId, ids } = approvedPlan(["alpha"]);
    const id = ids[0]!;
    const pidFile = join(dir, "child.pid");
    const { start, stop, stopRunning } = makeRunner([hangs("alpha")], { args: ["--spawn-child", pidFile] });
    start(planId);
    const childPid = await childOf(pidFile);
    // Really kills, but says that it could not.
    const real = await vi.importActual<typeof import("../process-tree.ts")>("../process-tree.ts");
    vi.mocked(killTree).mockImplementationOnce((pid) => {
      real.killTree(pid);
      return { status: 1, output: "access denied" };
    });
    try {
      stop(id);
      await settled(id).toBe("blocked");
      await stopRunning();
      expect(blockTasksFromLastRun(db, root)).toEqual([]);
      const { cancel } = makeRunner([]); // a new server on the same database
      expect(await cancel(id)).toEqual({ ok: true, folderLeftBehind: true });
      expect(existsSync(join(root, id))).toBe(true);
    } finally {
      endIfAlive(childPid);
    }
  });

  it("after a restart: leaves the folder of a task when the log does not say which program worked there", async () => {
    const { planId, ids } = approvedPlan(["alpha"]);
    const id = ids[0]!;
    const dead = makeRunner([hangs("alpha")]);
    dead.start(planId);
    const noted = () => listEvents(db, { taskId: id, type: "builder_process" }).length;
    await expect.poll(noted, WAIT).toBe(1);
    saveEvent(db, { type: "builder_process", taskId: id, payload: {} }); // broken
    try {
      // A new server on the same database; the old one's builder is still alive.
      expect(blockTasksFromLastRun(db, root)).toEqual([id]);
      const { cancel } = makeRunner([]);
      expect(await cancel(id)).toEqual({ ok: true, folderLeftBehind: true });
      expect(existsSync(join(root, id))).toBe(true);
    } finally {
      await dead.stopRunning();
    }
  });
});

describe("actions and shutdown", () => {
  it("are refused once the server is shutting down, and a cancel under way is finished", async () => {
    const { planId, ids } = approvedPlan(["alpha", "bravo"]);
    const pidFile = join(dir, "child.pid");
    const runner = makeRunner([hangs("alpha"), hangs("bravo")], { args: ["--spawn-child", pidFile] });
    runner.start(planId);
    await childOf(pidFile);
    let done = false;
    const cancelling = runner.cancel(ids[0]!).then((result) => ((done = true), result));
    await runner.stopRunning();
    expect(done).toBe(true);
    expect(await cancelling).toEqual({ ok: true, folderLeftBehind: false });
    expect(statuses(ids)).toEqual(["cancelled", "blocked"]);

    const down = refusal(/shutting down/);
    expect(runner.stop(ids[1]!)).toEqual(down);
    expect(runner.retry(ids[1]!)).toEqual(down);
    expect(await runner.cancel(ids[1]!)).toEqual(down);
    expect(status(ids[1]!)).toBe("blocked");
  });
});
