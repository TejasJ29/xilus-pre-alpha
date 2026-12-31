// What the agents at work do now, for the office. Few facts and quickly read, because the page asks often.
// Registered on the same app, so the host, origin and token checks in server.ts already apply.
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { listActivity } from "../../core/src/run/activity.ts";
import type { Database } from "../../core/src/storage/db.ts";

export function registerActivityRoutes(
  app: FastifyInstance,
  db: Database,
  fail: (reply: FastifyReply, status: number) => FastifyReply,
): void {
  app.get("/api/activity", async (request, reply) => {
    if (!z.strictObject({}).safeParse(request.query).success) return fail(reply, 400);
    return listActivity(db);
  });
}
