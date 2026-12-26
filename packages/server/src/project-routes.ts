// Routes for the list of projects the user can choose from. Registered on the same app, so the host, origin
// and token checks in server.ts already apply.
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import type { ChooseResult, Projects } from "../../core/src/run/projects.ts";

const chooseBody = z.strictObject({ id: z.string().regex(/^[0-9a-f]{16}$/) });
const downloadBody = z.strictObject({ name: z.string().max(150) });

export type ProjectActions = Pick<Projects, "current" | "view" | "choose" | "github" | "download">;

export function registerProjectRoutes(
  app: FastifyInstance,
  projects: ProjectActions,
  fail: (reply: FastifyReply, status: number) => FastifyReply,
): void {
  const answer = (reply: FastifyReply, result: ChooseResult) =>
    result.ok ? projects.view() : reply.code(409).send({ error: result.reason });

  app.get("/api/projects", async () => projects.view());
  // On its own, because GitHub can be slow to answer.
  app.get("/api/projects/github", async () => projects.github());

  app.put("/api/projects/current", { bodyLimit: 1024 }, async (request, reply) => {
    const body = chooseBody.safeParse(request.body);
    return body.success ? answer(reply, projects.choose(body.data.id)) : fail(reply, 400);
  });

  // Answers at once: the list says when the download has ended.
  app.post("/api/projects/downloads", { bodyLimit: 1024 }, async (request, reply) => {
    const body = downloadBody.safeParse(request.body);
    return body.success ? answer(reply, projects.download(body.data.name)) : fail(reply, 400);
  });
}
