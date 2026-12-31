// What the agent of one step did: only for the user's own page, and only what may be shown.
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it } from "vitest";
import { readyRegistry } from "../../core/src/agents/test-helpers.ts";
import { createTaskRunner, type TaskRunner } from "../../core/src/run/task-runner.ts";
import { openDatabase, type Database } from "../../core/src/storage/db.ts";
import { saveEvent } from "../../core/src/storage/events.ts";
import { createTask } from "../../core/src/storage/tasks.ts";
import { buildServer } from "./server.ts";

const agents = await readyRegistry();
const token = "test-token-abcdefghijklmnopqrstuvwxyz";
const headers = { host: "127.0.0.1:4317", authorization: `Bearer ${token}` };

let db: Database;
let runner: TaskRunner;
let app: ReturnType<typeof buildServer>;
let url: string;
beforeEach(async () => {
  db = openDatabase(":memory:");
  runner = createTaskRunner(db, { worktreesRoot: "/unused", agents });
  const planning = { projectDir: "/unused", model: "opus" as const, agents };
  app = buildServer({ db, token, port: 4317, webDir: "/unused", planning, runner });
  await app.ready();
  const task = { goal: "Make the menu", allowedFiles: ["a"], acceptanceTest: "t", assignedAgent: "opus" };
  const { id } = createTask(db, task);
  saveEvent(db, { type: "agent_message", taskId: id, agentId: "opus", payload: { text: "Hello" } });
  url = `/api/tasks/${id}/log`;
});
afterEach(async () => {
  await app.close();
  await runner.stopRunning();
  db.close();
});
const status = async (path: string, more = headers as Record<string, string>) =>
  (await app.inject({ url: path, headers: more })).statusCode;

it("gives the lines of the step", async () => {
  const answer = (await app.inject({ url, headers })).json();
  expect(answer).toEqual({
    lines: [{ id: expect.any(Number), at: expect.any(String), kind: "says", text: "Hello" }],
    before: null,
  });
  const { id } = answer.lines[0];
  expect((await app.inject({ url: `${url}?before=${id}`, headers })).json().lines).toEqual([]);
});

it("refuses anything else, and everybody without the token", async () => {
  for (const more of ["?before=x", "?before=-1", "?limit=9"]) expect(await status(url + more)).toBe(400);
  expect(await status("/api/tasks/plan:1/log")).toBe(400);
  expect(await status(`/api/tasks/${randomUUID()}/log`)).toBe(404);
  expect(await status(url, { host: headers.host })).toBe(401);
});
