// Routes for "Just chat": start a chat, send another text, stop the answer, read one, list them.
// Registered on the same app, so the host, origin and token checks in server.ts already apply.
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { MAX_CHAT_TEXT, type ChatResult, type ChatRunner } from "../../core/src/chat/chat-runner.ts";
import type { Attachments } from "../../core/src/storage/attachments.ts";
import { FILE_GONE, filesField, findFiles } from "./attachment-routes.ts";
import { PLAN_ID as UUID } from "./plan-routes.ts";

// The largest valid text is 48 KiB if the client writes every character as a \uXXXX escape.
const MAX_BODY_BYTES = 64 * 1024;

const textBody = z.strictObject({
  files: filesField,
  text: z
    .string()
    .trim()
    .min(1)
    .max(MAX_CHAT_TEXT)
    .refine((text) => !text.includes("\0")),
});
// There is nothing to choose when stopping: no body at all, or {}.
const emptyBody = z.strictObject({}).nullish();

export type ChatActions = Pick<ChatRunner, "start" | "send" | "stop" | "get" | "list">;

function isJson(contentType: string | undefined): boolean {
  return contentType?.split(";")[0]?.trim().toLowerCase() === "application/json";
}

export function registerChatRoutes(
  app: FastifyInstance,
  chat: ChatActions,
  attachments: Attachments | undefined,
  fail: (reply: FastifyReply, status: number) => FastifyReply,
): void {
  // 202: the answer has been asked for, not finished. GET the chat to follow it.
  function answer(reply: FastifyReply, result: ChatResult) {
    if (result.ok) return reply.code(202).send({ chatId: result.chatId });
    if (result.kind === "not_found") return fail(reply, 404);
    return reply.code(409).send({ error: result.reason, pausedUntil: result.pausedUntil });
  }

  app.post("/api/chats", { bodyLimit: MAX_BODY_BYTES }, async (request, reply) => {
    if (!isJson(request.headers["content-type"])) return fail(reply, 415);
    const body = textBody.safeParse(request.body);
    if (!body.success) return fail(reply, 400);
    const files = findFiles(attachments, body.data.files);
    if (files === null) return reply.code(400).send({ error: FILE_GONE });
    return answer(reply, chat.start(body.data.text, files));
  });

  app.post("/api/chats/:id/messages", { bodyLimit: MAX_BODY_BYTES }, async (request, reply) => {
    if (!isJson(request.headers["content-type"])) return fail(reply, 415);
    const { id } = request.params as { id: string };
    if (!UUID.test(id)) return fail(reply, 404);
    const body = textBody.safeParse(request.body);
    if (!body.success) return fail(reply, 400);
    const files = findFiles(attachments, body.data.files);
    if (files === null) return reply.code(400).send({ error: FILE_GONE });
    return answer(reply, chat.send(id, body.data.text, files));
  });

  app.post("/api/chats/:id/stop", { bodyLimit: 1024 }, async (request, reply) => {
    const { id } = request.params as { id: string };
    if (!UUID.test(id)) return fail(reply, 404);
    if (!emptyBody.safeParse(request.body).success) return fail(reply, 400);
    return answer(reply, chat.stop(id));
  });

  app.get("/api/chats", async () => chat.list());

  app.get("/api/chats/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    if (!UUID.test(id)) return fail(reply, 404);
    return chat.get(id) ?? fail(reply, 404);
  });
}
