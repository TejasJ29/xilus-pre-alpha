// The setting for how many agents work at the same time, with the real task runner and a made-up computer.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { readyRegistry } from "../../core/src/agents/test-helpers.ts";
import { removeFolder } from "../../core/src/remove-folder.ts";
import { createTaskRunner, type TaskRunner } from "../../core/src/run/task-runner.ts";
import { openDatabase, type Database } from "../../core/src/storage/db.ts";
import { listEvents } from "../../core/src/storage/events.ts";
import { buildServer } from "./server.ts";

const agents = await readyRegistry();
const token = "test-token-abcdefghijklmnopqrstuvwxyz";
const headers = { host: "127.0.0.1:4317", authorization: `Bearer ${token}` };
const url = "/api/agents-at-once";
const GB = 1024 ** 3;

let dir: string;
let db: Database;
let runner: TaskRunner;
let app: ReturnType<typeof buildServer>;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "agents-at-once-"));
  db = openDatabase(":memory:");
  const computer = () => ({ totalMemory: 16 * GB, freeMemory: 9 * GB, processors: 8 });
  runner = createTaskRunner(db, { worktreesRoot: join(dir, "work"), agents, agentsAtOnce: { computer } });
  const planning = { projectDir: "/unused", model: "opus" as const, agents };
  app = buildServer({ db, token, port: 4317, webDir: "/unused", planning, runner });
  await app.ready();
});
afterEach(async () => {
  await app.close();
  await runner.stopRunning();
  db.close();
  removeFolder(dir);
});
const put = (payload: object) => app.inject({ method: "PUT", url, headers, payload });

it("starts with automatic, and saves what the user chooses", async () => {
  const auto = { setting: "auto", now: 2, why: "allowance_unknown", working: 0, fits: 4, most: 8 };
  expect((await app.inject({ url, headers })).json()).toEqual(auto);
  const chosen = { ...auto, setting: 6, now: 6, why: "chosen" };
  expect((await put({ agents: 6 })).json()).toEqual(chosen);
  expect((await app.inject({ url, headers })).json()).toEqual(chosen);
  expect(listEvents(db, { type: "agents_at_once_set" })).toMatchObject([{ payload: { agents: 6 } }]);
  expect((await put({ agents: "auto" })).json()).toEqual(auto);
});

it("refuses anything else, and everybody without the token or from another page", async () => {
  for (const wrong of [0, 9, -1, 2.5, "3", "all", null, [3]]) {
    expect((await put({ agents: wrong })).statusCode, String(wrong)).toBe(400);
  }
  expect((await put({})).statusCode).toBe(400);
  expect((await put({ agents: 3, more: 1 })).statusCode).toBe(400);
  const { host } = headers;
  expect((await app.inject({ url, headers: { host } })).statusCode).toBe(401);
  const payload = { agents: 3 };
  expect((await app.inject({ method: "PUT", url, headers: { host }, payload })).statusCode).toBe(401);
  const foreign = { ...headers, origin: "https://example.com" };
  expect((await app.inject({ method: "PUT", url, headers: foreign, payload })).statusCode).toBe(403);
  expect(listEvents(db, { type: "agents_at_once_set" })).toEqual([]);
});
