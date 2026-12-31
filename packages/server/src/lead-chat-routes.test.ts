import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import { readyRegistry } from "../../core/src/agents/test-helpers.ts";
import { createLeadChatFixture, proposal } from "../../core/src/chat/lead-chat-test-helpers.ts";
import type { LeadChatRunner } from "../../core/src/chat/lead-chat.ts";
import { createPlan, listPlans, markPlanProposed } from "../../core/src/storage/plans.ts";
import { createPlanStarter, describePlan, type PlanningConfig } from "./plan-routes.ts";
import type { RunActions } from "./run-routes.ts";
import { buildServer } from "./server.ts";

const TOKEN = "test-token-abcdefghijklmnopqrstuvwxyz0123456789";
const PORT = 4397;
const headers = { host: `127.0.0.1:${PORT}`, authorization: `Bearer ${TOKEN}` };
const UNKNOWN = "00000000-0000-4000-8000-000000000000";
const KEY = "ghp_" + "a1B2".repeat(9);

const refuse = () => ({ ok: false as const, kind: "refused" as const, reason: "not in this test" });
const NO_RUNNER: RunActions = {
  start: refuse,
  stop: refuse,
  retry: refuse,
  cancel: async () => refuse(),
  check: refuse,
  approve: refuse,
  sendBack: refuse,
  difference: refuse,
  reviewState: () => null,
  final: { check: refuse, stopCheck: refuse, merge: refuse, drop: refuse },
};

let f: ReturnType<typeof createLeadChatFixture>;
let leadChat: LeadChatRunner;
let app: FastifyInstance;
let endPlanning: () => void;
beforeEach(async () => {
  f = createLeadChatFixture();
  const planning: PlanningConfig = {
    projectDir: f.repo,
    model: "opus",
    agents: await readyRegistry(),
    // A plan that is being made until the test ends it.
    start: (goal, template, team) => ({
      planId: createPlan(f.db, { goal, projectDir: f.repo, model: "opus", template, team }).id,
      done: new Promise<void>((resolve) => (endPlanning = resolve)),
    }),
  };
  const startPlan = createPlanStarter(f.db, planning);
  leadChat = f.makeRunner({ startPlan, describePlan: (id) => describePlan(f.db, planning, () => null, id) });
  app = buildServer({
    ...{ db: f.db, token: TOKEN, port: PORT, webDir: f.dir, runner: NO_RUNNER, leadChat },
    planning: { ...planning, startPlan },
  });
  await app.ready();
});
afterEach(async () => {
  await leadChat.stopRunning();
  await f.justChat.stopRunning();
  await app.close();
  f.db.close();
  f.cleanUp();
});

const post = (url: string, payload?: object) => app.inject({ method: "POST", url, headers, payload });
const get = (url: string) => app.inject({ method: "GET", url, headers });
const idle = async () => {
  for (let i = 0; i < 1000 && leadChat.running().length > 0; i++) await new Promise((r) => setTimeout(r, 10));
};
async function startChat(text = "a page"): Promise<string> {
  const res = await post("/api/lead-chats", { text, template: "web-dev" });
  expect(res.statusCode).toBe(202);
  await idle();
  return res.json<{ chatId: string }>().chatId;
}

describe("lead chat routes", () => {
  test("renames, pins and archives a chat, and checks what is asked", async () => {
    const id = await startChat();
    const put = (url: string, payload: object | string, type = "application/json") =>
      app.inject({ method: "PUT", url, headers: { ...headers, "content-type": type }, payload });
    const url = `/api/lead-chats/${id}`;
    expect((await put(url, { title: " My page ", pinned: true })).statusCode).toBe(200);
    expect((await get("/api/lead-chats")).json()).toMatchObject([{ title: "My page", pinned: true }]);
    for (const bad of [{}, { title: "  " }, { title: "x".repeat(101) }, { title: "a\0" }, { pin: true }]) {
      expect((await put(url, bad)).statusCode).toBe(400);
    }
    expect((await put(url, { title: KEY })).json()).toEqual({ error: expect.stringMatching(/key/) });
    expect((await put(url, "pinned", "text/plain")).statusCode).toBe(415);
    expect((await put(`/api/lead-chats/${UNKNOWN}`, { pinned: true })).statusCode).toBe(404);
    f.says(proposal());
    await post(`${url}/messages`, { text: "make it" });
    await idle();
    expect((await put(url, { archived: true })).statusCode).toBe(409); // its plan is being made
    endPlanning();
    expect(leadChat.list()).toMatchObject([{ archived: false }]);
  });

  test("in plan mode the page gets the whole written plan, and asks for the steps itself", async () => {
    f.says(proposal("What you get: a blue page"));
    const start = { text: "a page", template: "web-dev" };
    expect((await post("/api/lead-chats", { ...start, planMode: "yes" })).statusCode).toBe(400);
    const { chatId } = (await post("/api/lead-chats", { ...start, planMode: true })).json<{
      chatId: string;
    }>();
    await idle();
    const drafts = async () =>
      (await get(`/api/lead-chats/${chatId}`))
        .json<{ turns: { answer: { proposal: { draft: string | null } } }[] }>()
        .turns.map(({ answer }) => answer.proposal.draft);
    expect(await drafts()).toEqual(["What you get: a blue page"]);
    expect(listPlans(f.db, 50)).toEqual([]);
    expect((await post(`/api/lead-chats/${chatId}/plan`)).statusCode).toBe(202);
    expect(listPlans(f.db, 50)).toHaveLength(1);
    expect(await drafts()).toEqual([null]);
    const next = await post(`/api/lead-chats/${chatId}/messages`, { text: "bigger", planMode: true });
    expect(next.statusCode).toBe(202);
    await idle();
    expect(await drafts()).toEqual([null, "What you get: a blue page"]);
    endPlanning();
  });

  test("the user's team is checked, and goes with the chat into its plan", async () => {
    const writer = { name: "Text writer", description: "Writes friendly texts." };
    const team = { removedRoles: ["backend"], addedRoles: [writer] };
    const start = (change: object) =>
      app.inject({
        method: "POST",
        url: "/api/lead-chats",
        headers,
        payload: { text: "a page", template: "web-dev", team, ...change },
      });
    const refused = await start({ team: { ...team, removedRoles: ["reviewer"] } });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().error).toMatch(/does not have/);
    expect(leadChat.list()).toEqual([]);

    f.says(proposal());
    const { chatId } = (await start({})).json();
    await expect.poll(() => listPlans(f.db, 5).length, { timeout: 15_000 }).toBe(1);
    expect(listPlans(f.db, 5)[0]).toMatchObject({ team });
    expect(leadChat.get(chatId)).toMatchObject({ team });
    expect(f.runs()[0]!.prompt).toContain("Text writer");
    endPlanning();
  });

  test("a talk that ends in a plan", async () => {
    const id = await startChat();
    expect((await get(`/api/lead-chats/${id}`)).json()).toMatchObject({
      ...{ id, template: "web-dev", state: "ready" },
      turns: [{ text: "a page", answer: { choices: ["Blue", "Red"], proposal: null } }],
    });
    f.says(proposal());
    expect((await post(`/api/lead-chats/${id}/messages`, { text: "blue" })).statusCode).toBe(202);
    await idle();
    const planId = listPlans(f.db, 5)[0]!.id;
    const { turns } = (await get(`/api/lead-chats/${id}`)).json();
    // Exactly these fields: the goal written for the planner is not among them.
    expect(turns[1].answer.proposal).toEqual({
      summary: ["A blue page"],
      planId,
      planProblem: null,
      draft: null,
    });
    expect((await get("/api/lead-chats")).json()).toMatchObject([{ id, title: "a page", planIds: [planId] }]);
    expect((await post(`/api/lead-chats/${id}/plan`)).statusCode).toBe(409);
  });

  test("only one plan is made at a time, whoever asks", async () => {
    f.says(proposal());
    const id = await startChat();
    const direct = () => post("/api/plans", { goal: "another", template: "web-dev" });
    expect((await direct()).json()).toEqual({ error: "a plan is already being made" });
    const other = await startChat("b");
    const { turns } = (await get(`/api/lead-chats/${other}`)).json();
    expect(turns[0].answer.proposal).toMatchObject({
      planId: null,
      planProblem: "a plan is already being made",
    });
    endPlanning();
    await new Promise((r) => setTimeout(r, 0));
    const again = await post(`/api/lead-chats/${other}/plan`);
    expect(again.statusCode).toBe(202);
    expect(again.json()).toEqual({ planId: expect.any(String) });
    expect((await get(`/api/lead-chats/${id}`)).statusCode).toBe(200);
  });

  test("tells the Lead how far its plan is", async () => {
    f.says(proposal());
    const id = await startChat();
    const task = { id: "t1", goal: "Make the page" };
    markPlanProposed(f.db, listPlans(f.db, 5)[0]!.id, [task]);
    await post(`/api/lead-chats/${id}/messages`, { text: "how far?" });
    await idle();
    expect(f.runs()[1]!.prompt).toContain(
      '"status":"proposed","error":null,"tasks":[{"goal":"Make the page"}]',
    );
  });

  test("a stop", async () => {
    f.says(proposal(), ["--hang"]);
    const res = await post("/api/lead-chats", { text: "a", template: "web-dev" });
    const { chatId } = res.json<{ chatId: string }>();
    expect((await post(`/api/lead-chats/${chatId}/messages`, { text: "b" })).statusCode).toBe(409);
    expect((await post(`/api/lead-chats/${chatId}/stop`)).statusCode).toBe(202);
    await idle();
    expect((await post(`/api/lead-chats/${chatId}/stop`)).statusCode).toBe(409);
  });

  test.each([
    {},
    { text: "a" },
    { text: "", template: "web-dev" },
    { text: "a\0", template: "web-dev" },
    { text: "x".repeat(8001), template: "web-dev" },
    { text: "a", template: "just-chat" },
    { text: "a", template: "nope" },
    { text: "a", template: "web-dev", model: "opus" },
    { text: `my key ${KEY}`, template: "web-dev" },
  ])("refuses body %#", async (body) => {
    const res = await post("/api/lead-chats", body);
    expect(res.statusCode).toBe(400);
    expect(res.body).not.toContain(KEY);
    expect((await get("/api/lead-chats")).json()).toEqual([]);
  });

  test("only JSON, and only chats that exist", async () => {
    const url = "/api/lead-chats";
    const plain = { ...headers, "content-type": "text/plain" };
    expect((await app.inject({ method: "POST", url, headers: plain, payload: "{}" })).statusCode).toBe(415);
    for (const id of [UNKNOWN, "nope"]) {
      expect((await get(`${url}/${id}`)).statusCode).toBe(404);
      expect((await post(`${url}/${id}/messages`, { text: "a" })).statusCode).toBe(404);
      expect((await post(`${url}/${id}/stop`)).statusCode).toBe(404);
      expect((await post(`${url}/${id}/plan`)).statusCode).toBe(404);
    }
    const id = await startChat();
    expect((await post(`${url}/${id}/plan`, { force: true })).statusCode).toBe(400);
    expect((await post(`${url}/${id}/messages`, { text: `key ${KEY}` })).statusCode).toBe(400);
  });

  test.each([
    ["GET", ""],
    ["GET", `/${UNKNOWN}`],
    ["POST", ""],
    ["POST", `/${UNKNOWN}/messages`],
    ["POST", `/${UNKNOWN}/stop`],
    ["POST", `/${UNKNOWN}/plan`],
  ] as const)("%s %s needs the token and our own page", async (method, path) => {
    const url = `/api/lead-chats${path}`;
    const { host } = headers;
    expect((await app.inject({ method, url, headers: { host } })).statusCode).toBe(401);
    const evil = { ...headers, origin: "https://evil.example" };
    expect((await app.inject({ method, url, headers: evil })).statusCode).toBe(403);
  });
});
