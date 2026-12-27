// Files for the chats: the page sends one, and names it by its id when it sends the message. Registered on the
// same app, so the host, origin and token checks in server.ts already apply.
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import {
  MAX_FILES,
  MAX_IMAGE_BYTES,
  type AttachedFile,
  type Attachments,
} from "../../core/src/storage/attachments.ts";

// Base64 makes it a third longer.
const MAX_BODY_BYTES = Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 4096;
const uploadBody = z.strictObject({ name: z.string().min(1).max(300), data: z.base64() });

export const filesField = z.array(z.uuid()).max(MAX_FILES).optional();

// What a message names. Null: one of them is not there.
export const findFiles = (attachments: Attachments | undefined, ids: string[] = []): AttachedFile[] | null =>
  ids.length === 0 ? [] : (attachments?.find([...new Set(ids)]) ?? null);
export const FILE_GONE = "one of the attached files is not there any more; attach it again";

export function registerAttachmentRoutes(
  app: FastifyInstance,
  attachments: Attachments,
  fail: (reply: FastifyReply, status: number) => FastifyReply,
): void {
  app.post("/api/attachments", { bodyLimit: MAX_BODY_BYTES }, async (request, reply) => {
    const type = request.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
    if (type !== "application/json") return fail(reply, 415);
    const body = uploadBody.safeParse(request.body);
    if (!body.success) return fail(reply, 400);
    const saved = attachments.save(body.data.name, Buffer.from(body.data.data, "base64"));
    return saved.ok ? reply.code(201).send(saved.file) : reply.code(400).send({ error: saved.reason });
  });

  // Only bytes: a browser never shows or runs them by itself. The page draws a small picture from them.
  app.get("/api/attachments/:id", async (request, reply) => {
    const content = attachments.read((request.params as { id: string }).id);
    return content === null ? fail(reply, 404) : reply.type("application/octet-stream").send(content);
  });
}
