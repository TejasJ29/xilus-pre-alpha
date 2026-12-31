// What the agent of one step did, line by line. It only reads.
// Registered on the same app, so the host, origin and token checks in server.ts already apply.
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { readStepLog } from "../../core/src/run/step-log.ts";
import type { Database } from "../../core/src/storage/db.ts";
import { PLAN_ID as UUID } from "./plan-routes.ts";

const params = z.strictObject({ id: z.string().regex(UUID) });
const query = z.strictObject({
  before: z
    .string()
    .regex(/^\d{1,15}$/)
    .transform(Number)
    .optional(),
});

export function registerStepLogRoutes(
  app: FastifyInstance,
  db: Database,
  fail: (reply: FastifyReply, status: number) => FastifyReply,
): void {
  app.get("/api/tasks/:id/log", async (request, reply) => {
    const [asked, more] = [params.safeParse(request.params), query.safeParse(request.query)];
    if (!asked.success || !more.success) return fail(reply, 400);
    return readStepLog(db, asked.data.id, more.data) ?? fail(reply, 404);
  });
}
