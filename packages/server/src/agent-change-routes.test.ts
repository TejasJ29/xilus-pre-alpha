/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by these tests */
// The route that gives a step to another agent, and what the plan then shows. A real runner, no real agent.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { readyRegistry } from "../../core/src/agents/test-helpers.ts";
import type { AgentRegistry } from "../../core/src/agents/registry.ts";
import { removeFolder } from "../../core/src/remove-folder.ts";
import { createTaskRunner, type TaskRunner } from "../../core/src/run/task-runner.ts";
import { openDatabase, type Database } from "../../core/src/storage/db.ts";
import { closeProposedPlan, createPlan, markPlanProposed } from "../../core/src/storage/plans.ts";
import { insertTask } from "../../core/src/storage/tasks.ts";
import { describePlan } from "./plan-routes.ts";
import { buildServer } from "./server.ts";

const token = "test-token-abcdefghijklmnopqrstuvwxyz";
const own = { host: "127.0.0.1:4317", authorization: `Bearer ${token}` };
const fixtures = join(import.meta.dirname, "../../core/src/runner/fixtures");
const HAIKU = "claude-haiku";
const SONNET = "claude-sonnet";

let dir: string;
let db: Database;
let agents: AgentRegistry;
let runner: TaskRunner;
let app: ReturnType<typeof buildServer>;
let planId: string;
let id: string;
let planning: Parameters<typeof describePlan>[1] & {
  projectDir: string;
  model: "opus";
  agents: AgentRegistry;
};

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "agent-change-"));
  const projectDir = join(dir, "project");
  mkdirSync(projectDir);
  const git = (...args: string[]) => spawnSync("git", ["-C", projectDir, ...args]);
  git("init", "-q");
  const who = ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false"];
  git(...who, "commit", "-q", "--allow-empty", "-m", "first");
  db = openDatabase(":memory:");
  agents = await readyRegistry();
  const actions = join(dir, "actions.json");
  writeFileSync(actions, JSON.stringify([{ match: "a", hang: true }]));
  const fake = [join(fixtures, "fake-claude.mjs"), "--fixture", join(fixtures, "builder.jsonl")];
  runner = createTaskRunner(db, {
    worktreesRoot: join(dir, "data", "worktrees"),
    agents,
    agentsAtOnce: { setting: 3 },
    command: process.execPath,
    extras: { prefixArgs: [...fake, "--actions", actions] },
    shadow: { command: join(dir, "no-shadow-agent"), extras: {} },
  });
  planning = { projectDir, model: "opus", agents, pausedView: runner.pausedView };
  app = buildServer({
    ...{ db, token, port: 4317, webDir: "/unused", runner },
    planning: { ...planning, isRetryWaiting: runner.isRetryWaiting },
  });
  await app.ready();
  planId = createPlan(db, { goal: "g", projectDir, model: "opus" }).id;
  markPlanProposed(db, planId, []);
  closeProposedPlan(db, planId, 1, "approved");
  const task = { goal: "a", allowedFiles: ["a.txt"], acceptanceTest: "t", assignedAgent: HAIKU };
  id = insertTask(db, task, null, { planId }).id;
});
afterEach(async () => {
  await runner.stopRunning();
  await app.close();
  db.close();
  removeFolder(dir);
});

const seen = { agent: HAIKU, status: "todo", commit: null };
const give = (payload: unknown, headers: Record<string, string> = own, taskId = id) =>
  app.inject({
    ...{ method: "POST", url: `/api/tasks/${taskId}/agent` },
    headers: { "content-type": "application/json", ...headers },
    payload: JSON.stringify(payload),
  });
const live = async () =>
  (await app.inject({ url: `/api/plans/${planId}`, headers: own })).json().liveTasks[0] as Record<
    string,
    unknown
  >;

it("gives a step to another agent, before it began and after it was stopped", async () => {
  expect(await live()).toMatchObject({ assignedAgent: HAIKU, agentProblem: null, agentChange: null });
  const first = await give({ agent: SONNET, seen });
  expect([first.statusCode, first.json()]).toEqual([200, { startsAnew: false }]);
  expect(await live()).toMatchObject({
    ...{ status: "todo", assignedAgent: SONNET, agentProblem: null },
    agentChange: { from: HAIKU, to: SONNET, hasBegun: false },
  });

  runner.start(planId);
  const busy = await give({ agent: HAIKU, seen: { agent: SONNET, status: "claimed", commit: null } });
  expect(busy.statusCode).toBe(409);
  expect(busy.json().error).toMatch(/stop it first/);
  runner.stop(id);
  await expect.poll(async () => (await live()).status, { timeout: 10_000 }).toBe("blocked");
  await expect.poll(() => runner.running(), { timeout: 10_000 }).toEqual([]);
  const again = await give({ agent: HAIKU, seen: { agent: SONNET, status: "blocked", commit: null } });
  expect([again.statusCode, again.json()]).toEqual([202, { startsAnew: true, queued: false }]);
  expect(await live()).toMatchObject({ status: "claimed", assignedAgent: HAIKU });
});

it("says why the agent of a step cannot work on it now, also to the Lead in the chat", async () => {
  agents.setSwitch(HAIKU, false);
  const agentProblem = "the agent claude-haiku cannot be used: it is switched off";
  expect(await live()).toMatchObject({ status: "todo", agentProblem });
  expect(describePlan(db, planning, () => null, planId)?.tasks[0]).toMatchObject({
    ...{ step: 1, agent: HAIKU, agentProblem },
  });
  const off = await give({ agent: "claude-opus", seen });
  expect(off.statusCode).toBe(200);
  expect(await live()).toMatchObject({ agentProblem: null });
  expect(describePlan(db, planning, () => null, planId)?.tasks[0]).toMatchObject({ agent: "claude-opus" });
});

it("refuses an old screen, an agent that is off and everything that is not a proper request", async () => {
  agents.setSwitch("claude-opus", false);
  expect((await give({ agent: "claude-opus", seen })).json().error).toMatch(/it is switched off/);
  expect((await give({ agent: SONNET, seen: { ...seen, agent: "claude-opus" } })).statusCode).toBe(409);
  for (const body of [
    {},
    { agent: SONNET },
    { agent: SONNET, seen: { ...seen, status: "asleep" } },
    { agent: SONNET, seen: { ...seen, commit: "HEAD" } },
    { agent: SONNET, seen, goal: "something else" },
    { agent: "x".repeat(41), seen },
    [],
  ]) {
    expect((await give(body)).statusCode, JSON.stringify(body)).toBe(400);
  }
  const good = { agent: SONNET, seen };
  expect((await give(good, { host: own.host })).statusCode).toBe(401);
  expect((await give(good, { ...own, host: "evil.com" })).statusCode).toBe(403);
  expect((await give(good, { ...own, origin: "http://evil.com" })).statusCode).toBe(403);
  expect((await give(good, { ...own, "content-type": "text/plain" })).statusCode).toBe(415);
  expect((await give(good, own, "00000000-0000-0000-0000-000000000000")).statusCode).toBe(404);
  expect((await give(good, own, "nope")).statusCode).toBe(404);
  expect(await live()).toMatchObject({ assignedAgent: HAIKU, agentChange: null });
});
