// Usage: the tokens used in a window of time (read-only), and the user's Claude allowance with the
// limits at which the app pauses. These routes pause nothing themselves.
// Registered on the same app, so the host, origin and token checks in server.ts already apply.
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { goOnAnyway, readAllowance, saveLimits } from "../../core/src/storage/allowance.ts";
import type { Crew } from "../../core/src/agents/crew.ts";
import { KNOWN_TOOLS } from "../../core/src/agents/known-tools.ts";
import type { AgentRegistry } from "../../core/src/agents/registry.ts";
import type { Database } from "../../core/src/storage/db.ts";
import { usageByTool } from "../../core/src/storage/tool-usage.ts";
import { usageSummary } from "../../core/src/storage/usage.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_DAYS = 90;

// Strict whole number from a query string: digits only, then the range.
const usageQuery = z.strictObject({
  days: z
    .string()
    .regex(/^\d{1,3}$/)
    .transform(Number)
    .pipe(z.number().int().min(1).max(MAX_DAYS))
    .optional(),
});

// Whole percentages; null switches the pause for that window off. Both must be given, so that a
// missing one is never read as "off".
const limit = z.number().int().min(10).max(100).nullable();
const limitsBody = z.strictObject({ five_hour: limit, seven_day: limit });
// There is nothing to choose, so the body is empty: no body at all, or {}.
const emptyBody = z.strictObject({}).nullish();

export function registerUsageRoutes(
  app: FastifyInstance,
  db: Database,
  { agents, crew }: { agents: Pick<AgentRegistry, "availableIds" | "find">; crew?: Pick<Crew, "view"> },
  fail: (reply: FastifyReply, status: number) => FastifyReply,
): void {
  // days=1 is the last 24 hours. The window is computed here, never taken from the request.
  app.get("/api/usage", async (request, reply) => {
    const query = usageQuery.safeParse(request.query);
    if (!query.success) return fail(reply, 400);
    const days = query.data.days ?? 1;
    const until = new Date();
    const window = {
      since: new Date(until.getTime() - days * DAY_MS).toISOString(),
      until: until.toISOString(),
    };
    return { ...usageSummary(db, window), ...window };
  });

  // Every AI that can work now, was chosen for a job or worked in the last day, the Lead's first.
  app.get("/api/usage/tools", async (request, reply) => {
    if (!z.strictObject({}).safeParse(request.query).success) return fail(reply, 400);
    const used = usageByTool(db);
    const members = Object.values(crew?.view() ?? {}).filter(({ isChosen }) => isChosen);
    const able = agents.availableIds().flatMap((id) => {
      const found = agents.find(id);
      return found.ok ? [found.adapter.id] : [];
    });
    const ids = new Set([...members.map(({ tool }) => tool), ...able, ...used.keys()]);
    return [...ids].map((id) => ({
      id,
      name: KNOWN_TOOLS.find((tool) => tool.id === id)?.name ?? id,
      ...(used.get(id) ?? { limits: [], day: { read: 0, written: 0 } }),
    }));
  });

  app.get("/api/allowance", async (request, reply) => {
    if (!z.strictObject({}).safeParse(request.query).success) return fail(reply, 400);
    return readAllowance(db);
  });

  app.put("/api/allowance/limits", { bodyLimit: 1024 }, async (request, reply) => {
    const body = limitsBody.safeParse(request.body);
    if (!body.success) return fail(reply, 400);
    saveLimits(db, body.data);
    return readAllowance(db);
  });

  // "Go on anyway": the user overrules the pause until that window starts anew.
  app.post("/api/allowance/ignore", { bodyLimit: 1024 }, async (request, reply) => {
    if (!emptyBody.safeParse(request.body).success) return fail(reply, 400);
    if (!goOnAnyway(db)) return reply.code(409).send({ error: "nothing is paused" });
    return readAllowance(db);
  });
}
