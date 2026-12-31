/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by these tests */
// The shadow agent in front of a builder. Both are the fake program (fake-claude.mjs).
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { claudeAdapter } from "../agents/claude-adapter.ts";
import { readyRegistry } from "../agents/test-helpers.ts";
import { git } from "../gate/test-helpers.ts";
import { saveAutoPick } from "../storage/auto-pick.ts";
import { openDatabase, type Database } from "../storage/db.ts";
import { listEvents, saveEvent } from "../storage/events.ts";
import { closeProposedPlan, createPlan, markPlanProposed } from "../storage/plans.ts";
import { getTask, insertTask, latestBlockedReason } from "../storage/tasks.ts";
import { findBuildRole } from "../templates/roles.ts";
import { skillVersion } from "../templates/skills.ts";
import type { BuildConfig } from "./build-task.ts";
import { pickForTry, recordedSkills } from "./builder-skills.ts";
import { createTaskRunner, type TaskRunner } from "./task-runner.ts";
import { removeFolder } from "../remove-folder.ts";

// Windows may have ended it together with the program that started it. Any other error still counts.
function endIfAlive(pid: number) {
  try {
    process.kill(pid, "SIGKILL");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ESRCH") throw err;
  }
}

// Windows keeps a program's folder until it has really ended, a moment after it was told to.
const ended = (pid: number) =>
  expect
    .poll(
      () => {
        try {
          return !process.kill(pid, 0);
        } catch {
          return true;
        }
      },
      { timeout: 10_000 },
    )
    .toBe(true);

const fixtures = join(import.meta.dirname, "..", "runner", "fixtures");
const FAKE = join(fixtures, "fake-claude.mjs");
const agents = await readyRegistry();
const WAIT = { timeout: 15_000 };
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const role = findBuildRole("web-dev", "frontend")!;
const DEFAULT = role.skills.slice(0, 3);
const PICKED = ["motion", "refactoring"]; // not in the default, so the two can be told apart
const REASON = "SHADOW-REASON-TEXT";
const answer = (skills = PICKED) => JSON.stringify({ skills, reason: REASON });

type ShadowAction = {
  answer?: string;
  exit?: number;
  hang?: boolean;
  waitFor?: string;
  sharer?: string;
  write?: Record<string, string>;
};

let dir: string;
let repo: string;
let db: Database;
let runner: TaskRunner | undefined;
const at = (name: string) => join(dir, name);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "builder-skills-"));
  repo = at("repo");
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "readme.txt"), "hello\n");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "first");
  writeFileSync(
    at("shadow.jsonl"),
    `{"type":"system","subtype":"init","tools":[],"mcp_servers":[]}\n{"type":"result","is_error":false}\n`,
  );
  db = openDatabase(":memory:");
  // These are about a step that stays with its agent; hand-over.test.ts has the handing on.
  saveAutoPick(db, false);
});
afterEach(async () => {
  await runner?.stopRunning();
  runner = undefined;
  if (existsSync(at("sharer.pid"))) {
    const pid = Number(readFileSync(at("sharer.pid"), "utf8"));
    endIfAlive(pid);
    await ended(pid);
  }
  db.close();
  removeFolder(dir);
});

// The shadow agent's answers are in shadow.json; it writes each of its runs to shadow.log.
const shadowSays = (action: ShadowAction) =>
  writeFileSync(at("shadow.json"), JSON.stringify([{ match: "", log: at("shadow.log"), ...action }]));
const shadow = (extras: { timeoutMs?: number; pipeGraceMs?: number } = {}) => ({
  command: process.execPath,
  extras: {
    prefixArgs: [FAKE, "--fixture", at("shadow.jsonl"), "--actions", at("shadow.json")],
    ...extras,
  },
});
const lines = (file: string) =>
  existsSync(at(file))
    ? readFileSync(at(file), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { cwd: string; prompt: string })
    : [];

// `writes: false` makes a builder that changes nothing, so its task ends blocked.
function makeRunner(
  options: { writes?: boolean; shadow?: BuildConfig["shadow"]; agents?: BuildConfig["agents"] } = {},
) {
  const { writes = true } = options;
  const actions = ["alpha", "bravo", "charlie", "delta"].map((goal) => ({
    match: `\n${goal}\n`,
    log: at("builder.log"),
    write: writes ? { [`src/${goal}.txt`]: "done\n" } : undefined,
  }));
  writeFileSync(at("builder.json"), JSON.stringify(actions));
  const args = [FAKE, "--fixture", join(fixtures, "builder.jsonl"), "--actions", at("builder.json")];
  runner = createTaskRunner(db, {
    worktreesRoot: join(dir, "data", "worktrees"),
    agents: options.agents ?? agents,
    command: process.execPath,
    extras: { prefixArgs: args },
    emptyHooksDir: at("no-hooks"),
    shadow: options.shadow ?? shadow(),
    agentsAtOnce: { setting: 3 }, // never what this computer is big enough for
  });
  return runner;
}

function approvedPlan(goals: string[] = ["alpha"]) {
  const plan = createPlan(db, {
    goal: "THE USER GOAL",
    projectDir: repo,
    model: "opus",
    template: "web-dev",
  });
  markPlanProposed(db, plan.id, []);
  closeProposedPlan(db, plan.id, 1, "approved");
  const ids = goals.map((goal) => {
    const task = { goal, allowedFiles: [`src/${goal}.txt`], acceptanceTest: "npm test" };
    const input = { ...task, assignedAgent: "claude-sonnet", role: "frontend" };
    return insertTask(db, input, null, { planId: plan.id }).id;
  });
  return { planId: plan.id, ids };
}

const status = (id: string) => getTask(db, id)?.status;
const settled = (id: string) => expect.poll(() => status(id), WAIT).toMatch(/^(blocked|review|cancelled)$/);
const events = (id: string, type: string) => listEvents(db, { taskId: id }).filter((e) => e.type === type);
const started = (id: string) => events(id, "task_started").map((e) => e.payload);
const shadowFolders = () => {
  const root = join(dir, "data", "shadow");
  return existsSync(root) ? readdirSync(root) : [];
};

function startAlpha(options: Parameters<typeof makeRunner>[0] = {}) {
  const { planId, ids } = approvedPlan();
  const taskRunner = makeRunner(options);
  expect(taskRunner.start(planId).ok).toBe(true);
  return { runner: taskRunner, id: ids[0]! };
}

describe("the shadow agent in front of a builder", () => {
  it("its pick reaches the prompt and the log, its reason only the log", async () => {
    shadowSays({ answer: answer() });
    const { id } = startAlpha();
    await settled(id);
    expect(status(id)).toBe("review");

    expect(started(id)).toMatchObject([
      {
        skills: PICKED,
        skillPick: {
          skills: PICKED.map((skill) => ({ id: skill, version: skillVersion(skill) })),
          source: "shadow",
          reason: REASON,
        },
      },
    ]);
    const [build] = lines("builder.log");
    expect(build?.prompt).toContain("### Animation and motion");
    expect(build?.prompt).not.toContain("### Accessible forms");
    expect(build?.prompt).not.toContain(REASON);

    const [pick] = lines("shadow.log");
    expect(pick?.prompt).toContain("THE USER GOAL");
    // Its own empty folder in the app's data, outside the worktrees, and gone again.
    expect(dirname(pick!.cwd).endsWith(join("data", "shadow"))).toBe(true);
    expect(shadowFolders()).toEqual([]);
    expect(events(id, "usage_recorded").map((e) => e.agentId)).toContain("shadow");
  });

  it.each([
    ["a bad answer", { answer: "use motion" }, {}],
    ["a crash", { answer: answer(), exit: 2 }, {}],
    ["a time-out", { answer: answer(), hang: true }, { timeoutMs: 1_000 }],
  ])("%s gives the default skills and the build goes on", async (_name, action, extras) => {
    shadowSays(action);
    const { id } = startAlpha({ shadow: shadow(extras) });
    await settled(id);
    expect(status(id)).toBe("review");
    expect(started(id)).toMatchObject([{ skills: DEFAULT, skillPick: { source: "default" } }]);
    expect(lines("builder.log")[0]?.prompt).toContain("### Accessible forms");
    expect(shadowFolders()).toEqual([]);
  });

  it("asks again for a new try", async () => {
    shadowSays({ answer: answer() });
    const { runner: taskRunner, id } = startAlpha({ writes: false });
    await settled(id);
    shadowSays({ answer: answer(["colour-and-contrast"]) });
    await expect.poll(() => taskRunner.retry(id).ok, WAIT).toBe(true);
    await expect.poll(() => started(id).length, WAIT).toBe(2);
    expect(started(id).map((s) => s.skills)).toEqual([PICKED, ["colour-and-contrast"]]);
    expect(lines("shadow.log")).toHaveLength(2);
  });

  it("is not started for a task stopped before its build began", async () => {
    shadowSays({ answer: answer() });
    const { runner: taskRunner, id } = startAlpha();
    expect(taskRunner.stop(id)).toEqual({ ok: true });
    await settled(id);
    expect(lines("shadow.log")).toEqual([]);
    expect(latestBlockedReason(db, id)).toBe("the user stopped the builder");
  });

  // Returns once the hanging shadow agent runs.
  async function picking() {
    shadowSays({ answer: answer(), hang: true });
    const run = startAlpha();
    await expect.poll(() => lines("shadow.log").length, WAIT).toBe(1);
    return run;
  }
  const nothingBuilt = (id: string) => {
    expect(lines("builder.log")).toEqual([]);
    expect(started(id)).toEqual([]);
    expect(existsSync(join(dir, "data", "worktrees", id))).toBe(false);
    expect(shadowFolders()).toEqual([]);
  };

  it("a stop during the pick ends it and blocks the task", async () => {
    const { runner: taskRunner, id } = await picking();
    expect(taskRunner.stop(id)).toEqual({ ok: true });
    await settled(id);
    expect(latestBlockedReason(db, id)).toBe("the user stopped the builder");
    nothingBuilt(id);
  });

  it("a cancel during the pick ends it", async () => {
    const { runner: taskRunner, id } = await picking();
    expect(await taskRunner.cancel(id)).toEqual({ ok: true, folderLeftBehind: false });
    expect(status(id)).toBe("cancelled");
    nothingBuilt(id);
  });

  it("a shutdown during the pick ends it and blocks the task", async () => {
    const { runner: taskRunner, id } = await picking();
    await taskRunner.stopRunning();
    expect(status(id)).toBe("blocked");
    expect(latestBlockedReason(db, id)).toBe("the app was closed while this step was running");
    nothingBuilt(id);
  });

  it("one that may still run blocks the task, and nothing more is started", async () => {
    shadowSays({ answer: answer(), sharer: at("sharer.pid") });
    const { id } = startAlpha({ shadow: shadow({ pipeGraceMs: 200 }) });
    await settled(id);
    expect(latestBlockedReason(db, id)).toBe(
      "the agent that picks skills, or something it started, may still be running",
    );
    expect(events(id, "task_blocked")[0]?.payload).toMatchObject({ mayStillRun: true });
    expect(lines("builder.log")).toEqual([]);
    expect(shadowFolders()).toHaveLength(1); // kept: it may still be in use
  });

  // The shadow agent has ended, but something it started still holds its output open.
  async function leftBehind() {
    shadowSays({ answer: answer(), sharer: at("sharer.pid") });
    const run = startAlpha({ shadow: shadow({ pipeGraceMs: 1_500 }) });
    await expect.poll(() => existsSync(at("sharer.pid.alone")), WAIT).toBe(true);
    return run;
  }

  it("a stop then gives both reasons", async () => {
    const { runner: taskRunner, id } = await leftBehind();
    taskRunner.stop(id);
    await settled(id);
    expect(latestBlockedReason(db, id)).toBe(
      "the user stopped the builder; the agent that picks skills, or something it started, may still be running",
    );
    expect(events(id, "task_blocked")[0]?.payload).toMatchObject({ mayStillRun: true });
    expect(lines("builder.log")).toEqual([]);
  });

  it("a cancel then keeps the folders of earlier tries, which may still be in use", async () => {
    shadowSays({ answer: answer() });
    const { runner: first, id } = startAlpha({ writes: false });
    await settled(id);
    await first.stopRunning();
    const before = lines("builder.log").length;
    shadowSays({ answer: answer(), sharer: at("sharer.pid") });
    const second = makeRunner({ shadow: shadow({ pipeGraceMs: 1_500 }) });
    expect(second.retry(id).ok).toBe(true);
    await expect.poll(() => existsSync(at("sharer.pid.alone")), WAIT).toBe(true);
    expect(await second.cancel(id)).toEqual({ ok: true, folderLeftBehind: true });
    expect(existsSync(join(dir, "data", "worktrees", id))).toBe(true);
    expect(lines("builder.log")).toHaveLength(before);
  });

  it("never deletes a folder that is not empty", async () => {
    shadowSays({ answer: answer(), write: { "left.txt": "x" } });
    const { id } = startAlpha();
    await settled(id);
    expect(status(id)).toBe("review");
    const [folder] = shadowFolders();
    expect(existsSync(join(dir, "data", "shadow", folder ?? "none", "left.txt"))).toBe(true);
  });

  it("does not run when the user switched it off", async () => {
    shadowSays({ answer: answer() });
    const { id } = startAlpha({ agents: await readyRegistry(undefined, { off: ["claude-haiku"] }) });
    await settled(id);
    expect(status(id)).toBe("review");
    expect(lines("shadow.log")).toEqual([]);
    expect(started(id)).toMatchObject([
      { skills: DEFAULT, skillPick: { reason: "the shadow agent is switched off" } },
    ]);
  });

  // The pick can take a minute, and the user can change the agent meanwhile.
  async function whilePicking(change: (own: Awaited<ReturnType<typeof readyRegistry>>) => void) {
    const models: string[] = [];
    const launch: typeof claudeAdapter.launch = (job) => {
      models.push(job.model);
      return claudeAdapter.launch(job);
    };
    const own = await readyRegistry([{ ...claudeAdapter, launch }]);
    shadowSays({ answer: answer(), waitFor: at("go") });
    const { id } = startAlpha({ agents: own });
    await expect.poll(() => lines("shadow.log").length, WAIT).toBe(1);
    change(own);
    writeFileSync(at("go"), "");
    await settled(id);
    return { id, models };
  }

  it("an agent switched off during the pick is not started", async () => {
    const { id, models } = await whilePicking((own) => own.setSwitch("claude-sonnet", false));
    expect(models).toEqual([]);
    expect(latestBlockedReason(db, id)).toBe("the agent claude-sonnet cannot be used: it is switched off");
    nothingBuilt(id);
  });

  it("an agent given another model during the pick works with that one", async () => {
    const { id, models } = await whilePicking((own) => own.setModel("claude", "another-model"));
    expect(models).toEqual(["another-model"]);
    expect(status(id)).toBe("review");
  });

  it("a skill that cannot be read is left out, and the build goes on", async () => {
    shadowSays({ answer: answer() });
    role.skills.unshift("no-such-skill"); // the template's own list, so the whole path sees it
    try {
      const { id } = startAlpha();
      await settled(id);
      expect(status(id)).toBe("review");
      expect(started(id)).toMatchObject([{ skills: DEFAULT.slice(0, 2) }]);
      expect(lines("builder.log")[0]?.prompt).toContain("### Accessible forms");
      // A fix round reads its skills here.
      expect(recordedSkills(db, "no-task", role)).toEqual(DEFAULT.slice(0, 2));
    } finally {
      role.skills.shift();
    }
  });

  it("runs in its task's own place, so there are never more agents than places", async () => {
    shadowSays({ answer: answer(), waitFor: at("go") });
    const { planId, ids } = approvedPlan(["alpha", "bravo", "charlie", "delta"]);
    makeRunner().start(planId);
    await expect.poll(() => lines("shadow.log").length, WAIT).toBe(3);
    await new Promise((r) => setTimeout(r, 500));
    expect(lines("shadow.log")).toHaveLength(3);
    expect(status(ids[3]!)).toBe("todo");
    expect(lines("builder.log")).toEqual([]);
    writeFileSync(at("go"), "");
    for (const id of ids) await settled(id);
  });
});

describe("pickForTry without a choice to make", () => {
  it("starts no agent and makes no folder without a role, or with three skills or fewer", async () => {
    shadowSays({ answer: answer() });
    const task = getTask(db, approvedPlan().ids[0]!)!;
    for (const small of [null, { ...role, skills: DEFAULT }]) {
      const job = { db, task, role: small, shadowDir: at("picks"), shadow: shadow(), onStart: () => {} };
      expect(await pickForTry(job)).toMatchObject({ skills: small?.skills ?? [], source: "default" });
    }
    expect(lines("shadow.log")).toEqual([]);
    expect(existsSync(at("picks"))).toBe(false);
  });

  it("gives the default when no folder can be made", async () => {
    shadowSays({ answer: answer() });
    const task = getTask(db, approvedPlan().ids[0]!)!;
    writeFileSync(at("a-file"), "");
    const job = { db, task, role, shadowDir: at("a-file"), shadow: shadow(), onStart: () => {} };
    expect(await pickForTry(job)).toMatchObject({ skills: DEFAULT, source: "default" });
    expect(lines("shadow.log")).toEqual([]);
  });
});

describe("recordedSkills", () => {
  const record = (skills: unknown) => {
    const id = "task-1";
    saveEvent(db, { type: "task_started", taskId: id, payload: { skills } });
    return recordedSkills(db, id, role);
  };

  it("gives the skills of the latest start", () => {
    record(["ui-states"]);
    expect(record(PICKED)).toEqual(PICKED);
  });

  it.each([
    ["nothing", undefined],
    ["not a list", "motion"],
    ["an empty list", []],
    ["an unknown id", ["motion", "no-such-skill"]],
    ["a path", ["../skills/motion"]],
    ["another role's skill", ["bug-review"]],
    ["not text", [1]],
    ["a duplicate", ["motion", "motion"]],
    ["four ids", role.skills.slice(0, 4)],
  ])("%s gives the default", (_name, skills) => {
    expect(record(skills)).toEqual(DEFAULT);
  });

  it("gives the default without any start, and nothing without a role", () => {
    expect(recordedSkills(db, "no-task", role)).toEqual(DEFAULT);
    expect(recordedSkills(db, "no-task", null)).toEqual([]);
  });
});
