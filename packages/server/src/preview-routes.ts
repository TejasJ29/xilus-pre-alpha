// Opens the finished work of a plan as a web page. The preview gets its own little server with its own
// address (core/src/preview); this route only starts it and tells the page where it is.
// Which version is shown is decided here: the request names a plan and never a commit.
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import type { FinalView } from "../../core/src/run/finish-plan.ts";
import type { Previews } from "../../core/src/preview/previews.ts";
import type { Database } from "../../core/src/storage/db.ts";
import { getPlan, type Plan } from "../../core/src/storage/plans.ts";
import { PLAN_ID, type PlanningConfig } from "./plan-routes.ts";

const emptyBody = z.strictObject({}).nullish();

export type PreviewActions = Pick<Previews, "start">;

// What the plan made. Before the last check only its tasks say so, with the files each one may change.
function filesOf(plan: Plan, contents: FinalView["contents"]): string[] {
  if (contents !== null) return contents.files.filter((f) => !f.notFromPlan).map((f) => f.path);
  return ((plan.tasks ?? []) as { allowed_files?: string[] }[]).flatMap((task) => task.allowed_files ?? []);
}

export function registerPreviewRoutes(
  app: FastifyInstance,
  db: Database,
  finalView: PlanningConfig["finalView"],
  previews: PreviewActions,
  fail: (reply: FastifyReply, status: number) => FastifyReply,
): void {
  // 200: {url, note}. 409: there is nothing to show, with the reason in plain words.
  app.post("/api/plans/:id/preview", { bodyLimit: 1024 }, async (request, reply) => {
    const { id } = request.params as { id: string };
    if (!PLAN_ID.test(id)) return fail(reply, 404);
    if (!emptyBody.safeParse(request.body).success) return fail(reply, 400);
    const plan = getPlan(db, id);
    if (plan === null) return fail(reply, 404);
    const final = finalView?.(id);
    // What the final OK is about, or else the work as it was collected so far.
    const commit = final?.candidate ?? final?.planTip ?? null;
    if (commit === null) return reply.code(409).send({ error: "There is nothing to show yet." });
    const result = await previews.start(plan.projectDir, commit, filesOf(plan, final?.contents ?? null));
    if (!result.ok) return reply.code(409).send({ error: result.reason });
    return reply.send({ url: result.url, note: result.note });
  });
}
