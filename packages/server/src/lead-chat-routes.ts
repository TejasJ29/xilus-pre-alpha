// Routes for the project chat with the Lead. Registered on the same app, so the host, origin and token
// checks in server.ts already apply.
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { MAX_TITLE_CHARS } from "../../core/src/chat/chat-marks.ts";
import { MAX_CHAT_TEXT, type ChatResult } from "../../core/src/chat/chat-runner.ts";
import { KEY_IN_TEXT, type LeadChatRunner } from "../../core/src/chat/lead-chat.ts";
import { holdsKey } from "../../core/src/runner/redact.ts";
import { checkTeam } from "../../core/src/templates/plan-team.ts";
import { buildRoleIds } from "../../core/src/templates/roles.ts";
import { findTemplate } from "../../core/src/templates/templates.ts";
import type { Attachments } from "../../core/src/storage/attachments.ts";
import { FILE_GONE, filesField, findFiles } from "./attachment-routes.ts";
import { PLAN_ID as UUID } from "./plan-routes.ts";

// The largest valid text is 48 KiB if the client writes every character as a \uXXXX escape.
const MAX_BODY_BYTES = 64 * 1024;

const text = z
  .string()
  .trim()
  .min(1)
  .max(MAX_CHAT_TEXT)
  .refine((value) => !value.includes("\0"));
// `team` is checked by checkTeam, which gives a readable reason. Without it: the template's own team.
const planMode = z.boolean().optional();
const startBody = z.strictObject({
  ...{ text, planMode, files: filesField },
  template: z.string().max(50),
  team: z.unknown().optional(),
});
const messageBody = z.strictObject({ text, planMode, files: filesField });
const emptyBody = z.strictObject({}).nullish(); // no body at all, or {}

// A chat's name, pinned, archived. Just chat takes the same (chat-routes.ts).
export const changeBody = z
  .strictObject({
    title: z
      .string()
      .trim()
      .min(1)
      .max(MAX_TITLE_CHARS)
      .refine((value) => !value.includes("\0"))
      .optional(),
    pinned: z.boolean().optional(),
    archived: z.boolean().optional(),
  })
  .refine((change) => Object.keys(change).length > 0);

export type LeadChatActions = Omit<LeadChatRunner, "running" | "stopRunning" | "folder">;

function isJson(contentType: string | undefined): boolean {
  return contentType?.split(";")[0]?.trim().toLowerCase() === "application/json";
}

export function registerLeadChatRoutes(
  app: FastifyInstance,
  chat: LeadChatActions,
  attachments: Attachments | undefined,
  fail: (reply: FastifyReply, status: number) => FastifyReply,
): void {
  function refuse(reply: FastifyReply, result: Exclude<ChatResult, { ok: true }>) {
    if (result.kind === "not_found") return fail(reply, 404);
    return reply.code(409).send({ error: result.reason, pausedUntil: result.pausedUntil });
  }
  // 202: the answer has been asked for, not finished. GET the chat to follow it.
  const answer = (reply: FastifyReply, result: ChatResult) =>
    result.ok ? reply.code(202).send({ chatId: result.chatId }) : refuse(reply, result);

  app.post("/api/lead-chats", { bodyLimit: MAX_BODY_BYTES }, async (request, reply) => {
    if (!isJson(request.headers["content-type"])) return fail(reply, 415);
    const body = startBody.safeParse(request.body);
    if (!body.success || findTemplate(body.data.template)?.kind !== "build") return fail(reply, 400);
    if (holdsKey(body.data.text)) return reply.code(400).send({ error: KEY_IN_TEXT });
    const { template, team, planMode } = body.data;
    const files = findFiles(attachments, body.data.files);
    if (files === null) return reply.code(400).send({ error: FILE_GONE });
    if (team === undefined)
      return answer(reply, chat.start(body.data.text, template, null, { planMode, files }));
    const checked = checkTeam(template, buildRoleIds(template), team);
    if (!checked.ok) return reply.code(400).send({ error: checked.reason });
    return answer(reply, chat.start(body.data.text, template, checked.team, { planMode, files }));
  });

  app.post("/api/lead-chats/:id/messages", { bodyLimit: MAX_BODY_BYTES }, async (request, reply) => {
    if (!isJson(request.headers["content-type"])) return fail(reply, 415);
    const { id } = request.params as { id: string };
    if (!UUID.test(id)) return fail(reply, 404);
    const body = messageBody.safeParse(request.body);
    if (!body.success) return fail(reply, 400);
    if (holdsKey(body.data.text)) return reply.code(400).send({ error: KEY_IN_TEXT });
    const { planMode } = body.data;
    const files = findFiles(attachments, body.data.files);
    if (files === null) return reply.code(400).send({ error: FILE_GONE });
    return answer(reply, chat.send(id, body.data.text, { planMode, files }));
  });

  app.post("/api/lead-chats/:id/stop", { bodyLimit: 1024 }, async (request, reply) => {
    const { id } = request.params as { id: string };
    if (!UUID.test(id)) return fail(reply, 404);
    if (!emptyBody.safeParse(request.body).success) return fail(reply, 400);
    return answer(reply, chat.stop(id));
  });

  app.post("/api/lead-chats/:id/plan", { bodyLimit: 1024 }, async (request, reply) => {
    const { id } = request.params as { id: string };
    if (!UUID.test(id)) return fail(reply, 404);
    if (!emptyBody.safeParse(request.body).success) return fail(reply, 400);
    const result = chat.requestPlan(id);
    return result.ok ? reply.code(202).send({ planId: result.planId }) : refuse(reply, result);
  });

  app.put("/api/lead-chats/:id", { bodyLimit: 2048 }, async (request, reply) => {
    if (!isJson(request.headers["content-type"])) return fail(reply, 415);
    const { id } = request.params as { id: string };
    if (!UUID.test(id)) return fail(reply, 404);
    const body = changeBody.safeParse(request.body);
    if (!body.success) return fail(reply, 400);
    if (holdsKey(body.data.title ?? "")) return reply.code(400).send({ error: KEY_IN_TEXT });
    const result = chat.change(id, body.data);
    return result.ok ? reply.send({ chatId: id }) : refuse(reply, result);
  });

  app.get("/api/lead-chats", async () => chat.list());

  app.get("/api/lead-chats/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    if (!UUID.test(id)) return fail(reply, 404);
    const found = chat.get(id);
    if (found === null) return fail(reply, 404);
    // Without the goal: it is written for the planner, and the plan shows it. In plan mode it is the plan.
    const turns = found.turns.map(({ answer, ...turn }) => {
      if (!answer?.proposal) return { ...turn, answer };
      const { summary, planId, planProblem, isDraft, goal } = answer.proposal;
      const proposal = { summary, planId, planProblem, draft: isDraft ? goal : null };
      return { ...turn, answer: { ...answer, proposal } };
    });
    return { ...found, turns };
  });
}
