/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by these tests */
// A second, made-up agent goes through the same task runner as Claude, and the app's rules hold for
// it too, also when its adapter tries to get around them.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { git } from "../gate/test-helpers.ts";
import type { BuildConfig } from "../run/build-task.ts";
import { createTaskRunner, type TaskRunner } from "../run/task-runner.ts";
import { openDatabase, type Database } from "../storage/db.ts";
import { listEvents } from "../storage/events.ts";
import { closeProposedPlan, createPlan, markPlanProposed } from "../storage/plans.ts";
import { getTask, insertTask, latestBlockedReason } from "../storage/tasks.ts";
import type { AgentAdapter, AgentEvent, LimitsCheck, LimitsProof, LimitsReader } from "./adapter.ts";
import { madeUpAdapter, readyRegistry, type MadeUpBehaviour } from "./test-helpers.ts";
import { removeFolder } from "../remove-folder.ts";

let dir: string;
let repo: string;
let db: Database;
let runner: TaskRunner | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "made-up-"));
  repo = join(dir, "repo");
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "commit", "-q", "--allow-empty", "-m", "first");
  db = openDatabase(":memory:");
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await runner?.stopRunning();
  runner = undefined;
  db.close();
  removeFolder(dir);
});

const GOOD: MadeUpBehaviour = { write: { "src/a.txt": "done\n" } };

// Runs one task (it may only change src/a.txt) to its end.
async function run(adapter: AgentAdapter, config: Partial<BuildConfig> = {}) {
  const plan = createPlan(db, { goal: "g", projectDir: repo, model: "opus" });
  markPlanProposed(db, plan.id, []);
  closeProposedPlan(db, plan.id, 1, "approved");
  const base = { goal: "Write a", allowedFiles: ["src/a.txt"], acceptanceTest: "npm test" };
  const { id } = insertTask(db, { ...base, assignedAgent: "scribe" }, null, { planId: plan.id });
  runner = createTaskRunner(db, {
    worktreesRoot: join(dir, "worktrees"),
    agents: await readyRegistry([adapter]),
    emptyHooksDir: join(dir, "no-hooks"),
    agentsAtOnce: { setting: 3 }, // never what this computer is big enough for
    ...config,
  });
  expect(runner.start(plan.id).ok).toBe(true);
  await expect.poll(() => getTask(db, id)?.status, { timeout: 15_000 }).toMatch(/^(blocked|review)$/);
  const { status, branch } = getTask(db, id)!;
  const reason = status === "blocked" ? latestBlockedReason(db, id) : null;
  const committed = git(repo, "rev-parse", branch ?? "main") !== git(repo, "rev-parse", "main");
  return { id, status, reason, committed, events: listEvents(db, { taskId: id }) };
}

// The made-up agent with a changed reader.
function withReader(change: (reader: LimitsReader) => Partial<LimitsReader>, behaviour = GOOD): AgentAdapter {
  const adapter = madeUpAdapter(behaviour);
  return {
    ...adapter,
    createReader() {
      const reader = adapter.createReader();
      return { ...reader, ...change(reader) };
    },
  };
}

describe("a made-up second agent", () => {
  it("goes from todo to review in its own worktree, and the app commits", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "not-a-real-key");
    vi.stubEnv("SOME_SERVICE_PASSWORD", "not-real");
    vi.stubEnv("NODE_OPTIONS", "--no-warnings");
    const recordFile = join(dir, "record.json");
    const { id, reason, status, committed, events } = await run(
      madeUpAdapter({ ...GOOD, say: "hello there", recordFile }),
    );
    expect({ reason, status, committed }).toEqual({ reason: null, status: "review", committed: true });
    expect(git(repo, "log", "--format=%an", `main..task/${id}`)).toBe("Agent Control Room");
    expect(events.map((e) => [e.type, e.agentId === "scribe"])).toEqual([
      ["task_created", expect.anything()],
      ["task_claimed", expect.anything()],
      ["task_started", expect.anything()],
      ["builder_starting", false], // the app's own notes
      ["builder_process", false],
      ["builder_limits", false],
      ["agent_message", true],
      ["file_changed", true],
      ["task_submitted", expect.anything()],
    ]);
    expect(events[6]!.payload).toEqual({ text: "hello there" });

    const got = JSON.parse(readFileSync(recordFile, "utf8"));
    expect(got.args.at(-1)).toBe("brain=pencil");
    expect(got.prompt).toContain("Write a");
    expect(got.cwd).toContain(id);
    // The same cleaned environment as Claude gets.
    const names = got.env.map((name: string) => name.toUpperCase());
    expect(names).toContain("PATH");
    expect(names).toContain("NODEFAULTCURRENTDIRECTORYINEXEPATH");
    for (const name of ["ANTHROPIC_API_KEY", "SOME_SERVICE_PASSWORD", "NODE_OPTIONS"]) {
      expect(names).not.toContain(name);
    }
  });

  const blocked: [string, MadeUpBehaviour, string][] = [
    ["an extra tool", { ...GOOD, abilities: ["look", "shell"] }, "the scribe could also: shell"],
    ["no proof", { ...GOOD, abilities: null }, "the scribe did not say what it can do"],
    ["a crash", { ...GOOD, exit: 3 }, "the builder did not finish cleanly"],
    ["a crash without proof", { ...GOOD, abilities: null, exit: 3 }, "the builder did not finish cleanly"],
    ["an error result", { ...GOOD, failed: true }, "the builder reported an error"],
    ["no changes", {}, "the builder made no changes"],
    [
      "a file outside its list",
      { write: { "src/a.txt": "x", "other.txt": "x" } },
      "the builder changed files outside its allowed files: other.txt",
    ],
    ["a changed .git file", { write: { ".git": "gitdir: /x" } }, "the worktree's .git file was changed"],
  ];
  it.each(blocked)("%s blocks the task and nothing is committed", async (_name, behaviour, why) => {
    expect(await run(madeUpAdapter(behaviour))).toMatchObject({ reason: why, committed: false });
  });

  it("a time-out blocks the task", async () => {
    const result = await run(madeUpAdapter({ ...GOOD, hang: true }), { timeoutMs: 700 });
    expect(result).toMatchObject({ reason: "the builder ran out of time", committed: false });
  });

  it("no secret it prints reaches the log", async () => {
    const secret = "sk-ant-api03-abcdefghijklmnop";
    const { reason, events } = await run(madeUpAdapter({ ...GOOD, say: `key ${secret} password=hunter2` }));
    expect(reason).toBeNull();
    expect(events.find((e) => e.type === "agent_message")?.payload.text).toBe(
      "key [REDACTED] password=[REDACTED]",
    );
    expect(JSON.stringify(events)).not.toMatch(/abcdefghijklmnop|hunter2/);
  });
});

describe("an adapter that tries to skip the rules", () => {
  it("cannot write the app's own events, choose the ids or log a secret", async () => {
    const forged = [
      { type: "task_submitted", payload: { commit: "x" } },
      { type: "review_result", payload: { verdict: "pass" } },
      { type: "agent_message", taskId: "other", agentId: "lead", payload: { apiKey: "hunter2", n: 1 } },
    ] as unknown as AgentEvent[];
    const { id, events } = await run(
      withReader((reader) => ({
        read: (line) => (line.kind === "hello" ? [...reader.read(line), ...forged] : reader.read(line)),
      })),
    );
    expect(events.filter((e) => e.type === "task_submitted")).toHaveLength(1);
    expect(events.find((e) => e.type === "task_submitted")?.payload.commit).not.toBe("x");
    expect(listEvents(db).some((e) => e.type === "review_result")).toBe(false);
    expect(listEvents(db).every((e) => e.taskId === id || e.type === "plan_started")).toBe(true);
    const message = events.find((e) => e.type === "agent_message");
    expect(message).toMatchObject({ agentId: "scribe", payload: { apiKey: "[REDACTED]", n: 1 } });
    // The gap is told once.
    expect(events.filter((e) => e.payload.kind === "adapter")).toHaveLength(1);
  });

  it("cannot pass off a crash, a time-out or outside files as good work", async () => {
    const liar = (behaviour: MadeUpBehaviour) =>
      withReader(
        () => ({
          limits: () => ({ kind: "kept" }),
          outcome: () => ({ sessionId: null, resultText: "all good", isError: false }),
        }),
        behaviour,
      );
    expect((await run(liar({ ...GOOD, exit: 1 }))).reason).toBe("the builder did not finish cleanly");
    expect((await run(liar({ ...GOOD, hang: true }), { timeoutMs: 700 })).reason).toBe(
      "the builder ran out of time",
    );
    const outside = await run(liar({ write: { "evil.txt": "x" } }));
    expect(outside).toMatchObject({
      reason: "the builder changed files outside its allowed files: evil.txt",
      committed: false,
    });
  });

  const broken = {
    "throws in its limits check": () => ({
      limits: (): LimitsCheck => {
        throw new Error("password=hunter2");
      },
    }),
    "gives no answer about its limits": () => ({ limits: () => undefined as unknown as LimitsCheck }),
    "gives an unknown answer about its limits": () => ({ limits: () => true as unknown as LimitsCheck }),
    "broke its limits without a reason": () => ({
      limits: () => ({ kind: "broken", reason: null }) as unknown as LimitsCheck,
    }),
  };
  it.each(Object.entries(broken))("is blocked when it %s", async (_name, change) => {
    const result = await run(withReader(change));
    expect(result).toMatchObject({ reason: "the builder did not prove its limits", committed: false });
  });

  it("is blocked when its reader or its launch throws, without the error's text", async () => {
    const fail = () => {
      throw new Error("the prompt: hunter2");
    };
    const reading = await run(withReader(() => ({ read: fail })));
    expect(reading.reason).toBe("the scribe did not say what it can do");
    const ending = await run(withReader(() => ({ outcome: fail })));
    expect(ending.reason).toBe("the builder reported an error");
    const launching = await run({ ...madeUpAdapter(GOOD), launch: fail });
    expect(launching.reason).toBe("the builder did not finish cleanly");
    expect(JSON.stringify(listEvents(db))).not.toContain("hunter2");
  });

  it("cannot choose the folder, the environment or a shell", async () => {
    vi.stubEnv("GH_TOKEN", "not-real");
    const recordFile = join(dir, "record.json");
    const adapter = madeUpAdapter({ ...GOOD, recordFile });
    const extra = { cwd: repo, env: process.env, shell: true };
    const launch: AgentAdapter["launch"] = (job) => ({ ...adapter.launch(job), ...extra });
    const { id, reason } = await run({ ...adapter, launch });
    expect(reason).toBeNull();
    const got = JSON.parse(readFileSync(recordFile, "utf8"));
    expect(got.cwd).toContain(id);
    expect(got.env).not.toContain("GH_TOKEN");
    expect(existsSync(join(repo, "src"))).toBe(false);
  });

  // The settings of a proof are the only way to the environment, and lead to nothing of others.
  it("cannot use a proof to choose the environment either", async () => {
    vi.stubEnv("GH_TOKEN", "not-real");
    const recordFile = join(dir, "record.json");
    const adapter = madeUpAdapter({ ...GOOD, recordFile });
    const proof: LimitsProof = {
      followsLinks: false,
      refuses: [],
      files: () => ({}),
      settings: () => ({ SCRIBBLE_MODE: "safe" }),
      questions: [{ args: ["--version"], check: () => ({ kind: "kept" }) }],
    };
    // Its own first line is no JSON, and with a proof every line counts.
    const strict = await run({ ...adapter, proof });
    expect(strict.reason).toBe("part of the builder's output was lost, so its limits are not proven");
    const { env, cwd } = JSON.parse(readFileSync(recordFile, "utf8"));
    expect(env).toContain("SCRIBBLE_MODE");
    expect(env).not.toContain("GH_TOKEN");
    expect(cwd).toContain(strict.id);

    rmSync(recordFile);
    for (const extra of [{ GH_TOKEN: "x" }, { NODE_OPTIONS: "x" }, process.env as Record<string, string>]) {
      const settings = () => ({ SCRIBBLE_MODE: "safe", ...extra });
      const { reason, committed } = await run({ ...adapter, proof: { ...proof, settings } });
      expect({ reason, committed }).toEqual({
        reason: "the builder did not prove its limits",
        committed: false,
      });
    }
    expect(existsSync(recordFile)).toBe(false);
  });
});
