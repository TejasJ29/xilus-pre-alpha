// Routes for the list of projects the user can choose from, and for the names of the files in one. Registered
// on the same app, so the host, origin and token checks in server.ts already apply.
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import type { LeadChatRunner } from "../../core/src/chat/lead-chat.ts";
import { createFileLists, type FilesResult } from "../../core/src/run/project-files.ts";
import type { ChooseResult, Projects } from "../../core/src/run/projects.ts";
import { PLAN_ID as UUID } from "./plan-routes.ts";

const chooseBody = z.strictObject({ id: z.string().regex(/^[0-9a-f]{16}$/) });
const downloadBody = z.strictObject({ name: z.string().max(150) });
const filesQuery = z.strictObject({ chat: z.string().regex(UUID).optional() });

export type ProjectActions = Pick<Projects, "current" | "view" | "choose" | "github" | "download"> & {
  // Of the project this chat is about, or without a chat of the chosen one. Null: no such chat.
  files: (chatId: string | null) => Promise<FilesResult | null>;
};

// The page can only name a chat. Which folder that means is known here, so no request can point to another.
export function createProjectFiles(
  projects: Pick<Projects, "current">,
  leadChat: Pick<LeadChatRunner, "folder">,
): ProjectActions["files"] {
  const listFiles = createFileLists();
  return async (chatId) => {
    if (chatId === null) return listFiles(projects.current().dir);
    const found = leadChat.folder(chatId);
    if (found.ok) return listFiles(found.dir);
    return found.kind === "not_found" ? null : { ok: false, reason: found.reason };
  };
}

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

  app.get("/api/projects/files", async (request, reply) => {
    const query = filesQuery.safeParse(request.query);
    if (!query.success) return fail(reply, 400);
    const found = await projects.files(query.data.chat ?? null);
    if (found === null) return fail(reply, 404);
    if (!found.ok) return reply.code(409).send({ error: found.reason });
    const { files, newFiles, isCut } = found;
    return { files, newFiles, isCut };
  });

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
