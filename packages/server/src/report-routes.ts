// The report about one job, and what a step usually takes. Both only read.
// Registered on the same app, so the host, origin and token checks in server.ts already apply.
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { readJobReport, usualStep } from "../../core/src/report/job-report.ts";
import type { Database } from "../../core/src/storage/db.ts";
import { PLAN_ID as UUID } from "./plan-routes.ts";

const params = z.strictObject({ id: z.string().regex(UUID) });
const nothing = z.strictObject({});

export function registerReportRoutes(
  app: FastifyInstance,
  db: Database,
  fail: (reply: FastifyReply, status: number) => FastifyReply,
): void {
  app.get("/api/plans/:id/report", async (request, reply) => {
    const asked = params.safeParse(request.params);
    if (!asked.success || !nothing.safeParse(request.query).success) return fail(reply, 400);
    return readJobReport(db, asked.data.id) ?? fail(reply, 404);
  });

  app.get("/api/usual-step", async (request, reply) => {
    if (!nothing.safeParse(request.query).success) return fail(reply, 400);
    return { usual: usualStep(db) };
  });
}
