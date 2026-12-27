import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { readyRegistry } from "../../core/src/agents/test-helpers.ts";
import { recordReadings } from "../../core/src/storage/allowance.ts";
import { openDatabase, type Database } from "../../core/src/storage/db.ts";
import { saveEvent } from "../../core/src/storage/events.ts";
import type { RunActions } from "./run-routes.ts";
import { buildServer } from "./server.ts";

const TOKEN = "test-token-abcdefghijklmnopqrstuvwxyz0123456789";
const PORT = 4398;
const auth = { authorization: `Bearer ${TOKEN}` };
const goodHost = { host: `127.0.0.1:${PORT}` };
const NOW = new Date("2026-06-10T12:00:00.000Z");
const HOUR = 60 * 60 * 1000;

// No web folder: the page is not needed for the API tests.
const webDir = join(import.meta.dirname, "..", "..", "..", ".tmp", "usage-no-web");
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

let db: Database;
let app: FastifyInstance;

beforeEach(async () => {
  // Only Date is faked, so the server still runs normally while the event times are controlled.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  db = openDatabase(":memory:");
  const agents = await readyRegistry();
  app = buildServer({
    db,
    token: TOKEN,
    port: PORT,
    webDir,
    planning: { projectDir: "/unused", model: "opus", agents },
    runner: NO_RUNNER,
  });
  await app.ready();
});

afterEach(async () => {
  await app.close();
  vi.useRealTimers();
});

// Saves a usage_recorded event as if it had happened `hoursAgo` before NOW.
function usageHoursAgo(hoursAgo: number, outputTokens: number, taskId: string | null = null): void {
  vi.setSystemTime(new Date(NOW.getTime() - hoursAgo * HOUR));
  saveEvent(db, {
    type: "usage_recorded",
    agentId: "builder-1",
    taskId,
    payload: { costUsd: 0.02, usage: { input_tokens: 1, output_tokens: outputTokens } },
  });
  vi.setSystemTime(NOW);
}

function getUsage(url = "/api/usage") {
  return app.inject({ method: "GET", url, headers: { ...goodHost, ...auth } });
}

describe("GET /api/usage", () => {
  test("days defaults to 1: the last 24 hours, with the window in the answer", async () => {
    usageHoursAgo(1, 10, "t1"); // inside
    usageHoursAgo(25, 1000); // outside the default window

    const res = await getUsage();
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({
      reportedRuns: 1,
      outputTokens: 10,
      inputTokens: 1,
      since: "2026-06-09T12:00:00.000Z",
      until: "2026-06-10T12:00:00.000Z",
    });
    expect(body.byTask).toEqual([expect.objectContaining({ taskId: "t1", outputTokens: 10 })]);
    expect(body.byAgent).toEqual([expect.objectContaining({ agentId: "builder-1", reportedRuns: 1 })]);
  });

  test("days=2 and days=90 widen the window", async () => {
    usageHoursAgo(25, 7);
    usageHoursAgo(24 * 80, 3);

    expect((await getUsage("/api/usage?days=2")).json()).toMatchObject({ reportedRuns: 1, outputTokens: 7 });
    const wide = await getUsage("/api/usage?days=90");
    expect(wide.json()).toMatchObject({
      reportedRuns: 2,
      outputTokens: 10,
      since: "2026-03-12T12:00:00.000Z",
    });
  });

  test("an empty log answers with zeros", async () => {
    expect((await getUsage()).json()).toMatchObject({ reportedRuns: 0, costUsd: 0, byAgent: [], byTask: [] });
  });

  test.each([
    "?days=0",
    "?days=91",
    "?days=1.5",
    "?days=-1",
    "?days=abc",
    "?days=",
    "?days=1000",
    "?days=1&days=2",
  ])("bad days value %s gives 400", async (query) => {
    expect((await getUsage(`/api/usage${query}`)).statusCode).toBe(400);
  });

  test("an unknown query field gives 400", async () => {
    expect((await getUsage("/api/usage?days=1&limit=5")).statusCode).toBe(400);
  });

  test("a missing token gives 401", async () => {
    const res = await app.inject({ method: "GET", url: "/api/usage", headers: goodHost });
    expect(res.statusCode).toBe(401);
  });

  test("a wrong host gives 403, as for every other route", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/usage",
      headers: { ...auth, host: "evil.example" },
    });
    expect(res.statusCode).toBe(403);
  });
});

describe("the allowance routes", () => {
  const defaults = { five_hour: 90, seven_day: 95 };
  const resetsAt = new Date(NOW.getTime() + HOUR).toISOString();
  const full = () =>
    recordReadings(db, { agentId: "builder-1" }, [
      { window: "five_hour", percent: 93, rejected: false, resetsAt },
    ]);
  const call = (method: "GET" | "PUT" | "POST", url: string, body?: string, headers = {}) =>
    app.inject({
      method,
      url,
      headers: {
        ...goodHost,
        ...auth,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...headers,
      },
      payload: body,
    });
  const put = (body: unknown) => call("PUT", "/api/allowance/limits", JSON.stringify(body));

  test("GET gives the windows, the limits and the pause", async () => {
    expect((await call("GET", "/api/allowance")).json()).toEqual({
      windows: [],
      limits: defaults,
      pause: null,
    });
    full();
    expect((await call("GET", "/api/allowance")).json()).toEqual({
      windows: [{ window: "five_hour", percent: 93, rejected: false, resetsAt, seenAt: NOW.toISOString() }],
      limits: defaults,
      pause: { window: "five_hour", percent: 93, limit: 90, until: resetsAt },
    });
  });

  test("GET refuses a query", async () => {
    expect((await call("GET", "/api/allowance?x=1")).statusCode).toBe(400);
  });

  test("PUT saves the limits and answers the new allowance", async () => {
    full();
    const res = await put({ five_hour: 100, seven_day: null });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ limits: { five_hour: 100, seven_day: null }, pause: null });
    expect((await put({ five_hour: 10, seven_day: 10 })).json().pause).toMatchObject({ limit: 10 });
  });

  test.each([
    {},
    { five_hour: 50 },
    { five_hour: 9, seven_day: 50 },
    { five_hour: 101, seven_day: 50 },
    { five_hour: 50.5, seven_day: 50 },
    { five_hour: "50", seven_day: 50 },
    { five_hour: 50, seven_day: 50, extra: 1 },
    null,
    [],
  ])("PUT %j gives 400 and saves nothing", async (body) => {
    expect((await put(body)).statusCode).toBe(400);
    expect((await call("GET", "/api/allowance")).json().limits).toEqual(defaults);
  });

  test("POST ignore answers 409 when nothing is paused", async () => {
    const res = await call("POST", "/api/allowance/ignore");
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: expect.any(String) });
  });

  test.each([undefined, "{}"])("POST ignore with body %s ends the pause", async (body) => {
    full();
    const res = await call("POST", "/api/allowance/ignore", body);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ pause: null, windows: [{ percent: 93 }] });
  });

  test("POST ignore refuses a body with fields", async () => {
    full();
    expect((await call("POST", "/api/allowance/ignore", '{"force":true}')).statusCode).toBe(400);
    expect((await call("GET", "/api/allowance")).json().pause).not.toBeNull();
  });

  test.each([
    ["GET", "/api/allowance"],
    ["PUT", "/api/allowance/limits"],
    ["POST", "/api/allowance/ignore"],
  ] as const)("%s %s needs the token and our origin", async (method, url) => {
    expect((await app.inject({ method, url, headers: goodHost })).statusCode).toBe(401);
    const res = await call(method, url, undefined, { origin: "http://evil.example" });
    expect(res.statusCode).toBe(403);
  });
});

test("the usage of every AI: those that can work, and those that worked", async () => {
  const url = "/api/usage/tools";
  expect((await app.inject({ method: "GET", url, headers: goodHost })).statusCode).toBe(401);
  recordReadings(db, { agentId: "lead" }, [
    { window: "five_hour", percent: 30, rejected: false, resetsAt: new Date(+NOW + HOUR).toISOString() },
  ]);
  const usage = { input_tokens: 100, output_tokens: 7 };
  saveEvent(db, { type: "usage_recorded", agentId: "lead", payload: { usage, tool: "codex" } });
  const reply = await app.inject({ method: "GET", url, headers: { ...goodHost, ...auth } });
  expect(reply.json()).toMatchObject([
    { id: "claude", name: "Claude Code", limits: [{ minutes: 300, percent: 30 }], day: { read: 0 } },
    { id: "codex", name: "Codex", limits: [], day: { read: 100, written: 7 } },
  ]);
  const odd = await app.inject({ method: "GET", url: `${url}?a=1`, headers: { ...goodHost, ...auth } });
  expect(odd.statusCode).toBe(400);
});
