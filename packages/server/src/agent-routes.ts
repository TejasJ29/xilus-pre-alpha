// The agents and tools: whether each can be used, looking again, and switching agents on or off.
// Registered on the same app, so the host, origin and token checks in server.ts already apply.
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import type { Connections, SwitchResult } from "../../core/src/agents/connections.ts";
import type { AgentRegistry } from "../../core/src/agents/registry.ts";

export type ConnectionActions = Connections;

const MAX_BODY_BYTES = 1024;
const AGENT_ID = /^[a-z][a-z0-9-]{0,39}$/;
const emptyBody = z.strictObject({});
const switchBody = z.strictObject({ on: z.boolean() });
// Whether the model is one the tool offers, and whether the user has to agree, is decided in the core.
const toolBody = z.union([
  z.strictObject({ on: z.literal(false) }),
  z.strictObject({
    on: z.literal(true),
    model: z.string().min(1).max(200).optional(),
    hasAgreed: z.boolean().optional(),
  }),
]);

export function registerAgentRoutes(
  app: FastifyInstance,
  agents: Pick<AgentRegistry, "list">,
  connections: ConnectionActions | undefined,
  fail: (reply: FastifyReply, status: number) => FastifyReply,
): void {
  // `reason` is one of our own short texts (or null), never a path or program output.
  app.get("/api/agents", async () => agents.list());
  if (!connections) return;

  const answer = (reply: FastifyReply, result: SwitchResult) =>
    result.ok
      ? connections.view()
      : reply.code(result.kind === "not_found" ? 404 : 409).send({ error: result.reason });

  app.get("/api/connections", async () => connections.view());

  app.post("/api/connections/check", { bodyLimit: MAX_BODY_BYTES }, async (request, reply) => {
    if (!emptyBody.safeParse(request.body).success) return fail(reply, 400);
    return connections.check();
  });

  app.put("/api/connections/agents/:id", { bodyLimit: MAX_BODY_BYTES }, async (request, reply) => {
    const { id } = request.params as { id: string };
    if (!AGENT_ID.test(id)) return fail(reply, 404);
    const body = switchBody.safeParse(request.body);
    if (!body.success) return fail(reply, 400);
    return answer(reply, connections.setAgent(id, body.data.on));
  });

  // A whole tool. Switching one on can take a while: it may have to prove its limits first.
  app.put("/api/connections/tools/:id", { bodyLimit: MAX_BODY_BYTES }, async (request, reply) => {
    const { id } = request.params as { id: string };
    if (!AGENT_ID.test(id)) return fail(reply, 404);
    const body = toolBody.safeParse(request.body);
    if (!body.success) return fail(reply, 400);
    return answer(reply, await connections.setTool(id, body.data));
  });
}
