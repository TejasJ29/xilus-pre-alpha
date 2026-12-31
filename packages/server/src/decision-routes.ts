// The decision log: who decided what, when and why, newest first. It only reads.
// Registered on the same app, so the host, origin and token checks in server.ts already apply.
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { createDecisionReader, DECIDERS } from "../../core/src/decisions/read-decisions.ts";
import type { Database } from "../../core/src/storage/db.ts";
import { PLAN_ID as UUID } from "./plan-routes.ts";

const USUAL_LIMIT = 50;
const MAX_LIMIT = 100;

// Strict whole number from a query string: digits only, then the range.
const wholeNumber = (max: number) =>
  z
    .string()
    .regex(/^\d{1,15}$/)
    .transform(Number)
    .pipe(z.number().min(1).max(max));

const decisionsQuery = z.strictObject({
  limit: wholeNumber(MAX_LIMIT).optional(),
  before: wholeNumber(Number.MAX_SAFE_INTEGER).optional(), // `next` of the page before
  after: wholeNumber(Number.MAX_SAFE_INTEGER).optional(), // `newest` of an earlier look: only what came later
  plan: z.string().regex(UUID).optional(),
  task: z.string().regex(UUID).optional(),
  who: z.enum(DECIDERS).optional(),
});

export function registerDecisionRoutes(
  app: FastifyInstance,
  db: Database,
  fail: (reply: FastifyReply, status: number) => FastifyReply,
): void {
  const read = createDecisionReader(db);
  app.get("/api/decisions", async (request, reply) => {
    const query = decisionsQuery.safeParse(request.query);
    if (!query.success) return fail(reply, 400);
    const { limit = USUAL_LIMIT, before, after, plan, task, who } = query.data;
    return read({ limit, before, after, planId: plan, taskId: task, who });
  });
}
