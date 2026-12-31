import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { claudeAdapter } from "../../core/src/agents/claude-adapter.ts";
import { CLAUDE_IDS, madeUpAdapter, readyRegistry } from "../../core/src/agents/test-helpers.ts";
import { openDatabase, type Database } from "../../core/src/storage/db.ts";
import { listEvents, saveEvent } from "../../core/src/storage/events.ts";
import { createPlan, getPlan, markPlanFailed, markPlanProposed } from "../../core/src/storage/plans.ts";
import { secretsPayload } from "../../core/src/storage/secrets.ts";
import {
  changeTaskStatus,
  getTask,
  recordTaskStarted,
  setTaskWorkspace,
} from "../../core/src/storage/tasks.ts";
import { TEMPLATES } from "../../core/src/templates/templates.ts";
import { createTaskRunner, type TaskRunner } from "../../core/src/run/task-runner.ts";
import {
  createLeadRunner,
  failPlansLeftRunning,
  type PlanningConfig,
  type StartedPlanning,
} from "./plan-routes.ts";
import type { RunActions } from "./run-routes.ts";
import { buildServer, DEFAULT_LIMITS, type ServerLimits, type ServerOptions } from "./server.ts";

const TOKEN = "test-token-abcdefghijklmnopqrstuvwxyz0123456789";
const tmpRoot = join(import.meta.dirname, "..", "..", "..", ".tmp");
let dir: string;
let webDir: string;

beforeAll(() => {
  mkdirSync(tmpRoot, { recursive: true });
  dir = mkdtempSync(join(tmpRoot, "server-"));
  webDir = join(dir, "dist");
  /* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by this test */
  mkdirSync(join(webDir, "assets"), { recursive: true });
  writeFileSync(join(webDir, "index.html"), "<!doctype html><title>t</title>");
  writeFileSync(join(webDir, "assets", "app.js"), "console.log(1)");
  writeFileSync(join(webDir, "notes.txt"), "not an allowed type");
  writeFileSync(join(dir, "secret.json"), "{}");
  /* eslint-enable security/detect-non-literal-fs-filename */
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const PORT = 4399;
const auth = { authorization: `Bearer ${TOKEN}` };
const goodHost = { host: `127.0.0.1:${PORT}` };

// By default planning never calls Claude: it makes a plan row and finishes at once.
// Claude counts as installed, whatever this machine has.
const agents = await readyRegistry();
const PLANNING = { projectDir: "/unused", model: "opus" as const, agents };

// By default nothing can be started either, so no test can reach the real builder by accident.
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

async function setup(
  port = PORT,
  start?: PlanningConfig["start"],
  limits?: Partial<ServerLimits>,
  makeRunner: (db: Database) => RunActions = () => NO_RUNNER,
  registry = agents,
  connections?: ServerOptions["connections"],
) {
  const db = openDatabase(":memory:");
  const quickStart = (goal: string): StartedPlanning => {
    const plan = createPlan(db, { goal, projectDir: "/p", model: "opus" });
    return { planId: plan.id, done: Promise.resolve() };
  };
  const app = buildServer({
    db,
    token: TOKEN,
    port,
    webDir,
    planning: { ...PLANNING, agents: registry, start: start ?? quickStart },
    runner: makeRunner(db),
    limits,
    connections,
  });
  await app.ready();
  return { db, app };
}

// Sends raw bytes over a socket and returns everything the server answers until it closes.
// Used where app.inject or fetch would clean up the request before the server saw it.
function rawRequest(port: number, text: string, timeoutMs = 5000): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, "127.0.0.1");
    let answer = "";
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`no close within ${timeoutMs} ms; got: ${answer.slice(0, 200)}`));
    }, timeoutMs);
    socket.on("connect", () => socket.write(text));
    socket.on("data", (chunk) => (answer += chunk.toString("latin1")));
    socket.on("error", () => {}); // a reset after the answer is fine; "close" still follows
    socket.on("close", () => {
      clearTimeout(timer);
      resolve(answer);
    });
  });
}

// Reads the stream until `count` events have arrived (or `ms` passes) and returns their ids.
async function readEventIds(res: Response, count: number, ms = 10_000): Promise<number[]> {
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  const ids: number[] = [];
  let buffer = "";
  const deadline = Date.now() + ms;
  while (ids.length < count && Date.now() < deadline) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    const frames = buffer.split("\n\n");
    buffer = frames.pop() ?? "";
    for (const frame of frames) {
      if (frame.startsWith("data: ")) ids.push(JSON.parse(frame.slice(6)).id);
    }
  }
  await reader.cancel();
  return ids;
}

function get(app: FastifyInstance, url: string, headers: Record<string, string> = {}) {
  return app.inject({ method: "GET", url, headers: { ...goodHost, ...headers } });
}

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

describe("host, origin and token checks", () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = (await setup()).app;
  });
  afterAll(() => app.close());

  test("wrong or missing Host gives 403, on api, page and files", async () => {
    for (const host of ["evil.com", "127.0.0.1:9999", "127.0.0.1", undefined]) {
      for (const url of ["/api/health", "/", "/index.html", "/assets/app.js"]) {
        const res = await app.inject({ method: "GET", url, headers: { ...auth, ...(host ? { host } : {}) } });
        // inject adds a default host when none is given, so only check the explicit ones strictly.
        if (host !== undefined) expect(res.statusCode, `${host} ${url}`).toBe(403);
      }
    }
  });

  test("localhost:<port> is accepted", async () => {
    const res = await get(app, "/api/health", { ...auth, host: `localhost:${PORT}` });
    expect(res.statusCode).toBe(200);
  });

  test("wrong Origin or cross-site fetch gives 403; correct Origin passes", async () => {
    for (const origin of ["http://evil.com", "null", `https://127.0.0.1:${PORT}`]) {
      expect((await get(app, "/api/health", { ...auth, origin })).statusCode).toBe(403);
    }
    for (const site of ["cross-site", "same-site"]) {
      expect((await get(app, "/api/health", { ...auth, "sec-fetch-site": site })).statusCode).toBe(403);
    }
    expect((await get(app, "/api/health", { ...auth, "sec-fetch-site": "none" })).statusCode).toBe(200);
    expect((await get(app, "/", { origin: "http://evil.com" })).statusCode).toBe(403);
    const ok = await get(app, "/api/health", {
      ...auth,
      origin: `http://127.0.0.1:${PORT}`,
      "sec-fetch-site": "same-origin",
    });
    expect(ok.statusCode).toBe(200);
  });

  test("api needs the exact token in the Authorization header", async () => {
    expect((await get(app, "/api/health")).statusCode).toBe(401);
    expect((await get(app, "/api/health", { authorization: "Bearer wrong" })).statusCode).toBe(401);
    expect((await get(app, "/api/health", { authorization: `Bearer ${TOKEN}x` })).statusCode).toBe(401);
    expect((await get(app, "/api/health", { authorization: TOKEN })).statusCode).toBe(401);
    expect((await get(app, `/api/health?token=${TOKEN}`)).statusCode).toBe(401);
    expect((await get(app, "/api/nope")).statusCode).toBe(401);
    expect((await get(app, "/%61pi/health")).statusCode).toBe(401); // encoded spelling of /api
    const ok = await get(app, "/api/health", auth);
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ ok: true });
    expect(ok.body).not.toContain(TOKEN);
  });

  test("security headers on 200, 401, 403, 404 and 400; never CORS headers", async () => {
    const responses = [
      await get(app, "/api/health", auth),
      await get(app, "/api/health"),
      await get(app, "/api/health", { ...auth, origin: "http://evil.com" }),
      await get(app, "/missing.js"),
      await get(app, "/api/events?limit=0", auth),
      await get(app, "/"),
    ];
    expect(responses.map((r) => r.statusCode)).toEqual([200, 401, 403, 404, 400, 200]);
    for (const res of responses) {
      expect(res.headers["content-security-policy"]).toContain("default-src 'none'");
      expect(res.headers["x-content-type-options"]).toBe("nosniff");
      expect(res.headers["referrer-policy"]).toBe("no-referrer");
      expect(res.headers["x-frame-options"]).toBe("DENY");
      expect(res.headers["cross-origin-opener-policy"]).toBe("same-origin");
      expect(res.headers["cross-origin-resource-policy"]).toBe("same-origin");
      expect(res.headers["permissions-policy"]).toBe(
        "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
      );
      expect(Object.keys(res.headers).some((h) => h.startsWith("access-control-"))).toBe(false);
    }
    expect(responses[0]?.headers["cache-control"]).toBe("no-store");
    expect(responses[1]?.headers["cache-control"]).toBe("no-store");
  });

  test("only answers to a request with the token keep the connection", async () => {
    expect((await get(app, "/api/health")).headers.connection).toBe("close");
    expect((await get(app, "/api/health", { ...auth, host: "evil.com" })).headers.connection).toBe("close");
    expect((await get(app, "/api/health", auth)).headers.connection).not.toBe("close");
    // The page itself needs no token, so it gives nobody a connection to keep.
    expect((await get(app, "/")).headers.connection).toBe("close");
  });

  test("errors are short generic JSON without stack traces", async () => {
    const bad = await app.inject({
      method: "POST",
      url: "/api/events",
      headers: { ...goodHost, ...auth, "content-type": "application/json" },
      payload: "{bad json",
    });
    const huge = await app.inject({
      method: "POST",
      url: "/api/events",
      headers: { ...goodHost, ...auth, "content-type": "application/json" },
      payload: JSON.stringify({ x: "a".repeat(70_000) }),
    });
    for (const res of [bad, huge, await get(app, "/api/events?limit=abc", auth)]) {
      expect(res.statusCode).toBeGreaterThanOrEqual(400);
      expect(res.body).toMatch(/^\{"error":"[a-z ]+"\}$/);
      expect(res.body).not.toMatch(/at |\.ts|node_modules/);
    }
  });
});

describe("static files", () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = (await setup()).app;
  });
  afterAll(() => app.close());

  test("serves the page and assets with the right content type", async () => {
    for (const url of ["/", "/index.html", "/index.html?x=1"]) {
      const res = await get(app, url);
      expect(res.statusCode).toBe(200);
      expect(res.headers["content-type"]).toBe("text/html; charset=utf-8");
      expect(res.body).toContain("<title>t</title>");
    }
    const js = await get(app, "/assets/app.js");
    expect(js.statusCode).toBe(200);
    expect(js.headers["content-type"]).toBe("text/javascript; charset=utf-8");
  });

  test("anything not on the startup list gives 404", async () => {
    const urls = [
      "/../package.json",
      "/%2e%2e/package.json",
      "/..%2fpackage.json",
      "/assets/../../package.json",
      "/..%5csecret.json",
      "/C:/Windows/win.ini",
      "/index.html%00.js",
      "/notes.txt",
      "/__proto__",
      "/assets/",
    ];
    for (const url of urls) expect((await get(app, url)).statusCode, url).toBe(404);
  });

  test("missing webDir gives a 503 text page for /", async () => {
    const db = openDatabase(":memory:");
    const bare = buildServer({
      db,
      token: TOKEN,
      port: PORT,
      webDir: join(dir, "nope"),
      planning: PLANNING,
      runner: NO_RUNNER,
    });
    const res = await get(bare, "/");
    expect(res.statusCode).toBe(503);
    expect(res.body).toBe("page not built, run npm run app");
    await bare.close();
  });
});

describe("/api/events", () => {
  let app: FastifyInstance;
  let db: Database;
  beforeAll(async () => {
    ({ app, db } = await setup());
    saveEvent(db, { type: "task_created", taskId: "t1", agentId: "lead" });
    saveEvent(db, { type: "task_started", taskId: "t2" });
    saveEvent(db, { type: "error", taskId: "t1", payload: { message: "x" } });
  });
  afterAll(() => app.close());

  test("bad queries give 400", async () => {
    for (const q of [
      "limit=0",
      "limit=501",
      "limit=abc",
      "limit=1&limit=2",
      "afterId=-1",
      "taskId=",
      "bogus=1",
      "latest=0",
      "latest=1001",
      "latest=abc",
      "latest=5&afterId=1",
      "latest=5&limit=5",
    ]) {
      expect((await get(app, `/api/events?${q}`, auth)).statusCode, q).toBe(400);
    }
  });

  test("returns events oldest first, with filters", async () => {
    const all = (await get(app, "/api/events", auth)).json();
    expect(all.map((e: { id: number }) => e.id)).toEqual([1, 2, 3]);
    const t1 = (await get(app, "/api/events?taskId=t1", auth)).json();
    expect(t1).toHaveLength(2);
    const after = (await get(app, "/api/events?afterId=2&limit=5", auth)).json();
    expect(after.map((e: { id: number }) => e.id)).toEqual([3]);
  });

  test("latest=N returns the newest N, oldest first, and works with taskId", async () => {
    const ids = (url: string) => get(app, url, auth).then((r) => r.json().map((e: { id: number }) => e.id));
    expect(await ids("/api/events?latest=2")).toEqual([2, 3]);
    expect(await ids("/api/events?latest=1")).toEqual([3]);
    expect(await ids("/api/events?latest=1000")).toEqual([1, 2, 3]);
    expect(await ids("/api/events?latest=1&taskId=t1")).toEqual([3]);
    expect(await ids("/api/events?latest=5&taskId=t2")).toEqual([2]);
    expect(await ids("/api/events?latest=5&taskId=none")).toEqual([]);
  });
});

describe("listening and streaming", () => {
  test("listens on 127.0.0.1 only", async () => {
    const port = await freePort();
    const { app } = await setup(port);
    await app.listen({ host: "127.0.0.1", port });
    expect((app.server.address() as AddressInfo).address).toBe("127.0.0.1");
    await app.close();
  });

  test("a new event arrives on the stream; the server closes cleanly", async () => {
    const port = await freePort();
    const { app, db } = await setup(port);
    await app.listen({ host: "127.0.0.1", port });
    const abort = new AbortController();
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/events/stream?afterId=0`, {
        headers: auth,
        signal: abort.signal,
      });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("text/event-stream");
      expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
      saveEvent(db, { type: "agent_message", taskId: "live", payload: { text: "hi" } });
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let text = "";
      while (!text.includes("\n\n") || !text.includes("data: ")) {
        const { value, done } = await reader.read();
        if (done) break;
        text += decoder.decode(value);
      }
      const line = text.split("\n").find((l) => l.startsWith("data: "))!;
      expect(JSON.parse(line.slice(6)).taskId).toBe("live");
    } finally {
      abort.abort();
      await app.close();
    }
  });

  test("more than 10 streams gives 429", async () => {
    const port = await freePort();
    const { app } = await setup(port);
    await app.listen({ host: "127.0.0.1", port });
    const aborts: AbortController[] = [];
    try {
      for (let i = 0; i < 10; i++) {
        const abort = new AbortController();
        aborts.push(abort);
        const res = await fetch(`http://127.0.0.1:${port}/api/events/stream`, {
          headers: auth,
          signal: abort.signal,
        });
        expect(res.status).toBe(200);
      }
      const over = await fetch(`http://127.0.0.1:${port}/api/events/stream`, { headers: auth });
      expect(over.status).toBe(429);
      await over.body?.cancel();
    } finally {
      for (const abort of aborts) abort.abort();
      await app.close();
    }
  });

  test("a closed stream frees its slot", async () => {
    const port = await freePort();
    const { app } = await setup(port);
    await app.listen({ host: "127.0.0.1", port });
    const aborts: AbortController[] = [];
    const open = (abort: AbortController) =>
      fetch(`http://127.0.0.1:${port}/api/events/stream`, { headers: auth, signal: abort.signal });
    try {
      for (let i = 0; i < 10; i++) {
        const abort = new AbortController();
        aborts.push(abort);
        expect((await open(abort)).status).toBe(200);
      }
      aborts[0]!.abort();
      // The server notices the disconnect asynchronously: retry briefly.
      let status = 0;
      for (let i = 0; i < 40 && status !== 200; i++) {
        const abort = new AbortController();
        aborts.push(abort);
        status = (await open(abort)).status;
        if (status !== 200) await new Promise((r) => setTimeout(r, 50));
      }
      expect(status).toBe(200);
    } finally {
      for (const abort of aborts) abort.abort();
      await app.close();
    }
  });

  test("HEAD on the stream does not open a stream", async () => {
    const { app } = await setup();
    const res = await app.inject({
      method: "HEAD",
      url: "/api/events/stream",
      headers: { ...goodHost, ...auth },
    });
    expect([404, 405]).toContain(res.statusCode);
    expect(res.headers["content-type"]).not.toContain("text/event-stream");
    await app.close();
  });

  test("stream needs the token and validates afterId", async () => {
    const { app } = await setup();
    expect((await get(app, "/api/events/stream")).statusCode).toBe(401);
    expect((await get(app, "/api/events/stream?afterId=x", auth)).statusCode).toBe(400);
    await app.close();
  });
});

describe("bad URLs, timeouts and connection limits", () => {
  test("a URL Fastify cannot decode gets a generic 400 with our headers, whatever the Host", async () => {
    const port = await freePort();
    const { app } = await setup(port);
    await app.listen({ host: "127.0.0.1", port });
    try {
      for (const host of [`127.0.0.1:${port}`, "evil.com"]) {
        const answer = await rawRequest(port, `GET /%zz<svg> HTTP/1.1\r\nHost: ${host}\r\n\r\n`);
        const [head = "", body = ""] = answer.split("\r\n\r\n");
        expect(head).toMatch(/^HTTP\/1\.1 400 /);
        expect(body).toBe('{"error":"bad request"}');
        expect(answer).not.toMatch(/svg|%zz|FST_/);
        const headers = head.toLowerCase();
        expect(headers).toContain("content-security-policy: default-src 'none'");
        expect(headers).toContain("x-content-type-options: nosniff");
        expect(headers).toContain("x-frame-options: deny");
        expect(headers).toContain("permissions-policy: camera=()");
        expect(headers).toContain("cache-control: no-store");
        expect(headers).not.toContain("access-control-");
      }
    } finally {
      await app.close();
    }
  });

  test("the real limits are set on the server", async () => {
    const { app } = await setup();
    expect(app.server.maxConnections).toBe(50);
    expect(app.server.requestTimeout).toBe(10_000);
    expect(app.server.timeout).toBe(60_000);
    expect(app.server.keepAliveTimeout).toBe(DEFAULT_LIMITS.keepAliveTimeoutMs);
    expect(DEFAULT_LIMITS.connectionTimeoutMs).toBeGreaterThan(DEFAULT_LIMITS.pingMs * 2);
    await app.close();
  });

  test("a request that never finishes is cut off after requestTimeout", async () => {
    const port = await freePort();
    const { app } = await setup(port, undefined, { requestTimeoutMs: 200, checkIntervalMs: 50 });
    await app.listen({ host: "127.0.0.1", port });
    try {
      const started = Date.now();
      // The headers never end (no blank line), so the request is never complete.
      const answer = await rawRequest(port, `GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n`, 3000);
      expect(answer).not.toContain("200 OK");
      expect(Date.now() - started).toBeLessThan(3000);
    } finally {
      await app.close();
    }
  });

  test("an event stream stays open long past requestTimeout", async () => {
    const port = await freePort();
    const { app, db } = await setup(port, undefined, { requestTimeoutMs: 200, checkIntervalMs: 50 });
    await app.listen({ host: "127.0.0.1", port });
    const abort = new AbortController();
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/events/stream`, {
        headers: auth,
        signal: abort.signal,
      });
      expect(res.status).toBe(200);
      await new Promise((r) => setTimeout(r, 1000)); // five request timeouts
      const event = saveEvent(db, { type: "agent_message", payload: { text: "still here" } });
      expect(await readEventIds(res, 1, 3000)).toEqual([event.id]);
    } finally {
      abort.abort();
      await app.close();
    }
  });

  test("connections over maxConnections are refused", async () => {
    const port = await freePort();
    const { app } = await setup(port, undefined, { maxConnections: 2 });
    await app.listen({ host: "127.0.0.1", port });
    const held = [connect(port, "127.0.0.1"), connect(port, "127.0.0.1")];
    try {
      await Promise.all(held.map((s) => new Promise((r) => s.once("connect", r))));
      await new Promise((r) => setTimeout(r, 100)); // let the server count them
      const answer = await rawRequest(port, `GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n\r\n`);
      expect(answer).toBe(""); // closed at once, without an answer
    } finally {
      for (const s of held) s.destroy();
      await app.close();
    }
  });
});

describe("stream backpressure", () => {
  test("400 events of 4 KB from afterId=0 all reach a client that reads normally, in order", async () => {
    const port = await freePort();
    const { app, db } = await setup(port);
    for (let i = 0; i < 400; i++) {
      saveEvent(db, { type: "agent_message", payload: { text: "x".repeat(4096), i } });
    }
    await app.listen({ host: "127.0.0.1", port });
    const abort = new AbortController();
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/events/stream?afterId=0`, {
        headers: auth,
        signal: abort.signal,
      });
      const ids = await readEventIds(res, 400, 15_000);
      expect(ids).toEqual(Array.from({ length: 400 }, (_, i) => i + 1));
    } finally {
      abort.abort();
      await app.close();
    }
  });

  test("a client that stops reading is dropped after drainTimeout and frees its slot", async () => {
    const port = await freePort();
    const { app, db } = await setup(port, undefined, { drainTimeoutMs: 300 });
    // Far more than the socket buffers on both sides can hold, so writes must back up.
    const big = "y".repeat(60_000);
    for (let i = 0; i < 300; i++) saveEvent(db, { type: "agent_message", payload: { text: big } });
    await app.listen({ host: "127.0.0.1", port });
    const socket = connect(port, "127.0.0.1");
    const aborts: AbortController[] = [];
    const open = () => {
      const abort = new AbortController();
      aborts.push(abort);
      return fetch(`http://127.0.0.1:${port}/api/events/stream?afterId=999999`, {
        headers: auth,
        signal: abort.signal,
      }).then((res) => res.status);
    };
    try {
      // A paused socket never reads, like a stuck browser tab. (A paused socket also never
      // reports the server closing it, so the test watches the server's stream slots instead.)
      socket.pause();
      socket.on("error", () => {});
      socket.write(
        `GET /api/events/stream?afterId=0 HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nAuthorization: Bearer ${TOKEN}\r\n\r\n`,
      );
      for (let i = 0; i < 9; i++) expect(await open()).toBe(200);
      // All ten slots are taken, the stuck stream included.
      expect(await open()).toBe(429);
      // The server gives up on the stuck stream by itself and its slot comes free.
      let status = 429;
      const deadline = Date.now() + 6000;
      while (status !== 200 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 100));
        status = await open();
      }
      expect(status).toBe(200);
    } finally {
      socket.destroy();
      for (const abort of aborts) abort.abort();
      await app.close();
    }
  }, 15_000);
});

describe("/api/plans", () => {
  const jsonHeaders = { ...goodHost, ...auth, "content-type": "application/json" };
  const post = (app: FastifyInstance, payload: unknown, headers: Record<string, string> = jsonHeaders) =>
    app.inject({
      method: "POST",
      url: "/api/plans",
      headers,
      payload: typeof payload === "string" ? payload : JSON.stringify(payload),
    });

  // A fake planning run that stays "running" until the test calls finish().
  function slowStart(db: () => Database) {
    let finish: () => void = () => {};
    const goals: string[] = [];
    const start = (goal: string): StartedPlanning => {
      goals.push(goal);
      const plan = createPlan(db(), { goal, projectDir: "/p", model: "opus" });
      const done = new Promise<void>((resolve) => {
        finish = () => {
          markPlanProposed(db(), plan.id, [{ id: "t1" }]);
          resolve();
        };
      });
      return { planId: plan.id, done };
    };
    return { start, goals, finish: () => finish() };
  }

  test("POST returns 202 with the plan id; a second one while running gets 409; then it is free again", async () => {
    const holder: { db?: Database } = {};
    const slow = slowStart(() => holder.db!);
    const { app, db } = await setup(PORT, slow.start);
    holder.db = db;
    const first = await post(app, { goal: "  Add login  ", template: "web-dev" });
    expect(first.statusCode).toBe(202);
    const { planId } = first.json();
    expect(slow.goals).toEqual(["Add login"]); // trimmed
    expect(getPlan(db, planId)?.status).toBe("planning");

    const second = await post(app, { goal: "Another", template: "web-dev" });
    expect(second.statusCode).toBe(409);
    expect(second.json()).toEqual({ error: "a plan is already being made" });
    expect(slow.goals).toHaveLength(1);

    slow.finish();
    await new Promise((r) => setTimeout(r, 20));
    const third = await post(app, { goal: "Another", template: "web-dev" });
    expect(third.statusCode).toBe(202);
    await app.close();
  });

  test("a failing start (rejected promise or throw) does not crash the server and frees the lock", async () => {
    let calls = 0;
    const { app } = await setup(PORT, () => {
      calls++;
      if (calls === 1) return { planId: "x", done: Promise.reject(new Error("boom")) };
      if (calls === 2) throw new Error("boom now");
      return { planId: "ok", done: Promise.resolve() };
    });
    expect((await post(app, { goal: "a", template: "web-dev" })).statusCode).toBe(202);
    await new Promise((r) => setTimeout(r, 20));
    const thrown = await post(app, { goal: "b", template: "web-dev" });
    expect(thrown.statusCode).toBe(500);
    expect(thrown.body).toBe('{"error":"internal error"}');
    expect((await post(app, { goal: "c", template: "web-dev" })).statusCode).toBe(202);
    await app.close();
  });

  test("bad bodies give 400: missing, empty, extra field, wrong type, too long, bad JSON", async () => {
    const { app } = await setup();
    const bodies: unknown[] = [
      {},
      { goal: "ok" }, // no template
      { template: "web-dev" },
      { goal: "ok", template: "nope" },
      { goal: "ok", template: "__proto__" },
      { goal: "ok", template: 5 },
      { goal: "", template: "web-dev" },
      { goal: "   ", template: "web-dev" },
      { goal: 5, template: "web-dev" },
      { goal: "ok", template: "web-dev", extra: 1 },
      { goal: "a".repeat(4001), template: "web-dev" },
      { goal: "a\u0000b", template: "web-dev" },
      "{bad json",
      "[]",
    ];
    for (const body of bodies) {
      const text = typeof body === "string" ? body : JSON.stringify(body);
      const res = await post(app, text.replace("\\u0000", "\u0000"));
      expect(res.statusCode, text).toBe(400);
      expect(res.body).toMatch(/^\{"error":"[a-z ]+"\}$/);
    }
    expect((await post(app, { goal: "a".repeat(4000), template: "web-dev" })).statusCode).toBe(202);
    await app.close();
  });

  test("a goal that holds a real key is refused with a reason, and nothing is stored", async () => {
    const { app } = await setup();
    const res = await post(app, { goal: `Fix this: sk-ant-${"a".repeat(30)}`, template: "web-dev" });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toContain("looks like a real key");
    expect((await get(app, "/api/plans", auth)).json()).toEqual([]);
    await app.close();
  });

  test("the project's name needs the token, and is never the whole path", async () => {
    const { app } = await setup();
    const res = await get(app, "/api/project", auth);
    expect(res.json()).toEqual({ name: "unused" }); // its folder is /unused
    expect((await get(app, "/api/project")).statusCode).toBe(401);
    await app.close();
  });

  test("GET /api/templates lists all six, behind the same checks as the rest", async () => {
    const { app } = await setup();
    const res = await get(app, "/api/templates", auth);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(TEMPLATES);
    expect((await get(app, "/api/templates")).statusCode).toBe(401);
    const badOrigin = { ...auth, origin: "http://evil.com" };
    expect((await get(app, "/api/templates", badOrigin)).statusCode).toBe(403);
    const badHost = await app.inject({ url: "/api/templates", headers: { ...auth, host: "evil.com" } });
    expect(badHost.statusCode).toBe(403);
    await app.close();
  });

  test("the chosen template reaches the planner and comes back in the plan JSON", async () => {
    const lead: string[] = [];
    const holder: { db?: Database } = {};
    const { app, db } = await setup(PORT, (goal, template) => {
      lead.push(template);
      const plan = createPlan(holder.db!, { goal, projectDir: "/p", model: "opus", template });
      return { planId: plan.id, done: Promise.resolve() };
    });
    holder.db = db;
    const res = await post(app, { goal: "hi", template: "mobile" });
    expect(res.statusCode).toBe(202);
    expect(lead).toEqual(["mobile"]);
    expect((await get(app, `/api/plans/${res.json().planId}`, auth)).json().template).toBe("mobile");
    await app.close();
  });

  test("just-chat cannot make a plan: 400 with a reason, and nothing starts", async () => {
    const { app } = await setup();
    const res = await post(app, { goal: "hi", template: "just-chat" });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "this template is for chat only and cannot create tasks" });
    expect((await get(app, "/api/plans", auth)).json()).toEqual([]);
    await app.close();
  });

  test("a body over 16 KiB gives 413", async () => {
    const { app } = await setup();
    const res = await post(app, { goal: "a".repeat(17 * 1024), template: "web-dev" });
    expect(res.statusCode).toBe(413);
    await app.close();
  });

  test("only application/json is accepted: anything else gives 415 and starts nothing", async () => {
    const { app } = await setup();
    // The body is valid JSON every time, so only the content type can be the reason for a refusal.
    const types = [
      "text/plain",
      "text/plain; charset=utf-8",
      "application/x-www-form-urlencoded",
      "multipart/form-data; boundary=x",
      "application/json-patch+json",
      "text/json",
    ];
    for (const type of types) {
      const res = await post(app, '{"goal":"hi","template":"web-dev"}', {
        ...goodHost,
        ...auth,
        "content-type": type,
      });
      expect(res.statusCode, type).toBe(415);
      expect(res.body, type).toBe('{"error":"unsupported media type"}');
    }
    const none = await post(app, '{"goal":"hi","template":"web-dev"}', { ...goodHost, ...auth });
    expect(none.statusCode).toBe(415);
    const empty = await app.inject({ method: "POST", url: "/api/plans", headers: { ...goodHost, ...auth } });
    expect(empty.statusCode).toBe(415);
    expect((await get(app, "/api/plans", auth)).json()).toEqual([]);
    // JSON with a charset parameter, or in upper case, is still JSON.
    const withCharset = { ...goodHost, ...auth, "content-type": "Application/JSON; charset=utf-8" };
    expect((await post(app, { goal: "hi", template: "web-dev" }, withCharset)).statusCode).toBe(202);
    await app.close();
  });

  test("text/plain is refused app-wide, even on a route without its own check", async () => {
    const app = buildServer({
      db: openDatabase(":memory:"),
      token: TOKEN,
      port: PORT,
      webDir,
      planning: PLANNING,
      runner: NO_RUNNER,
    });
    app.post("/api/echo", async (request) => ({ body: request.body ?? null }));
    await app.ready();
    const headers = (type: string) => ({ ...goodHost, ...auth, "content-type": type });
    const text = await app.inject({
      method: "POST",
      url: "/api/echo",
      headers: headers("text/plain"),
      payload: "hi",
    });
    expect(text.statusCode).toBe(415);
    const json = await app.inject({
      method: "POST",
      url: "/api/echo",
      headers: headers("application/json"),
      payload: "{}",
    });
    expect(json.json()).toEqual({ body: {} });
    await app.close();
  });

  test("needs the token, a good origin and a same-origin fetch", async () => {
    const { app } = await setup();
    const noToken = { ...goodHost, "content-type": "application/json" };
    expect((await post(app, { goal: "hi", template: "web-dev" }, noToken)).statusCode).toBe(401);
    expect(
      (
        await post(
          app,
          { goal: "hi", template: "web-dev" },
          { ...jsonHeaders, authorization: "Bearer wrong" },
        )
      ).statusCode,
    ).toBe(401);
    expect(
      (await post(app, { goal: "hi", template: "web-dev" }, { ...jsonHeaders, origin: "http://evil.com" }))
        .statusCode,
    ).toBe(403);
    expect(
      (
        await post(
          app,
          { goal: "hi", template: "web-dev" },
          { ...jsonHeaders, "sec-fetch-site": "cross-site" },
        )
      ).statusCode,
    ).toBe(403);
    expect(
      (await post(app, { goal: "hi", template: "web-dev" }, { ...jsonHeaders, host: "evil.com" })).statusCode,
    ).toBe(403);
    // none of the refused requests started a plan
    expect((await get(app, "/api/plans", auth)).json()).toEqual([]);
    await app.close();
  });

  test("GET by id returns the plan; unknown or odd ids give 404", async () => {
    const { app, db } = await setup();
    const plan = createPlan(db, { goal: "Add login", projectDir: "/p", model: "opus" });
    markPlanProposed(db, plan.id, [{ id: "t1" }]);
    const res = await get(app, `/api/plans/${plan.id}`, auth);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      id: plan.id,
      project: "p",
      goal: "Add login",
      template: null,
      team: null,
      status: "proposed",
      tasks: [{ id: "t1" }],
      error: null,
      revision: 1,
      createdAt: plan.createdAt,
      updatedAt: expect.any(String),
      paused: null,
    });
    expect(res.body).not.toContain("/p"); // the project folder is not sent to the page
    for (const id of ["00000000-0000-4000-8000-000000000000", "nope", "..%2f", "%00", "A".repeat(100)]) {
      const missing = await get(app, `/api/plans/${id}`, auth);
      expect(missing.statusCode, id).toBe(404);
      expect(missing.body).toBe('{"error":"not found"}');
    }
    expect((await get(app, `/api/plans/${plan.id}`)).statusCode).toBe(401);
    await app.close();
  });

  test("GET list returns newest first, shows failures, and checks the limit", async () => {
    const { app, db } = await setup();
    const a = createPlan(db, { goal: "first", projectDir: "/p", model: "opus" });
    const b = createPlan(db, { goal: "second", projectDir: "/p", model: "opus" });
    markPlanFailed(db, b.id, "bad json");
    const list = (await get(app, "/api/plans", auth)).json();
    expect(list.map((p: { id: string }) => p.id)).toEqual([b.id, a.id]);
    expect(list[0]).toMatchObject({ status: "failed", error: "bad json" });
    expect((await get(app, "/api/plans?limit=1", auth)).json()).toHaveLength(1);
    for (const q of ["limit=0", "limit=51", "limit=abc", "limit=1&limit=2", "bogus=1"]) {
      expect((await get(app, `/api/plans?${q}`, auth)).statusCode, q).toBe(400);
    }
    expect((await get(app, "/api/plans")).statusCode).toBe(401);
    await app.close();
  });
});

describe("plans across restarts and shutdown", () => {
  const fixtures = join(import.meta.dirname, "..", "..", "core", "src", "runner", "fixtures");
  const fake = join(fixtures, "fake-claude.mjs");

  test("failPlansLeftRunning fails every 'planning' plan at startup and logs each one", () => {
    const db = openDatabase(":memory:");
    const stuck = createPlan(db, { goal: "stuck", projectDir: "/p", model: "opus" });
    const done = createPlan(db, { goal: "done", projectDir: "/p", model: "opus" });
    markPlanProposed(db, done.id, [{ id: "t1" }]);

    expect(failPlansLeftRunning(db)).toEqual([stuck.id]);
    expect(getPlan(db, stuck.id)).toMatchObject({ status: "failed", error: "the server restarted" });
    expect(getPlan(db, done.id)?.status).toBe("proposed");
    const events = listEvents(db).filter((e) => e.type === "plan_failed");
    expect(events.map((e) => e.payload)).toEqual([{ planId: stuck.id, reason: "the server restarted" }]);
    expect(failPlansLeftRunning(db)).toEqual([]);
  });

  test("stopRunning stops a running lead, leaves its plan for the next start, then refuses new runs", async () => {
    const db = openDatabase(":memory:");
    const lead = createLeadRunner(db, { projectDir: dir, model: "haiku", agents }, process.execPath, {
      prefixArgs: [fake, "--fixture", join(fixtures, "secret.jsonl"), "--hang"],
    });
    const { planId, done } = lead.start("Add login", "web-dev");
    expect(getPlan(db, planId)?.template).toBe("web-dev");
    expect(getPlan(db, planId)?.status).toBe("planning");
    await new Promise((r) => setTimeout(r, 200));
    expect(lead.running()).toEqual(["1 plan"]);

    await lead.stopRunning();
    expect(lead.running()).toEqual([]);
    expect(getPlan(db, planId)).toMatchObject({ status: "planning", error: null });
    await done; // already settled
    expect(() => lead.start("Another", "web-dev")).toThrow(/shutting down/);
    await lead.stopRunning(); // nothing running: returns at once
  });

  test("stopRunning with nothing running returns at once", async () => {
    const lead = createLeadRunner(openDatabase(":memory:"), { projectDir: dir, model: "haiku", agents });
    await lead.stopRunning();
  });
});

describe("plan decisions", () => {
  const headers = { ...goodHost, ...auth, "content-type": "application/json" };
  const task = (n: number, goal = `Goal ${n}`) => ({
    id: `t${n}`,
    goal,
    allowed_files: [`src/file${n}.ts`],
    acceptance_test: "npm test",
    dependencies: [] as string[],
    role: "builder",
    assigned_agent: "claude-sonnet",
    assignment_reason: "small",
  });
  const routes = [
    { method: "PUT", path: "tasks", body: { revision: 1, tasks: [task(1)] } },
    { method: "POST", path: "approve", body: { revision: 1 } },
    { method: "POST", path: "reject", body: { revision: 1 } },
  ] as const;
  const UNKNOWN = "00000000-0000-0000-0000-000000000000";

  async function proposedPlan() {
    const { app, db } = await setup();
    const { id } = createPlan(db, { goal: "g", projectDir: "/p", model: "opus" });
    markPlanProposed(db, id, [task(1), task(2)]);
    const send = (
      method: "PUT" | "POST",
      path: string,
      body: unknown,
      extra: Record<string, string> = headers,
      planId = id,
    ) =>
      app.inject({
        method,
        url: `/api/plans/${planId}/${path}`,
        headers: extra,
        payload: typeof body === "string" ? body : JSON.stringify(body),
      });
    return { app, db, id, send };
  }

  test("edit then approve: 200 with the new revision and the task ids", async () => {
    const { app, db, id, send } = await proposedPlan();
    const edited = await send("PUT", "tasks", { revision: 1, tasks: [task(2, "New goal")] });
    expect(edited.statusCode).toBe(200);
    expect(edited.json()).toMatchObject({ id, revision: 2, status: "proposed" });
    expect(edited.json().tasks).toEqual([task(2, "New goal")]);

    const stale = await send("POST", "approve", { revision: 1 });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toEqual({ error: "the plan has changed since you loaded it" });

    const approved = await send("POST", "approve", { revision: 2 });
    expect(approved.statusCode).toBe(200);
    expect(approved.json()).toMatchObject({ status: "approved", revision: 2 });
    expect(approved.json().taskIds).toHaveLength(1);
    expect(getTask(db, approved.json().taskIds[0])).toMatchObject({ goal: "New goal", planId: id });

    for (const route of routes) {
      const again = await send(route.method, route.path, { ...route.body, revision: 2 });
      expect(again.statusCode).toBe(409);
      expect(again.json()).toEqual({ error: "the plan is approved, so it can no longer be changed" });
    }
    await app.close();
  });

  test("an old plan without roles: approval gives 400 with a clear reason, an edit fixes it", async () => {
    const { app, db, send } = await proposedPlan();
    const old = createPlan(db, { goal: "g", projectDir: "/p", model: "opus", template: "web-dev" });
    markPlanProposed(db, old.id, [{ ...task(1), role: undefined }]);
    const refused = await send("POST", "approve", { revision: 1 }, headers, old.id);
    expect(refused.statusCode).toBe(400);
    expect(refused.json().error).toMatch(/every task needs a role.*frontend, backend/);

    const tasks = [{ ...task(1), role: "backend" }];
    expect((await send("PUT", "tasks", { revision: 1, tasks }, headers, old.id)).statusCode).toBe(200);
    expect((await send("POST", "approve", { revision: 2 }, headers, old.id)).statusCode).toBe(200);
    const { liveTasks } = (await get(app, `/api/plans/${old.id}`, auth)).json();
    expect(liveTasks).toMatchObject([{ role: "backend", status: "todo" }]);
    await app.close();
  });

  test("reject: 200, with or without a reason", async () => {
    const { app, send } = await proposedPlan();
    const res = await send("POST", "reject", { revision: 1, reason: "not now" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: "rejected" });
    await app.close();
  });

  test("invalid input gives 400 with a short reason; unknown plans give 404", async () => {
    const { app, db, id, send } = await proposedPlan();
    const empty = await send("PUT", "tasks", { revision: 1, tasks: [] });
    expect(empty.statusCode).toBe(400);
    expect(empty.json()).toEqual({ error: "a plan needs at least one task; reject the plan instead" });
    const long = await send("POST", "reject", { revision: 1, reason: "x".repeat(501) });
    expect(long.statusCode).toBe(400);
    expect(long.json()).toEqual({ error: "the reason must be at most 500 characters" });

    const bad: unknown[] = [{}, { revision: "1" }, { revision: 0 }, { revision: 1, extra: 1 }, "{bad", "[]"];
    for (const route of routes) {
      for (const body of bad) {
        const res = await send(route.method, route.path, body);
        expect(res.statusCode, `${route.path} ${JSON.stringify(body)}`).toBe(400);
      }
      for (const planId of [UNKNOWN, "nope"]) {
        const res = await send(route.method, route.path, route.body, headers, planId);
        expect(res.statusCode).toBe(404);
        expect(res.json()).toEqual({ error: "not found" });
      }
    }
    expect(getPlan(db, id)).toMatchObject({ status: "proposed", revision: 1 });
    await app.close();
  });

  test("a refused edit says at which step and field the problem is", async () => {
    const { app, send } = await proposedPlan();
    const tasks = [task(1), { ...task(2), allowed_files: ["../secret"] }];
    const res = await send("PUT", "tasks", { revision: 1, tasks });
    expect(res.statusCode).toBe(400);
    const problem = { kind: "bad_path", tasks: ["t2"], field: "allowed_files", value: "../secret" };
    expect(res.json()).toMatchObject({ error: expect.stringMatching(/allowed_files/), problem });
    await app.close();
  });

  test("GET choices: the agents a step can have and what they may do, only with the token", async () => {
    const { app, db, id } = await proposedPlan();
    const res = await get(app, `/api/plans/${id}/choices`, auth);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      agents: [{ id: "claude-opus" }, { id: "claude-sonnet", model: "sonnet" }, { id: "claude-haiku" }],
      roles: [{ id: "builder" }],
      minutes: 30,
    });
    expect(res.body).not.toContain("/p"); // no paths of this computer
    expect((await get(app, `/api/plans/${id}/choices`)).statusCode).toBe(401);
    for (const other of [UNKNOWN, "nope"]) {
      expect((await get(app, `/api/plans/${other}/choices`, auth)).statusCode).toBe(404);
    }
    expect(listEvents(db)).toEqual([]);
    await app.close();
  });

  test("every route needs the token, our host and origin, and a JSON body", async () => {
    const { app, db, id, send } = await proposedPlan();
    const json = { "content-type": "application/json" };
    for (const { method, path, body } of routes) {
      const cases: [Record<string, string>, number][] = [
        [{ ...goodHost, ...json }, 401],
        [{ ...goodHost, ...json, authorization: "Bearer wrong" }, 401],
        [{ ...headers, host: "evil.com" }, 403],
        [{ ...headers, origin: "http://evil.com" }, 403],
        [{ ...headers, "content-type": "text/plain" }, 415],
        [{ ...goodHost, ...auth }, 415],
      ];
      for (const [extra, status] of cases) {
        expect((await send(method, path, body, extra)).statusCode, `${path} ${status}`).toBe(status);
      }
    }
    expect(getPlan(db, id)).toMatchObject({ status: "proposed", revision: 1 });
    expect(listEvents(db)).toEqual([]);
    await app.close();
  });

  test("the largest valid plan fits the edit limit; a far bigger body gets 413", async () => {
    const { app, send } = await proposedPlan();
    const full = (n: number) => ({
      ...task(n),
      goal: "\u00e9".repeat(8000),
      acceptance_test: "\u00e9".repeat(500),
      assignment_reason: "\u00e9".repeat(300),
      allowed_files: Array.from({ length: 20 }, (_, i) => `d${n}/${i}${"a".repeat(194)}`),
    });
    const tasks = [1, 2, 3, 4, 5, 6, 7, 8].map(full);
    // The worst spelling a client could send: every non-ASCII character escaped.
    const body = JSON.stringify({ revision: 1, tasks }).replaceAll("\u00e9", "\\u00e9");
    expect((await send("PUT", "tasks", body)).statusCode).toBe(200);
    expect((await send("PUT", "tasks", "x".repeat(513 * 1024))).statusCode).toBe(413);
    await app.close();
  });
});

describe("agents", () => {
  const setupWith = async (...args: Parameters<typeof readyRegistry>) =>
    setup(PORT, undefined, undefined, undefined, await readyRegistry(...args));
  const headers = { ...goodHost, ...auth, "content-type": "application/json" };

  test("GET /api/agents lists each agent with a short reason, and needs the token", async () => {
    const { app } = await setupWith([claudeAdapter, madeUpAdapter()], {
      off: ["claude-opus"],
      check: async ({ id }) => (id === "claude" ? null : "it is not installed"),
    });
    const res = await get(app, "/api/agents", auth);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([
      { id: "claude-opus", name: "Claude Opus", available: false, reason: "it is switched off" },
      { id: "claude-sonnet", name: "Claude Sonnet", available: true, reason: null },
      { id: "claude-haiku", name: "Claude Haiku", available: true, reason: null },
      { id: "scribe", name: "Scribe", available: false, reason: "it is not installed" },
    ]);
    expect((await get(app, "/api/agents")).statusCode).toBe(401);
    expect((await get(app, "/api/agents", { authorization: "Bearer wrong" })).statusCode).toBe(401);
    await app.close();
  });

  test("an unavailable agent is refused when editing and approving", async () => {
    const { app, db } = await setupWith(undefined, { off: ["claude-opus"] });
    const task = (assigned_agent: string) => ({
      id: "t1",
      goal: "Goal",
      allowed_files: ["a.ts"],
      acceptance_test: "npm test",
      dependencies: [],
      role: "builder",
      assigned_agent,
      assignment_reason: "small",
    });
    const { id } = createPlan(db, { goal: "g", projectDir: "/p", model: "opus" });
    markPlanProposed(db, id, [task("claude-opus")]);
    const send = (method: "PUT" | "POST", path: string, payload: object) =>
      app.inject({ method, url: `/api/plans/${id}/${path}`, headers, payload });
    for (const res of [
      await send("POST", "approve", { revision: 1 }),
      await send("PUT", "tasks", { revision: 1, tasks: [task("claude-opus")] }),
    ]) {
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toMatch(/agent that is available now: claude-sonnet, claude-haiku/);
    }
    const fixed = await send("PUT", "tasks", { revision: 1, tasks: [task("claude-haiku")] });
    expect(fixed.statusCode).toBe(200);
    expect((await send("POST", "approve", { revision: 2 })).statusCode).toBe(200);
    await app.close();
  });

  test("no plan is started when there is no agent to build it", async () => {
    const { app, db } = await setupWith(undefined, { check: async () => "it is not installed" });
    const payload = { goal: "hi", template: "web-dev" };
    const res = await app.inject({ method: "POST", url: "/api/plans", headers, payload });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatch(/no agent is installed and switched on/);
    expect(db.prepare("SELECT COUNT(*) AS n FROM plans").get()?.n).toBe(0);
    expect((await get(app, "/api/agents", auth)).json()).toHaveLength(CLAUDE_IDS.length);
    await app.close();
  });
});

describe("POST /api/plans/:id/start", () => {
  const json = { "content-type": "application/json" };
  const headers = { ...goodHost, ...auth, ...json };
  const fixtures = join(import.meta.dirname, "..", "..", "core", "src", "runner", "fixtures");
  const task = (n: number, dependencies: string[] = []) => ({
    id: `t${n}`,
    goal: `Goal ${n}`,
    allowed_files: [`src/file${n}.ts`],
    acceptance_test: "npm test",
    dependencies,
    role: "builder",
    assigned_agent: "claude-sonnet",
    assignment_reason: "small",
  });

  // A real task runner with a fake builder that changes nothing, so its task ends blocked.
  async function setupRun(options: { git: boolean }) {
    const project = mkdtempSync(join(dir, "project-"));
    if (options.git) {
      const who = ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false"];
      for (const args of [
        ["init", "-q"],
        [...who, "commit", "-q", "--allow-empty", "-m", "first"],
      ]) {
        expect(spawnSync("git", ["-C", project, ...args]).status).toBe(0);
      }
    }
    let runner!: TaskRunner;
    const { app, db } = await setup(PORT, undefined, undefined, (database) => {
      runner = createTaskRunner(database, {
        worktreesRoot: join(project, "..", "worktrees"),
        checks: {
          scratchDir: join(project, "..", "scratch"),
          reviewer: { command: "no-reviewer-in-this-test", extras: {} },
        },
        agents,
        agentsAtOnce: { setting: 3 }, // never what this computer is big enough for
        command: process.execPath,
        extras: {
          prefixArgs: [join(fixtures, "fake-claude.mjs"), "--fixture", join(fixtures, "builder.jsonl")],
        },
      });
      return runner;
    });
    const { id } = createPlan(db, { goal: "g", projectDir: project, model: "opus" });
    const post = (path: string, payload?: string, extra: Record<string, string> = headers, planId = id) =>
      app.inject({ method: "POST", url: `/api/plans/${planId}/${path}`, headers: extra, payload });
    const act = (taskId: string, action: string, payload?: string, extra: Record<string, string> = headers) =>
      app.inject({ method: "POST", url: `/api/tasks/${taskId}/${action}`, headers: extra, payload });
    return { app, db, id, post, act, stop: () => runner.stopRunning() };
  }

  test("approving starts nothing; start gives 202; the plan then shows the live tasks", async () => {
    const { app, db, id, post, stop } = await setupRun({ git: true });
    markPlanProposed(db, id, [task(1), task(2, ["t1"])]);
    expect((await get(app, `/api/plans/${id}`, auth)).json()).not.toHaveProperty("liveTasks");
    const early = await post("start", "{}");
    expect(early.statusCode).toBe(409);
    expect(early.json()).toEqual({ error: "the plan is proposed; only an approved plan can be started" });

    const [first, second] = (await post("approve", JSON.stringify({ revision: 1 }))).json().taskIds;
    const live = async () => (await get(app, `/api/plans/${id}`, auth)).json().liveTasks;
    await new Promise((r) => setTimeout(r, 50));
    expect(await live()).toEqual([
      {
        id: first,
        goal: "Goal 1",
        role: "builder",
        assignedAgent: "claude-sonnet",
        agentProblem: null,
        size: null,
        chosenByUser: false,
        agentChange: null,
        allowedFiles: task(1).allowed_files,
        status: "todo",
        dependencies: [],
        waitingFor: [],
        blockedReason: null,
        secrets: null,
        paused: null,
        cutOff: null,
        repairing: null,
        needs: null,
        triedAgain: null,
        retryWaiting: false,
        review: null,
        failedReviews: 0,
        submittedCommit: null,
        submittedAt: null,
        checkFiles: [],
        skills: [],
        leadAsks: null,
        correctionWaits: false,
        approvedBy: null,
        checks: { project: "not_run", reviewer: "not_run", from: null, findings: null },
        mayStillRun: false,
      },
      {
        id: second,
        goal: "Goal 2",
        role: "builder",
        assignedAgent: "claude-sonnet",
        agentProblem: null,
        size: null,
        chosenByUser: false,
        agentChange: null,
        allowedFiles: task(2).allowed_files,
        status: "todo",
        dependencies: [first],
        waitingFor: [first],
        blockedReason: null,
        secrets: null,
        paused: null,
        cutOff: null,
        repairing: null,
        needs: null,
        triedAgain: null,
        retryWaiting: false,
        review: null,
        failedReviews: 0,
        submittedCommit: null,
        submittedAt: null,
        checkFiles: [],
        skills: [],
        leadAsks: null,
        correctionWaits: false,
        approvedBy: null,
        checks: { project: "not_run", reviewer: "not_run", from: null, findings: null },
        mayStillRun: false,
      },
    ]);

    // No body and no content type is fine too: there is nothing to send.
    const started = await post("start", undefined, { ...goodHost, ...auth });
    expect(started.statusCode).toBe(202);
    expect(started.json()).toEqual({ started: [first], queued: [] });
    const again = await post("start", "{}");
    expect(again.statusCode).toBe(409);
    expect(again.json()).toEqual({ error: "the plan has no task that is ready to start" });

    await expect.poll(async () => (await live())[0].status, { timeout: 10_000 }).toBe("blocked");
    expect((await live())[0].blockedReason).toBe("the builder made no changes");
    expect((await live())[1]).toMatchObject({ status: "todo", blockedReason: null });
    await stop();
    await app.close();
  });

  test("a task blocked because of a key shows where it is and which folder to look in, never the key", async () => {
    const { app, db, id, post, stop } = await setupRun({ git: true });
    markPlanProposed(db, id, [task(1)]);
    const [first] = (await post("approve", JSON.stringify({ revision: 1 }))).json().taskIds;
    const secrets = secretsPayload([{ file: "a.ts", line: 3 }], ["the-value"], { kind: "build" });
    changeTaskStatus(db, first, "claimed");
    changeTaskStatus(db, first, "working");
    changeTaskStatus(db, first, "blocked", { reason: "a key", details: secrets });
    db.prepare("UPDATE tasks SET worktree_path = '/w/one' WHERE id = ?").run(first);
    const answer = await get(app, `/api/plans/${id}`, auth);
    expect(answer.json().liveTasks[0].secrets).toEqual({
      ...{ id: expect.any(Number), places: [{ file: "a.ts", line: 3 }], more: 0, canAllow: true },
      folder: "/w/one",
    });
    expect(answer.body).not.toMatch(/the-value|"salt"|"marks"/);
    await stop();
    await app.close();
  });

  test("a live task says what was checked, without the output once a key was found", async () => {
    const { app, db, id, post, stop } = await setupRun({ git: true });
    markPlanProposed(db, id, [task(1)]);
    const [first] = (await post("approve", JSON.stringify({ revision: 1 }))).json().taskIds;
    const live = async () => (await get(app, `/api/plans/${id}`, auth)).json().liveTasks[0];
    const commit = "a".repeat(40);
    changeTaskStatus(db, first, "claimed");
    recordTaskStarted(db, first, { baseCommit: commit, gitLink: "g" });
    changeTaskStatus(db, first, "review", { details: { commit } });
    const red = { passed: false, filesOk: true, exitCode: 1, outputTail: "CHECK SAYS NO", commit };
    saveEvent(db, { type: "gate_result", taskId: first, payload: red });
    const checks = { project: "failed", reviewer: "not_run", from: "checks", findings: "CHECK SAYS NO" };
    expect(await live()).toMatchObject({ checks, mayStillRun: false, submittedCommit: commit });
    const [submitted] = listEvents(db, { taskId: first, type: "task_submitted" });
    expect(await live()).toMatchObject({ submittedAt: submitted!.timestamp });
    const secrets = secretsPayload([{ file: "a.ts", line: 3 }], ["the-value"], { kind: "build" });
    changeTaskStatus(db, first, "blocked", { reason: "a key", details: { ...secrets, mayStillRun: true } });
    expect(await live()).toMatchObject({ checks: { ...checks, findings: null }, mayStillRun: true });
    await stop();
    await app.close();
  });

  test("says who accepted work, also while it could not be added to the plan", async () => {
    const { app, db, id, post, stop } = await setupRun({ git: true });
    markPlanProposed(db, id, [task(1)]);
    const [first] = (await post("approve", JSON.stringify({ revision: 1 }))).json().taskIds;
    const live = async () => (await get(app, `/api/plans/${id}`, auth)).json().liveTasks[0];
    const commit = "a".repeat(40);
    changeTaskStatus(db, first, "claimed");
    recordTaskStarted(db, first, { baseCommit: commit, gitLink: "g" });
    changeTaskStatus(db, first, "review", { details: { commit } });
    const passed = { passed: true, verdict: "pass", commit };
    saveEvent(db, { type: "gate_result", taskId: first, payload: passed });
    saveEvent(db, { type: "review_result", taskId: first, payload: passed });
    expect(await live()).toMatchObject({ review: "waiting_for_approval", approvedBy: null });
    saveEvent(db, { type: "task_approved", taskId: first, payload: { commit, by: "lead" } });
    expect(await live()).toMatchObject({ status: "review", review: "approved", approvedBy: "lead" });
    await stop();
    await app.close();
  });

  test("unknown plans give 404, a body with anything in it 400, a project without git 409", async () => {
    const { app, db, id, post } = await setupRun({ git: false });
    for (const planId of ["00000000-0000-0000-0000-000000000000", "nope"]) {
      expect((await post("start", "{}", headers, planId)).statusCode).toBe(404);
    }
    for (const body of ['{"tasks":["t1"]}', "[]", "{bad"]) {
      expect((await post("start", body)).statusCode, body).toBe(400);
    }
    expect((await post("start", "x", { ...headers, "content-type": "text/plain" })).statusCode).toBe(415);

    markPlanProposed(db, id, [task(1)]);
    await post("approve", JSON.stringify({ revision: 1 }));
    const res = await post("start", "{}");
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: "the project folder is not a git repository" });
    expect((await get(app, `/api/plans/${id}`, auth)).json().liveTasks[0].status).toBe("todo");
    await app.close();
  });

  test("needs the token, our host and our origin", async () => {
    const { app, db, id, post } = await setupRun({ git: true });
    markPlanProposed(db, id, [task(1)]);
    await post("approve", JSON.stringify({ revision: 1 }));
    expect((await post("start", "{}", { ...goodHost, ...json })).statusCode).toBe(401);
    expect((await post("start", "{}", { ...headers, authorization: "Bearer wrong" })).statusCode).toBe(401);
    expect((await post("start", "{}", { ...headers, host: "evil.com" })).statusCode).toBe(403);
    expect((await post("start", "{}", { ...headers, origin: "http://evil.com" })).statusCode).toBe(403);
    expect((await get(app, `/api/plans/${id}`, auth)).json().liveTasks[0].status).toBe("todo");
    await app.close();
  });

  const ACTIONS = ["stop", "retry", "cancel", "check"];

  test("retry and cancel a task; a dependent task shows what it waits for", async () => {
    const { app, db, id, post, act, stop } = await setupRun({ git: true });
    markPlanProposed(db, id, [task(1), task(2, ["t1"])]);
    const [first, second] = (await post("approve", JSON.stringify({ revision: 1 }))).json().taskIds;
    const live = async () => (await get(app, `/api/plans/${id}`, auth)).json().liveTasks;
    await post("start", "{}");
    await expect.poll(async () => (await live())[0].status, { timeout: 10_000 }).toBe("blocked");

    const notRunning = await act(first, "stop", "{}");
    expect(notRunning.statusCode).toBe(409);
    expect(notRunning.json()).toEqual({
      error: "the task is blocked; only a claimed or working task can be stopped",
    });
    const retried = await act(first, "retry", "{}");
    expect(retried.statusCode).toBe(202);
    expect(retried.json()).toEqual({ queued: false });
    // No body and no content type is fine too: there is nothing to send.
    const stopped = await act(first, "stop", undefined, { ...goodHost, ...auth });
    expect(stopped.statusCode).toBe(202);
    expect(stopped.json()).toEqual({ stopping: true });
    await expect
      .poll(async () => (await live())[0].blockedReason, { timeout: 10_000 })
      .toBe("the user stopped the builder");

    const cancelled = await act(first, "cancel", "{}");
    expect(cancelled.statusCode).toBe(200);
    expect(cancelled.json()).toEqual({ folderLeftBehind: false });
    expect((await act(first, "cancel", "{}")).statusCode).toBe(409);
    expect((await act(first, "retry", "{}")).statusCode).toBe(409);
    expect(await live()).toMatchObject([
      { status: "cancelled", waitingFor: [] },
      { id: second, status: "todo", waitingFor: [first], allowedFiles: task(2).allowed_files },
    ]);
    await stop();
    const late = await act(second, "cancel", "{}");
    expect(late.statusCode).toBe(409);
    expect(late.json()).toEqual({ error: "the server is shutting down" });
    await app.close();
  });

  test("check runs the checks again, also after a block; retry then builds it anew", async () => {
    const { app, db, id, post, act, stop } = await setupRun({ git: true });
    markPlanProposed(db, id, [task(1)]);
    const [first] = (await post("approve", JSON.stringify({ revision: 1 }))).json().taskIds;
    const live = async () => (await get(app, `/api/plans/${id}`, auth)).json().liveTasks[0];
    const early = await act(first, "check", "{}");
    expect(early.statusCode).toBe(409);
    expect(early.json()).toEqual({ error: "the task is todo; only a task in review can be checked" });

    // Handed in before a restart: nobody checks it until the user asks.
    changeTaskStatus(db, first, "claimed");
    changeTaskStatus(db, first, "working");
    changeTaskStatus(db, first, "review", { details: { checkFiles: ["web/package.json"] } });
    expect(await live()).toMatchObject({ status: "review", review: "needs_check", failedReviews: 0 });
    expect((await live()).checkFiles).toEqual(["web/package.json"]);
    // No body and no content type is fine too: there is nothing to send.
    const checking = await act(first, "check", undefined, { ...goodHost, ...auth });
    expect(checking.statusCode).toBe(202);
    expect(checking.json()).toEqual({ checking: true });
    // This made-up task has no commit in the log, so its checks end at once.
    await expect.poll(async () => (await live()).status, { timeout: 10_000 }).toBe("blocked");
    expect(await live()).toMatchObject({
      review: null,
      blockedReason: "the log does not say which work to check",
    });
    // Blocked during its checks: they can be run again, and end the same way here.
    await new Promise((r) => setTimeout(r, 50));
    expect((await act(first, "check", "{}")).statusCode).toBe(202);
    await expect.poll(async () => (await live()).status, { timeout: 10_000 }).toBe("blocked");

    await new Promise((r) => setTimeout(r, 50));
    expect((await act(first, "retry", "{}")).json()).toEqual({ queued: false });
    expect((await live()).checkFiles).toEqual([]);
    // This builder changes nothing, so the new try is blocked while working: nothing to check.
    await expect
      .poll(async () => (await live()).blockedReason, { timeout: 10_000 })
      .toBe("the builder made no changes");
    const nothing = await act(first, "check", "{}");
    expect(nothing.statusCode).toBe(409);
    expect(nothing.json().error).toMatch(/not during its checks/);
    await stop();
    const late = await act(first, "check", "{}");
    expect(late.statusCode).toBe(409);
    expect(late.json()).toEqual({ error: "the server is shutting down" });
    await app.close();
  });

  test("task actions need the token, our host and origin, a task id and an empty body", async () => {
    const { app, db, id, post, act } = await setupRun({ git: true });
    markPlanProposed(db, id, [task(1)]);
    const [first] = (await post("approve", JSON.stringify({ revision: 1 }))).json().taskIds;
    for (const action of ACTIONS) {
      expect((await act(first, action, "{}", { ...goodHost, ...json })).statusCode).toBe(401);
      expect((await act(first, action, "{}", { ...headers, authorization: "Bearer no" })).statusCode).toBe(
        401,
      );
      expect((await act(first, action, "{}", { ...headers, host: "evil.com" })).statusCode).toBe(403);
      expect((await act(first, action, "{}", { ...headers, origin: "http://evil.com" })).statusCode).toBe(
        403,
      );
      for (const unknown of ["00000000-0000-0000-0000-000000000000", "nope", "..%2F.."]) {
        expect((await act(unknown, action, "{}")).statusCode, unknown).toBe(404);
      }
      for (const body of ['{"force":true}', "[]", "{bad"]) {
        expect((await act(first, action, body)).statusCode, body).toBe(400);
      }
      expect((await act(first, action, "x", { ...headers, "content-type": "text/plain" })).statusCode).toBe(
        415,
      );
    }
    expect(getTask(db, first)?.status).toBe("todo");
    await app.close();
  });

  test("approve and send back: exactly the commit on screen, with clear refusals", async () => {
    const { app, db, id, post, act, stop } = await setupRun({ git: true });
    markPlanProposed(db, id, [task(1)]);
    const [first] = (await post("approve", JSON.stringify({ revision: 1 }))).json().taskIds;
    const live = async () => (await get(app, `/api/plans/${id}`, auth)).json().liveTasks[0];
    const collected = async () => (await get(app, `/api/plans/${id}`, auth)).json().collected;
    expect(await collected()).toBeNull();
    const { projectDir } = getPlan(db, id)!;
    const git = (...args: string[]) =>
      spawnSync("git", ["-C", projectDir, ...args], { encoding: "utf8" }).stdout.trim();
    const base = git("rev-parse", "HEAD");
    const branch = `task/${first}`;
    // One new file on the task's branch, made without a checkout.
    const blob = git("hash-object", "-w", "--stdin");
    git("update-index", "--add", "--cacheinfo", `100644,${blob},new.txt`);
    const tree = git("write-tree");
    git("update-index", "--force-remove", "new.txt");
    const who = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];
    const commit = git(...who, "commit-tree", tree, "-p", base, "-m", "work");
    git("branch", branch, commit);
    const approve = (body: unknown, taskId = first) => act(taskId, "approve", JSON.stringify(body));
    const sendBack = (body: unknown, taskId = first) => act(taskId, "send-back", JSON.stringify(body));

    const early = await approve({ commit });
    expect(early.statusCode).toBe(409);
    expect(early.json().error).toMatch(/^the task is todo/);

    // Handed in and passed, as the log would show it after a restart.
    changeTaskStatus(db, first, "claimed");
    setTaskWorkspace(db, first, { branch, worktreePath: join(dir, "nowhere") });
    recordTaskStarted(db, first, { baseCommit: base, gitLink: "g" });
    changeTaskStatus(db, first, "review", { details: { commit } });
    const passed = { passed: true, verdict: "pass", commit };
    saveEvent(db, { type: "gate_result", taskId: first, payload: passed });
    saveEvent(db, { type: "review_result", taskId: first, payload: passed });
    expect(await live()).toMatchObject({ review: "waiting_for_approval", submittedCommit: commit });

    const count = () => listEvents(db, { taskId: first }).length;
    const before = count();
    const badCommits = [
      "",
      "HEAD",
      commit.slice(1),
      commit.toUpperCase() + "A",
      `${commit}\n`,
      "A".repeat(40),
      1,
    ];
    for (const bad of badCommits) {
      expect((await approve({ commit: bad })).statusCode, String(bad)).toBe(400);
      expect((await sendBack({ commit: bad, note: "x" })).statusCode, String(bad)).toBe(400);
    }
    for (const bad of [{}, { commit, force: true }, [], null]) {
      expect((await approve(bad)).statusCode).toBe(400);
      expect((await sendBack(bad)).statusCode).toBe(400);
    }
    for (const note of ["", "  ", "a\u0007b", "a\r\nb", "x".repeat(2001)]) {
      const res = await sendBack({ commit, note });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toMatch(/1 to 2000 characters/);
    }
    for (const unknown of ["00000000-0000-0000-0000-000000000000", "nope"]) {
      expect((await approve({ commit }, unknown)).statusCode).toBe(404);
      expect((await sendBack({ commit, note: "x" }, unknown)).statusCode).toBe(404);
    }
    for (const action of ["approve", "send-back"]) {
      const body = JSON.stringify(action === "approve" ? { commit } : { commit, note: "x" });
      expect((await act(first, action, body, { ...goodHost, ...json })).statusCode).toBe(401);
      expect((await act(first, action, body, { ...headers, host: "evil.com" })).statusCode).toBe(403);
      expect((await act(first, action, body, { ...headers, origin: "http://evil.com" })).statusCode).toBe(
        403,
      );
      expect((await act(first, action)).statusCode).toBe(400);
      expect((await act(first, action, body, { ...headers, "content-type": "text/plain" })).statusCode).toBe(
        415,
      );
    }
    const old = await approve({ commit: "a".repeat(64) });
    expect(old.statusCode).toBe(409);
    expect(old.json()).toEqual({ error: "the work changed since you looked at it" });
    // The longest note, in its longest spelling, gets past the size limit (and is refused later here).
    const escaped = `{"commit":"${commit}","note":"${"\\u00e9".repeat(2000)}"}`;
    const restarted = await act(first, "send-back", escaped);
    expect(restarted.statusCode).toBe(409);
    expect(restarted.json().error).toMatch(/^the app was restarted/);
    expect(count()).toBe(before);

    const approved = await approve({ commit });
    expect(approved.statusCode).toBe(200);
    const merged = git("rev-parse", `plan/${id}`);
    expect(approved.json()).toEqual({
      approved: true,
      collected: { branch: `plan/${id}`, commit: merged },
      folderLeftBehind: false,
    });
    expect(git("rev-parse", "HEAD")).toBe(base);
    expect(await live()).toMatchObject({ status: "done", review: null, submittedCommit: commit });
    expect(await collected()).toEqual({ branch: `plan/${id}`, commit: merged, tasks: [first] });
    const twice = await approve({ commit });
    expect(twice.statusCode).toBe(409);
    expect(twice.json().error).toMatch(/^the task is done; its work is already approved/);
    expect(count()).toBe(before + 2); // approved and merged
    await stop();
    await app.close();
  });

  test("the end of a plan: strict requests, and each action gets exactly what it needs", async () => {
    const calls: unknown[] = [];
    const candidate = "a".repeat(40);
    const done = { branch: "main", candidate, mainBefore: "b".repeat(40), leftover: ["old.txt"] };
    let inMain = false;
    const { app, db } = await setup(PORT, undefined, undefined, () => ({
      ...NO_RUNNER,
      final: {
        check: (id) => (calls.push(["check", id]), { ok: true, inMain }),
        stopCheck: () => ({ ok: false, kind: "refused", reason: "the plan is not being checked" }),
        merge: (...args) => (calls.push(["merge", ...args]), { ok: true, ...done }),
        drop: (...args) => (
          calls.push(["drop", ...args]),
          { ok: true, branch: "plan/x", maybeInMain: false }
        ),
        fix: (...args) => (calls.push(["fix", ...args]), { ok: true, taskId: "t" }),
        undo: {
          check: (id) => (calls.push(["undo/check", id]), { ok: true, undone: inMain }),
          stopCheck: () => ({ ok: true }),
          undo: (...args) => (calls.push(["undo", ...args]), { ok: true, ...done }),
        },
      },
    }));
    const planId = "00000000-0000-4000-8000-000000000000";
    const send = (action: string, payload?: string, extra: Record<string, string> = headers, plan = planId) =>
      app.inject({ method: "POST", url: `/api/plans/${plan}/${action}`, headers: extra, payload });

    const bodies = {
      check: "{}",
      "stop-check": "{}",
      merge: `{"candidate":"${candidate}"}`,
      drop: `{"commit":"${candidate}"}`,
      fix: `{"commit":"${candidate}","note":""}`,
      "undo/check": "{}",
      "undo/stop-check": "{}",
      undo: `{"candidate":"${candidate}"}`,
    };
    for (const [action, body] of Object.entries(bodies)) {
      expect((await send(action, body, { ...goodHost, ...json })).statusCode).toBe(401);
      expect((await send(action, body, { ...headers, host: "evil.com" })).statusCode).toBe(403);
      expect((await send(action, body, { ...headers, origin: "http://evil.com" })).statusCode).toBe(403);
      expect((await send(action, body, headers, "nope")).statusCode).toBe(404);
      expect((await send(action, body, { ...headers, "content-type": "text/plain" })).statusCode).toBe(415);
      for (const bad of ['{"force":true}', "[]", "{bad", '{"candidate":"HEAD"}', '{"commit":"HEAD"}']) {
        expect((await send(action, bad)).statusCode, `${action} ${bad}`).toBe(400);
      }
    }
    expect((await send("merge")).statusCode).toBe(400);
    expect((await send("drop")).statusCode).toBe(400);
    const notABoolean = `{"candidate":"${candidate}","despiteFailure":"yes"}`;
    expect((await send("undo", notABoolean)).statusCode).toBe(400);
    expect(calls).toEqual([]);

    const undoing = await send("undo/check", "{}");
    expect([undoing.statusCode, undoing.json()]).toEqual([202, { checking: true, undone: false }]);
    expect((await send("undo/stop-check", "{}")).statusCode).toBe(202);
    const undone = await send("undo", bodies.undo);
    expect([undone.statusCode, undone.json()]).toEqual([200, { undone: true, ...done }]);
    await send("undo", `{"candidate":"${candidate}","despiteFailure":true}`);
    expect(calls.splice(0)).toEqual([
      ["undo/check", planId],
      ["undo", planId, candidate, false],
      ["undo", planId, candidate, true],
    ]);

    const checked = await send("check", undefined, { ...goodHost, ...auth });
    expect([checked.statusCode, checked.json()]).toEqual([202, { checking: true, inMain: false }]);
    inMain = true;
    const already = await send("check", "{}");
    expect([already.statusCode, already.json()]).toEqual([200, { checking: false, inMain: true }]);
    const stopped = await send("stop-check", "{}");
    expect([stopped.statusCode, stopped.json()]).toEqual([409, { error: "the plan is not being checked" }]);
    const merged = await send("merge", bodies.merge);
    expect([merged.statusCode, merged.json()]).toEqual([200, { merged: true, ...done }]);
    const dropped = await send("drop", bodies.drop);
    expect([dropped.statusCode, dropped.json()]).toEqual([
      200,
      { dropped: true, branch: "plan/x", maybeInMain: false },
    ]);
    const fixing = await send("fix", bodies.fix);
    expect([fixing.statusCode, fixing.json()]).toEqual([202, { taskId: "t" }]);
    expect(calls.pop()).toEqual(["fix", planId, candidate, ""]);
    expect(calls).toEqual([
      ["check", planId],
      ["check", planId],
      ["merge", planId, candidate],
      ["drop", planId, candidate],
    ]);
    db.close();
    await app.close();
  });

  test("the difference of a task: only read, behind the same checks, with its commit", async () => {
    const answer = {
      ...{ commit: "a".repeat(40), text: "diff --git", cutFiles: 2 },
      ...{ files: ["a.ts", "b.ts"], moreFiles: 1 },
    };
    const id = "00000000-0000-4000-8000-000000000000";
    const { app } = await setup(PORT, undefined, undefined, () => ({
      ...NO_RUNNER,
      difference: (taskId) =>
        taskId === id ? { ok: true, ...answer } : { ok: false, kind: "refused", reason: "no work yet" },
    }));
    const ask = (task: string, extra: Record<string, string> = { ...goodHost, ...auth }) =>
      app.inject({ method: "GET", url: `/api/tasks/${task}/difference`, headers: extra });
    expect((await ask(id, goodHost)).statusCode).toBe(401);
    expect((await ask(id, { ...auth, host: "evil.com" })).statusCode).toBe(403);
    expect((await ask("nope")).statusCode).toBe(404);
    const shown = await ask(id);
    expect([shown.statusCode, shown.json()]).toEqual([200, answer]);
    const none = await ask(id.replace("4000", "4001"));
    expect([none.statusCode, none.json()]).toEqual([409, { error: "no work yet" }]);
    await app.close();
  });

  test("a fix of one task passes the note on", async () => {
    const calls: unknown[] = [];
    const { app } = await setup(PORT, undefined, undefined, () => ({
      ...NO_RUNNER,
      fix: (...args) => (calls.push(args), { ok: true, queued: false }),
    }));
    const taskId = "00000000-0000-4000-8000-000000000000";
    const send = (payload: string, extra: Record<string, string> = headers) =>
      app.inject({ method: "POST", url: `/api/tasks/${taskId}/fix`, headers: extra, payload });
    expect((await send('{"note":""}', { ...goodHost, ...json })).statusCode).toBe(401);
    for (const bad of ["{}", '{"note":1}', '{"note":"x","all":true}']) {
      expect((await send(bad)).statusCode, bad).toBe(400);
    }
    expect((await send('{"note":"x"}')).statusCode).toBe(202);
    expect(calls).toEqual([[taskId, "x"]]);
    await app.close();
  });

  test("not-secret passes on which finding the user looked at", async () => {
    const calls: unknown[] = [];
    const { app } = await setup(PORT, undefined, undefined, () => ({
      ...NO_RUNNER,
      allowSecrets: (...args) => (calls.push(args), { ok: true }),
    }));
    const taskId = "00000000-0000-4000-8000-000000000000";
    const send = (payload: string, extra: Record<string, string> = headers) =>
      app.inject({ method: "POST", url: `/api/tasks/${taskId}/not-secret`, headers: extra, payload });
    expect((await send('{"finding":7}', { ...goodHost, ...json })).statusCode).toBe(401);
    for (const bad of ["{}", '{"finding":"7"}', '{"finding":0}', '{"finding":7,"all":true}']) {
      expect((await send(bad)).statusCode, bad).toBe(400);
    }
    expect(calls).toEqual([]);
    const res = await send('{"finding":7}');
    expect([res.statusCode, res.json()]).toEqual([202, { checking: true }]);
    expect(calls).toEqual([[taskId, 7]]);
    await app.close();
  });

  test("send-back passes the commit and the note on, and answers 202", async () => {
    const calls: unknown[] = [];
    const { app } = await setup(PORT, undefined, undefined, () => ({
      ...NO_RUNNER,
      sendBack: (...args) => (calls.push(args), { ok: true }),
    }));
    const taskId = "00000000-0000-0000-0000-000000000000";
    const payload = JSON.stringify({ commit: "a".repeat(40), note: "bigger\n\ttext" });
    const res = await app.inject({ method: "POST", url: `/api/tasks/${taskId}/send-back`, headers, payload });
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ sentBack: true });
    expect(calls).toEqual([[taskId, "a".repeat(40), "bigger\n\ttext"]]);
    await app.close();
  });

  test("the connection routes are behind the same token, host and origin checks", async () => {
    let checks = 0;
    const view = { checkedAt: null, isChecking: true, isWindows: false, tools: [], crew: null };
    const { app } = await setup(PORT, undefined, undefined, undefined, agents, {
      view: () => view,
      check: async () => (checks++, view),
      setAgent: () => ({ ok: true }),
      setTool: async () => ({ ok: true }),
      setMember: async () => ({ ok: true }),
    });
    const routes = [
      { method: "GET" as const, url: "/api/connections" },
      { method: "POST" as const, url: "/api/connections/check", payload: {} },
      { method: "PUT" as const, url: "/api/connections/agents/claude-opus", payload: { on: false } },
      { method: "PUT" as const, url: "/api/connections/tools/opencode", payload: { on: false } },
      {
        method: "PUT" as const,
        url: "/api/connections/crew/lead",
        payload: { tool: "claude", model: "opus" },
      },
    ];
    for (const route of routes) {
      const bare = await app.inject({ ...route, headers: goodHost });
      expect(bare.statusCode).toBe(401);
      for (const bad of [{ host: "evil.com" }, { ...goodHost, origin: "http://evil.com" }]) {
        expect((await app.inject({ ...route, headers: { ...auth, ...bad } })).statusCode).toBe(403);
      }
      const ok = await app.inject({ ...route, headers: { ...goodHost, ...auth } });
      expect(ok.json()).toEqual(view);
    }
    expect(checks).toBe(1);
    await app.close();
  });
});
