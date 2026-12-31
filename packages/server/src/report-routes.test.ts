import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it } from "vitest";
import { readyRegistry } from "../../core/src/agents/test-helpers.ts";
import { createTaskRunner, type TaskRunner } from "../../core/src/run/task-runner.ts";
import { openDatabase, type Database } from "../../core/src/storage/db.ts";
import { createPlan } from "../../core/src/storage/plans.ts";
import { buildServer } from "./server.ts";

const agents = await readyRegistry();
const token = "test-token-abcdefghijklmnopqrstuvwxyz";
const headers = { host: "127.0.0.1:4317", authorization: `Bearer ${token}` };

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
const get = (url: string, more: Record<string, string> = headers) => app.inject({ url, headers: more });

it("gives the report of a job and what a step usually takes", async () => {
  const { id } = createPlan(db, { goal: "A shop", projectDir: "/p", model: "opus" });
  const report = await get(`/api/plans/${id}/report`);
  expect(report.json()).toMatchObject({ title: "A shop", end: null, steps: [], workers: [] });
  expect((await get("/api/usual-step")).json()).toEqual({ usual: null });
});

it("refuses anything else, and everybody without the token", async () => {
  expect((await get("/api/plans/x/report")).statusCode).toBe(400);
  expect((await get(`/api/plans/${randomUUID()}/report?x=1`)).statusCode).toBe(400);
  expect((await get(`/api/plans/${randomUUID()}/report`)).statusCode).toBe(404);
  expect((await get("/api/usual-step?x=1")).statusCode).toBe(400);
  for (const url of [`/api/plans/${randomUUID()}/report`, "/api/usual-step"])
    expect((await get(url, { host: headers.host })).statusCode).toBe(401);
});
