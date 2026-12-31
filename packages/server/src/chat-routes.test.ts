import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import { createChatFixture, settled } from "../../core/src/chat/test-helpers.ts";
import { readyRegistry } from "../../core/src/agents/test-helpers.ts";
import { createAttachments } from "../../core/src/storage/attachments.ts";
import { listPlans } from "../../core/src/storage/plans.ts";
import type { RunActions } from "./run-routes.ts";
import { buildServer } from "./server.ts";

const TOKEN = "test-token-abcdefghijklmnopqrstuvwxyz0123456789";
const PORT = 4398;
const headers = { host: `127.0.0.1:${PORT}`, authorization: `Bearer ${TOKEN}` };
const UNKNOWN = "00000000-0000-4000-8000-000000000000";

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

let f: ReturnType<typeof createChatFixture>;
let app: FastifyInstance;
beforeEach(async () => {
  f = createChatFixture();
  const attachments = createAttachments(join(f.dir, "attachments"));
  const agents = await readyRegistry();
  app = buildServer({
    db: f.db,
    token: TOKEN,
    port: PORT,
    webDir: f.dir,
    planning: { projectDir: "/unused", model: "opus", agents },
    runner: NO_RUNNER,
    chat: f.runner,
    attachments,
  });
  await app.ready();
});
afterEach(async () => {
  await f.runner.stopRunning();
  await app.close();
  f.cleanUp();
});

const post = (url: string, payload?: object) => app.inject({ method: "POST", url, headers, payload });
const get = (url: string) => app.inject({ method: "GET", url, headers });

async function startChat(text = "hi"): Promise<string> {
  const res = await post("/api/chats", { text });
  expect(res.statusCode).toBe(202);
  return res.json<{ chatId: string }>().chatId;
}

describe("chat routes", () => {
  test("renames and archives a chat, and checks what is asked", async () => {
    const id = await startChat();
    await settled(f.runner, id);
    const put = (url: string, payload: object | string, type = "application/json") =>
      app.inject({ method: "PUT", url, headers: { ...headers, "content-type": type }, payload });
    const url = `/api/chats/${id}`;
    expect((await put(url, { title: "Talk", archived: true })).statusCode).toBe(200);
    expect((await get("/api/chats")).json()).toMatchObject([{ title: "Talk", archived: true }]);
    expect((await put(url, { archived: "no" })).statusCode).toBe(400);
    expect((await put(url, { title: "ghp_" + "a1B2".repeat(9) })).statusCode).toBe(400);
    expect((await put(url, "x", "text/plain")).statusCode).toBe(415);
    expect((await put(`/api/chats/${UNKNOWN}`, { pinned: true })).statusCode).toBe(404);
  });

  test("start, read, continue and list a chat", async () => {
    const id = await startChat("first question");
    await settled(f.runner, id);
    expect((await post(`/api/chats/${id}/messages`, { text: "second" })).statusCode).toBe(202);
    await settled(f.runner, id);

    const chat = (await get(`/api/chats/${id}`)).json();
    expect(chat).toMatchObject({ id, state: "ready", reason: null });
    expect(chat.turns.map((t: { text: string }) => t.text)).toEqual(["first question", "second"]);
    expect((await get("/api/chats")).json()).toMatchObject([{ id, title: "first question" }]);
    expect((await get("/api/plans")).json()).toEqual([]);
  });

  test("409 while answering or when two run, 202 to stop", async () => {
    f.fake({ args: ["--hang"] });
    const id = await startChat();
    const again = await post(`/api/chats/${id}/messages`, { text: "more" });
    expect(again.statusCode).toBe(409);
    expect(again.json()).toEqual({ error: "the chat is still answering" });
    await startChat();
    expect((await post("/api/chats", { text: "third" })).statusCode).toBe(409);
    expect((await get(`/api/chats/${id}`)).json()).toMatchObject({ state: "answering" });

    expect((await post(`/api/chats/${id}/stop`)).statusCode).toBe(202);
    await settled(f.runner, id);
    expect((await get(`/api/chats/${id}`)).json()).toMatchObject({
      state: "failed",
      reason: "stopped by the user",
    });
    expect((await post(`/api/chats/${id}/stop`, {})).statusCode).toBe(409);
  });

  test("two messages at once: one is taken, one is refused", async () => {
    const id = await startChat();
    await settled(f.runner, id);
    f.fake({ args: ["--hang"] });
    const url = `/api/chats/${id}/messages`;
    const answers = await Promise.all([post(url, { text: "a" }), post(url, { text: "b" })]);
    expect(answers.map((r) => r.statusCode).sort()).toEqual([202, 409]);
    expect(f.runner.get(id)!.turns).toHaveLength(2);
  });

  test("404 for unknown and badly formed ids", async () => {
    for (const id of [UNKNOWN, "nope"]) {
      const answers = [
        await get(`/api/chats/${id}`),
        await post(`/api/chats/${id}/messages`, { text: "hi" }),
        await post(`/api/chats/${id}/stop`),
      ];
      for (const res of answers) {
        expect(res.statusCode).toBe(404);
        expect(res.json()).toEqual({ error: "not found" });
      }
    }
  });

  test("400 for unknown fields and bad text, and nothing is stored", async () => {
    const bad = [
      {},
      { text: "" },
      { text: "   " },
      { text: "x".repeat(8001) },
      { text: "a\0b" },
      { text: 5 },
      { text: "hi", model: "opus" },
      { text: "hi", tools: ["Bash"] },
    ];
    for (const body of bad) {
      expect((await post("/api/chats", body)).statusCode).toBe(400);
      expect((await post(`/api/chats/${UNKNOWN}/messages`, body)).statusCode).toBe(400);
    }
    expect((await post(`/api/chats/${UNKNOWN}/stop`, { force: true })).statusCode).toBe(400);
    expect(f.runner.list()).toEqual([]);
    expect(listPlans(f.db, 50)).toEqual([]);
  });

  test("the longest text is accepted, also fully escaped", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/chats",
      headers: { ...headers, "content-type": "application/json" },
      payload: `{"text":"${"\\u0078".repeat(8000)}"}`,
    });
    expect(res.statusCode).toBe(202);
  });

  test("JSON only", async () => {
    for (const url of ["/api/chats", `/api/chats/${UNKNOWN}/messages`]) {
      for (const type of ["text/plain", undefined]) {
        const res = await app.inject({
          method: "POST",
          url,
          headers: type ? { ...headers, "content-type": type } : headers,
          payload: '{"text":"hi"}',
        });
        expect(res.statusCode).toBe(415);
      }
    }
  });

  test("every route needs the token, the right host and the right origin", async () => {
    const routes = [
      ["GET", "/api/chats"],
      ["GET", `/api/chats/${UNKNOWN}`],
      ["POST", "/api/chats"],
      ["POST", `/api/chats/${UNKNOWN}/messages`],
      ["POST", `/api/chats/${UNKNOWN}/stop`],
    ] as const;
    for (const [method, url] of routes) {
      const send = async (sent: Record<string, string>) =>
        (await app.inject({ method, url, headers: sent })).statusCode;
      expect(await send({ host: headers.host })).toBe(401);
      expect(await send({ ...headers, host: "evil.example" })).toBe(403);
      expect(await send({ ...headers, origin: "http://evil.example" })).toBe(403);
    }
    expect(f.runner.list()).toEqual([]);
  });
});

test("a file is sent first, and then named in the message", async () => {
  const data = Buffer.from("some words").toString("base64");
  const upload = await post("/api/attachments", { name: "a.txt", data });
  expect(upload.statusCode).toBe(201);
  const file = upload.json<{ id: string }>();
  expect(file).toMatchObject({ name: "a.txt", kind: "text", size: 10 });
  const got = await app.inject({ method: "GET", url: `/api/attachments/${file.id}`, headers });
  expect([got.body, got.headers["content-type"]]).toEqual(["some words", "application/octet-stream"]);

  expect((await post("/api/attachments", { name: "a", data: "not base64!" })).statusCode).toBe(400);
  const program = Buffer.from([0x4d, 0x5a, 0]).toString("base64");
  expect((await post("/api/attachments", { name: "a.exe", data: program })).json().error).toMatch(/pictures/);
  const { host } = headers;
  const secret = await app.inject({ url: `/api/attachments/${file.id}`, headers: { host } });
  expect(secret.statusCode).toBe(401);
  expect((await app.inject({ url: "/api/attachments/..%2Fapp", headers })).statusCode).toBe(404);

  expect((await post("/api/chats", { text: "look", files: [UNKNOWN] })).json().error).toMatch(/not there/);
  expect((await post("/api/chats", { text: "look", files: Array(6).fill(file.id) })).statusCode).toBe(400);
  const started = await post("/api/chats", { text: "look", files: [file.id] });
  expect(started.statusCode).toBe(202);
  expect(f.runner.get(started.json<{ chatId: string }>().chatId)!.turns[0]!.files).toEqual([file]);
});
