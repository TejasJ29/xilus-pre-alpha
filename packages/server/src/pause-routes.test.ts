/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by these tests */
// What the page gets when the user's Claude allowance runs low: planning, chat, tasks and Continue.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { readyRegistry } from "../../core/src/agents/test-helpers.ts";
import { createChatFixture, settled } from "../../core/src/chat/test-helpers.ts";
import { WAIT, World } from "../../core/src/run/plan-test-helpers.ts";
import { goOnAnyway, recordReadings } from "../../core/src/storage/allowance.ts";
import { changeTaskStatus, getTask } from "../../core/src/storage/tasks.ts";
import { createLeadRunner } from "./plan-routes.ts";
import { buildServer } from "./server.ts";

const agents = await readyRegistry();
const PORT = 43170;
const headers = {
  host: `127.0.0.1:${PORT}`,
  authorization: "Bearer secret",
  "content-type": "application/json",
};
const REFUSED = { match: [], allowance: { five_hour: 1, status: "rejected" }, exit: 1 };

let world: World;
let dir: string;
let closeAll: (() => Promise<unknown>)[];
beforeEach(() => {
  world = new World();
  dir = mkdtempSync(join(tmpdir(), "pause-routes-"));
  closeAll = [];
});
afterEach(async () => {
  for (const close of closeAll) await close();
  await world.close();
  rmSync(dir, { recursive: true, force: true });
});

function report(percent: number): string {
  const resetsAt = new Date(Date.now() + 3_600_000).toISOString();
  const reading = { window: "five_hour" as const, percent, rejected: false, resetsAt };
  recordReadings(world.db, { agentId: "x" }, [reading]);
  return resetsAt;
}

// A server with a fake lead and a fake chat. `actions` is what both do (see fake-claude.mjs).
function setup(actions: object[] = []) {
  const { db } = world;
  const chatFixture = createChatFixture();
  writeFileSync(chatFixture.files.actions, JSON.stringify(actions));
  const chat = chatFixture.makeRunner(db);
  const fixtures = join(import.meta.dirname, "..", "..", "core", "src", "runner", "fixtures");
  const file = join(dir, "lead.json");
  writeFileSync(file, JSON.stringify(actions));
  const prefixArgs = [
    ...[
      join(fixtures, "fake-claude.mjs"),
      "--fixture",
      join(fixtures, "..", "..", "review", "fixtures", "pass.jsonl"),
    ],
    ...["--actions", file],
  ];
  const planning = { projectDir: world.repo, model: "opus" as const, agents };
  const lead = createLeadRunner(db, planning, process.execPath, { prefixArgs });
  const runner = world.runner({ builder: { alpha: { "src/alpha.txt": "a\n" } } });
  const app = buildServer({
    ...{ db, token: "secret", port: PORT, webDir: dir, runner, chat },
    planning: {
      ...{ ...planning, start: lead.start, finalView: runner.final.view },
      ...{ pausedView: runner.pausedView, isRetryWaiting: runner.isRetryWaiting },
    },
  });
  closeAll.push(
    () => app.close(),
    () => lead.stopRunning(),
    () => chat.stopRunning(),
    async () => {
      chatFixture.db.close();
      chatFixture.cleanUp();
    },
  );
  const post = (url: string, payload: object = {}) => app.inject({ method: "POST", url, headers, payload });
  const get = async (url: string) => (await app.inject({ method: "GET", url, headers })).json();
  return { app, runner, chat, post, get };
}
const goal = { goal: "make it nice", template: "web-dev" };

it("refuses a new plan and a chat message, with the reason and the time", async () => {
  const { post, get } = setup();
  const pausedUntil = report(91);
  const error = expect.stringMatching(/^paused: 91% of your 5-hour Claude allowance is used/) as unknown;
  for (const answer of [await post("/api/plans", goal), await post("/api/chats", { text: "hello" })]) {
    expect(answer.statusCode).toBe(409);
    expect(answer.json()).toEqual({ error, pausedUntil });
  }
  expect(await get("/api/plans")).toEqual([]); // no failed plan is left behind
  expect(await get("/api/chats")).toEqual([]);
});

it("shows a plan as paused, and not just failed, when Claude refused in the middle", async () => {
  const { post, get } = setup([REFUSED]);
  const { planId } = (await post("/api/plans", goal)).json() as { planId: string };
  await expect.poll(async () => (await get(`/api/plans/${planId}`)).status).toBe("failed");
  const plan = await get(`/api/plans/${planId}`);
  expect(plan.error).toMatch(/^paused: Claude refused|^paused: 100%/);
  expect(plan.paused).toMatchObject({ window: "five_hour", until: expect.any(String) as unknown });
});

it("a lead that finished badly without a pause is an ordinary failure", async () => {
  const { post, get } = setup([{ match: [], exit: 1 }]);
  const { planId } = (await post("/api/plans", goal)).json() as { planId: string };
  await expect.poll(async () => (await get(`/api/plans/${planId}`)).status).toBe("failed");
  expect(await get(`/api/plans/${planId}`)).toMatchObject({
    paused: null,
    error: "the lead agent did not finish cleanly",
  });
});

it("a chat that Claude refused in the middle says so, and one that finished well counts", async () => {
  const first = setup([REFUSED]);
  const { chatId } = (await first.post("/api/chats", { text: "hello" })).json() as { chatId: string };
  const refused = await settled(first.chat, chatId);
  expect(refused.turns[0]).toMatchObject({
    state: "failed",
    reason: expect.stringMatching(/^paused: /) as unknown,
    pausedUntil: expect.any(String) as unknown,
  });
  goOnAnyway(world.db);
  const second = setup([{ match: [], allowance: { five_hour: 0.93 } }]);
  const again = (await second.post("/api/chats", { text: "hello" })).json() as { chatId: string };
  expect(await settled(second.chat, again.chatId)).toMatchObject({ state: "ready" });
});

it("shows paused tasks, and POST /api/continue lets them go on when the pause is over", async () => {
  const { app, runner, post, get } = setup();
  const planId = world.plan();
  const id = world.task(planId, "alpha");
  runner.start(planId);
  const pausedUntil = report(91); // before the builder really begins
  const live = async () => ((await get(`/api/plans/${planId}`)) as { liveTasks: object[] }).liveTasks[0];
  await expect.poll(live).toMatchObject({
    status: "blocked",
    paused: { percent: 91, limit: 90, until: pausedUntil, goesOn: "by_itself", why: null },
  });

  const refused = await post("/api/continue");
  expect(refused.statusCode).toBe(409);
  expect(refused.json()).toMatchObject({ pausedUntil });
  expect((await post("/api/continue", { all: true })).statusCode).toBe(400);
  const { host } = headers;
  const stranger = await app.inject({ method: "POST", url: "/api/continue", headers: { host } });
  expect(stranger.statusCode).toBe(401);

  report(80); // just lower: the pause stays
  expect((await post("/api/continue")).statusCode).toBe(409);
  await runner.stopRunning(); // after a restart it waits for Continue
  goOnAnyway(world.db);
  const next = setup();
  const answer = await next.post("/api/continue");
  expect(answer.statusCode).toBe(202);
  expect(answer.json()).toEqual({ goingOn: [id], plans: [], cannot: [] });
  await expect.poll(() => getTask(world.db, id)!.status, WAIT).toBe("review");
});

it("shows that a new try waits, also after the page was loaded again", async () => {
  const { runner, post, get } = setup();
  const planId = world.plan();
  const id = world.task(planId, "alpha");
  changeTaskStatus(world.db, id, "claimed");
  changeTaskStatus(world.db, id, "blocked", { reason: "you stopped it" });
  const live = async () => ((await get(`/api/plans/${planId}`)) as { liveTasks: object[] }).liveTasks[0];
  expect(await live()).toMatchObject({ status: "blocked", retryWaiting: false });
  report(91);
  expect(runner.retry(id)).toMatchObject({ ok: true, queued: true });
  expect(await live()).toMatchObject({ status: "blocked", retryWaiting: true });
  goOnAnyway(world.db);
  expect((await post("/api/continue")).statusCode).toBe(202);
  await expect.poll(live, WAIT).toMatchObject({ status: "review", retryWaiting: false });
});
