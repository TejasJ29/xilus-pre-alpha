// Routes for the project on GitHub. Registered on the same app, so the host, origin and token checks in
// server.ts already apply: only the user's page can reach them. Every action carries what the user was
// shown, and core/src/run/github.ts refuses it if that is no longer so.
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import type { Github, Result } from "../../core/src/run/github.ts";

const repo = z.string().max(150);
const commit = z.string().regex(/^[0-9a-f]{40}$/);
const publishBody = z.strictObject({ name: z.string().max(100), isPrivate: z.boolean(), commit });
const sendBody = z.strictObject({ repo, isPrivate: z.boolean(), commit });
const getBody = z.strictObject({ repo, commit });
const PLAN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type GithubActions = Omit<Github, "stopRunning">;

export function registerGithubRoutes(
  app: FastifyInstance,
  github: GithubActions,
  fail: (reply: FastifyReply, status: number) => FastifyReply,
): void {
  const answer = (reply: FastifyReply, result: Result) =>
    result.ok ? reply.send({ url: result.url }) : reply.code(409).send({ error: result.reason });

  function action<T>(url: string, schema: z.ZodType<T>, act: (body: T) => Promise<Result>): void {
    app.post(url, { bodyLimit: 1024 }, async (request, reply) => {
      const body = schema.safeParse(request.body);
      return body.success ? answer(reply, await act(body.data)) : fail(reply, 400);
    });
  }

  app.get("/api/github", async () => github.account());
  // On its own: it asks GitHub, which can be slow.
  app.get("/api/github/project", async () => github.state());
  action("/api/github/publish", publishBody, (b) => github.publish(b.name, b.isPrivate, b.commit));
  action("/api/github/send", sendBody, (b) => github.send(b.repo, b.isPrivate, b.commit));
  action("/api/github/get", getBody, (b) => github.getNewer(b.repo, b.commit));

  app.get("/api/github/plans/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    if (!PLAN_ID.test(id)) return fail(reply, 404);
    const found = await github.preview(id);
    return found.ok ? found.preview : reply.code(409).send({ error: found.reason });
  });
  app.post("/api/github/plans/:id/pull-request", { bodyLimit: 1024 }, async (request, reply) => {
    const { id } = request.params as { id: string };
    if (!PLAN_ID.test(id)) return fail(reply, 404);
    const body = sendBody.safeParse(request.body);
    if (!body.success) return fail(reply, 400);
    const { repo: name, isPrivate, commit: at } = body.data;
    return answer(reply, await github.openPullRequest(id, name, isPrivate, at));
  });
}
