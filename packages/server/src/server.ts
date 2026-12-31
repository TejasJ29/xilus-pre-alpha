// The local server: JSON API + live event stream + the built page.
// Every request passes the checks in the onRequest hook before any route runs.
import Fastify, {
  type FastifyError,
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
} from "fastify";
import { createHash, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import type { Database } from "../../core/src/storage/db.ts";
import { listEvents, listLatestEvents } from "../../core/src/storage/events.ts";
import { registerGithubRoutes, type GithubActions } from "./github-routes.ts";
import { registerActivityRoutes } from "./activity-routes.ts";
import { registerStepLogRoutes } from "./step-log-routes.ts";
import { registerReportRoutes } from "./report-routes.ts";
import { registerAgentRoutes, type ConnectionActions } from "./agent-routes.ts";
import type { Attachments } from "../../core/src/storage/attachments.ts";
import { registerAttachmentRoutes } from "./attachment-routes.ts";
import { registerChatRoutes, type ChatActions } from "./chat-routes.ts";
import { registerDecisionRoutes } from "./decision-routes.ts";
import { registerLeadChatRoutes, type LeadChatActions } from "./lead-chat-routes.ts";
import { registerPlanRoutes, type PlanningConfig } from "./plan-routes.ts";
import { registerProjectRoutes, type ProjectActions } from "./project-routes.ts";
import { registerPreviewRoutes, type PreviewActions } from "./preview-routes.ts";
import { registerRunRoutes, type RunActions } from "./run-routes.ts";
import { registerUsageRoutes } from "./usage-routes.ts";
import { buildStaticFiles } from "./static-files.ts";

// Timeouts and limits. The defaults are for real use; tests pass small values so they run fast.
export type ServerLimits = {
  requestTimeoutMs: number; // time to receive a whole request (headers and body)
  connectionTimeoutMs: number; // a socket with no traffic at all for this long is closed
  keepAliveTimeoutMs: number; // an idle keep-alive connection is closed after this
  checkIntervalMs: number; // how often Node looks for requests past requestTimeoutMs
  maxConnections: number; // open sockets at once; more are refused by Node
  pingMs: number; // a comment line on every stream, so it never looks idle
  drainTimeoutMs: number; // a stream whose client stops reading is dropped after this
};

export const DEFAULT_LIMITS: ServerLimits = {
  requestTimeoutMs: 10_000,
  // Must stay well above pingMs: streams only send pings when nothing happens.
  connectionTimeoutMs: 60_000,
  keepAliveTimeoutMs: 5_000,
  checkIntervalMs: 2_000,
  maxConnections: 50,
  pingMs: 15_000,
  drainTimeoutMs: 30_000,
};

export type ServerOptions = {
  db: Database;
  token: string;
  port: number;
  webDir: string;
  planning: PlanningConfig;
  runner: RunActions; // main.ts keeps the rest, to stop builders on shutdown
  chat?: ChatActions; // without it there are no chat routes (tests of other things)
  leadChat?: LeadChatActions; // the same
  attachments?: Attachments; // files for both
  previews?: PreviewActions; // the same
  connections?: ConnectionActions; // the same
  projects?: ProjectActions; // the same
  github?: GithubActions; // the same
  pickup?: () => PickedUp | null; // what this start of the app picked up again, for one line on the page
  limits?: Partial<ServerLimits>;
};

// `id` is new at every start, so that a page says it only once.
export type PickedUp = {
  id: string;
  steps: number;
  checks: number;
  plans: number;
  answers: number;
  held: number;
};

const MAX_STREAMS = 10;
const POLL_MS = 500;
const STREAM_BATCH = 100; // events read from the database at a time for one stream

const SECURITY_HEADERS: Record<string, string> = {
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'; frame-src http://*.localhost:*; frame-ancestors 'none'", // frame-src: only previews
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
};

// The two routes that serve the page. Everything else needs the token.
const STATIC_ROUTES = ["/", "/*"];

const ERROR_TEXT = new Map<number, string>([
  [400, "bad request"],
  [401, "unauthorized"],
  [403, "forbidden"],
  [404, "not found"],
  [413, "payload too large"],
  [415, "unsupported media type"],
  [429, "too many streams"],
]);

// Strict integer from a query string: digits only, within [min, max].
function intParam(min: number, max: number) {
  return z
    .string()
    .regex(/^\d{1,15}$/)
    .transform(Number)
    .pipe(z.number().min(min).max(max));
}

// latest=N asks for the newest N events (still oldest first), for a page's first load.
// It replaces afterId and limit, so combining them is refused rather than guessed at.
const eventsQuery = z
  .strictObject({
    afterId: intParam(0, Number.MAX_SAFE_INTEGER).optional(),
    taskId: z.string().min(1).max(100).optional(),
    limit: intParam(1, 500).optional(),
    latest: intParam(1, 1000).optional(),
  })
  .refine((q) => q.latest === undefined || (q.afterId === undefined && q.limit === undefined));
const streamQuery = z.strictObject({ afterId: intParam(0, Number.MAX_SAFE_INTEGER).optional() });

function digest(text: string): Buffer {
  return createHash("sha256").update(text).digest();
}

// Hashing first makes both buffers 32 bytes, so the comparison time never depends on
// the length or content of what the caller sent.
function tokenMatches(header: string | undefined, token: string): boolean {
  if (header === undefined || !header.startsWith("Bearer ")) return false;
  return timingSafeEqual(digest(header.slice(7)), digest(token));
}

function pathOf(request: FastifyRequest): string {
  return request.raw.url?.split("?")[0] ?? "";
}

function needsToken(request: FastifyRequest): boolean {
  const url = request.routeOptions.url;
  const isStatic = url !== undefined && STATIC_ROUTES.includes(url);
  // The path check is a second net: it also catches odd spellings of /api.
  return !isStatic || pathOf(request).toLowerCase().startsWith("/api");
}

function fail(reply: FastifyReply, status: number) {
  // A refused caller gets no keep-alive socket to try again on.
  if (status === 401 || status === 403) reply.header("Connection", "close");
  return reply.code(status).send({ error: ERROR_TEXT.get(status) ?? "error" });
}

// Fastify's frameworkErrors reply has a very generic type; this one is the plain reply.
function answerBadUrl(reply: FastifyReply) {
  reply.headers({ ...SECURITY_HEADERS, "Cache-Control": "no-store", Connection: "close" });
  return reply.code(400).send({ error: "bad request" });
}

export function buildServer(options: ServerOptions): FastifyInstance {
  const { db, token, port, webDir, planning, runner } = options;
  const limits: ServerLimits = { ...DEFAULT_LIMITS, ...options.limits };
  // logger off: log lines would contain URLs and could leak the token.
  const app = Fastify({
    logger: false,
    bodyLimit: 64 * 1024,
    // Fastify adds HEAD routes for GET routes by default; HEAD must not open a stream.
    exposeHeadRoutes: false,
    // Slow or stalled clients must not hold sockets forever. requestTimeout only covers receiving
    // the request, so a long-running event stream (a GET, received at once) is not cut by it.
    requestTimeout: limits.requestTimeoutMs,
    connectionTimeout: limits.connectionTimeoutMs,
    keepAliveTimeout: limits.keepAliveTimeoutMs,
    http: { headersTimeout: limits.requestTimeoutMs, connectionsCheckingInterval: limits.checkIntervalMs },
    // A URL Fastify cannot even decode (e.g. /%zz) never reaches our hooks, so it gets its
    // own short answer here: generic text, our headers, nothing from the request echoed back.
    frameworkErrors: (_error, _request, reply) => answerBadUrl(reply),
  });
  app.server.maxConnections = limits.maxConnections;
  // Fastify parses text/plain bodies by default. Every body we accept is JSON, so anything else
  // must be refused with 415 before a route sees it.
  app.removeContentTypeParser("text/plain");
  const allowedHosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  const allowedOrigins = [`http://127.0.0.1:${port}`, `http://localhost:${port}`];
  const staticFiles = buildStaticFiles(webDir);
  const stopStreamFns = new Set<() => void>();

  app.addHook("onRequest", async (request, reply) => {
    // Host check: stops DNS rebinding (a hostile site pointing its name at 127.0.0.1).
    const host = request.headers.host;
    if (host === undefined || !allowedHosts.includes(host)) return fail(reply, 403);
    // Origin check: stops other websites from calling us from the user's browser.
    const origin = request.headers.origin;
    if (origin !== undefined && !allowedOrigins.includes(origin)) return fail(reply, 403);
    // Browsers send Sec-Fetch-Site; only same-origin and typed-in (none) requests are ours.
    const fetchSite = request.headers["sec-fetch-site"];
    if (fetchSite !== undefined && fetchSite !== "same-origin" && fetchSite !== "none") {
      return fail(reply, 403);
    }
    if (needsToken(request) && !tokenMatches(request.headers.authorization, token)) {
      return fail(reply, 401);
    }
  });

  app.addHook("onSend", async (request, reply, payload) => {
    reply.headers(SECURITY_HEADERS);
    if (needsToken(request)) reply.header("Cache-Control", "no-store");
    // Who needs no token must not be able to sit on all the connections.
    else reply.header("Connection", "close");
    return payload;
  });

  app.setErrorHandler((error: FastifyError, _request, reply) => {
    // Only client errors keep their status; the message is never sent (no stack traces).
    const status =
      typeof error.statusCode === "number" && error.statusCode >= 400 && error.statusCode < 500
        ? error.statusCode
        : 500;
    return reply
      .code(status)
      .send({ error: ERROR_TEXT.get(status) ?? (status < 500 ? "bad request" : "internal error") });
  });
  app.setNotFoundHandler((_request, reply) => fail(reply, 404));

  // Streams are long-lived: end them first so closing the server does not wait forever.
  app.addHook("preClose", async () => {
    for (const stop of [...stopStreamFns]) stop();
  });

  app.get("/api/health", async () => ({ ok: true }));

  app.get("/api/events", async (request, reply) => {
    const query = eventsQuery.safeParse(request.query);
    if (!query.success) return fail(reply, 400);
    const { latest, ...filter } = query.data;
    if (latest !== undefined) return listLatestEvents(db, latest, filter.taskId);
    return listEvents(db, { ...filter, limit: filter.limit ?? 200 });
  });

  app.get("/api/events/stream", (request, reply) => {
    const query = streamQuery.safeParse(request.query);
    if (!query.success) return fail(reply, 400);
    if (stopStreamFns.size >= MAX_STREAMS) return fail(reply, 429);

    // We write to the raw socket ourselves, so the onSend hook will not run: add headers here.
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      "Cache-Control": "no-store",
      "Content-Type": "text/event-stream",
      Connection: "keep-alive",
    });
    let lastId = query.data.afterId ?? 0;
    let stopped = false;
    let drainTimer: ReturnType<typeof setTimeout> | undefined;

    // Writes events until we are caught up or the socket's buffer is full. When res.write()
    // returns false the client is behind: stop, and go on only once the buffer has drained.
    // lastId is always the last event handed to res.write(), so nothing is skipped or repeated.
    function pump() {
      if (stopped || drainTimer !== undefined) return;
      try {
        for (;;) {
          const batch = listEvents(db, { afterId: lastId, limit: STREAM_BATCH });
          for (const event of batch) {
            const roomLeft = res.write(`data: ${JSON.stringify(event)}\n\n`);
            lastId = event.id;
            if (!roomLeft) return waitForDrain();
          }
          if (batch.length < STREAM_BATCH) return;
        }
      } catch {
        stop(true);
      }
    }

    function waitForDrain() {
      // A client that never reads again is dropped. destroy, not end: end() would wait for it.
      drainTimer = setTimeout(() => stop(true), limits.drainTimeoutMs);
      res.once("drain", () => {
        clearTimeout(drainTimer);
        drainTimer = undefined;
        pump();
      });
    }

    // Poll the database: agents may run in another process, so the DB (not memory) is the source of truth.
    const poll = setInterval(pump, POLL_MS);
    // The ping keeps proxies and the browser from treating a quiet stream as dead.
    const ping = setInterval(() => {
      if (drainTimer !== undefined) return; // the client is behind already: data, not pings, is waiting
      try {
        res.write(": ping\n\n");
      } catch {
        stop(true);
      }
    }, limits.pingMs);

    // Safe to call from several places (close, error, timers): it only runs once.
    function stop(hard = false) {
      if (stopped) return;
      stopped = true;
      clearInterval(poll);
      clearInterval(ping);
      clearTimeout(drainTimer);
      stopStreamFns.delete(stop);
      if (hard) res.destroy();
      else res.end();
    }
    stopStreamFns.add(stop);
    request.raw.on("close", () => stop(true));
    res.on("close", () => stop(true));
    res.on("error", () => stop(true));
    res.write(": open\n\n");
  });

  registerPlanRoutes(app, db, planning, runner.reviewState, fail);
  registerAgentRoutes(app, planning.agents, options.connections, fail);
  registerRunRoutes(app, runner, fail);
  if (options.github) registerGithubRoutes(app, options.github, fail);
  app.get("/api/pickup", async () => options.pickup?.() ?? null);
  registerUsageRoutes(app, db, planning, fail);
  registerDecisionRoutes(app, db, fail);
  registerActivityRoutes(app, db, fail);
  registerStepLogRoutes(app, db, fail);
  registerReportRoutes(app, db, fail);
  if (options.projects) registerProjectRoutes(app, options.projects, fail);
  if (options.chat) registerChatRoutes(app, options.chat, options.attachments, fail);
  if (options.leadChat) registerLeadChatRoutes(app, options.leadChat, options.attachments, fail);
  if (options.attachments) registerAttachmentRoutes(app, options.attachments, fail);
  if (options.previews) registerPreviewRoutes(app, db, planning.finalView, options.previews, fail);

  const sendFile = async (request: FastifyRequest, reply: FastifyReply) => {
    // Strip the query string, then look the raw path up as-is. No decoding, no joining.
    let url = pathOf(request);
    if (url === "/") {
      if (staticFiles === null) {
        return reply.code(503).type("text/plain; charset=utf-8").send("page not built, run npm run app");
      }
      url = "/index.html";
    }
    const file = staticFiles?.get(url);
    if (file === undefined) return fail(reply, 404);
    // file.path came from the startup listing, not from the request.
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- path comes from the startup listing, not the request
    const body = await readFile(file.path);
    return reply.header("Cache-Control", "no-cache").type(file.contentType).send(body);
  };
  app.get("/", sendFile);
  app.get("/*", sendFile);

  return app;
}
