// What the office asks for again and again: only facts, and only for the user's own page.
import { resolve } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { readyRegistry } from "../../core/src/agents/test-helpers.ts";
import { createTaskRunner, type TaskRunner } from "../../core/src/run/task-runner.ts";
import { openDatabase, type Database } from "../../core/src/storage/db.ts";
import { saveEvent } from "../../core/src/storage/events.ts";
import {
  changeTaskStatus,
  createTask,
  recordTaskStarted,
  setTaskWorkspace,
} from "../../core/src/storage/tasks.ts";
import { buildServer } from "./server.ts";

const agents = await readyRegistry();
const token = "test-token-abcdefghijklmnopqrstuvwxyz";
const headers = { host: "127.0.0.1:4317", authorization: `Bearer ${token}` };
const url = "/api/activity";

let db: Database;
let runner: TaskRunner;
let app: ReturnType<typeof buildServer>;
beforeEach(async () => {
  db = openDatabase(":memory:");
  runner = createTaskRunner(db, { worktreesRoot: "/unused", agents });
  const planning = { projectDir: "/unused", model: "opus" as const, agents };
  app = buildServer({ db, token, port: 4317, webDir: "/unused", planning, runner });
  await app.ready();
});
afterEach(async () => {
  await app.close();
  await runner.stopRunning();
  db.close();
});

function working(): string {
  const task = { goal: "Make the menu", allowedFiles: ["a"], acceptanceTest: "t", assignedAgent: "opus" };
  const { id } = createTask(db, task);
  changeTaskStatus(db, id, "claimed");
  setTaskWorkspace(db, id, { branch: `task/${id}`, worktreePath: resolve("/work", id) });
  recordTaskStarted(db, id, {});
  return id;
}

it("says what each agent at work does, without the content", async () => {
  expect((await app.inject({ url, headers })).json()).toEqual([]);
  const taskId = working();
  expect((await app.inject({ url, headers })).json()).toEqual([]); // it has only just begun
  const input = { file_path: resolve("/work", taskId, "menu.html"), content: "<h1>Hidden words</h1>" };
  saveEvent(db, { type: "tool_called", agentId: "opus", taskId, payload: { tool: "Write", input } });
  const answer = await app.inject({ url, headers });
  const at = expect.any(String);
  expect(answer.json()).toEqual([{ taskId, kind: "writes", file: "menu.html", at }]);
  expect(answer.body).not.toMatch(/Hidden|work/);
});

it("refuses anything else, and everybody without the token or from another page", async () => {
  expect((await app.inject({ url: `${url}?taskId=1`, headers })).statusCode).toBe(400);
  expect((await app.inject({ url, headers: { host: headers.host } })).statusCode).toBe(401);
  const foreign = { ...headers, origin: "https://example.com" };
  expect((await app.inject({ url, headers: foreign })).statusCode).toBe(403);
});
