/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by this test */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import Fastify from "fastify";
import { expect, test, vi } from "vitest";
import type { ChatFolder } from "../../core/src/chat/lead-chat.ts";
import { git, makeTempDir } from "../../core/src/gate/test-helpers.ts";
import { removeFolder } from "../../core/src/remove-folder.ts";
import { createProjectFiles, registerProjectRoutes, type ProjectActions } from "./project-routes.ts";

const VIEW = { current: "a".repeat(16), problem: null, repos: [], downloading: null, downloadProblem: null };

function makeApp(change: Partial<ProjectActions>) {
  const no = () => ({ ok: false as const, reason: "not in this test" });
  const projects: ProjectActions = {
    current: () => ({ id: "a", name: "a", dir: "/a" }),
    view: () => VIEW,
    ...{ choose: no, download: no, files: async () => null },
    github: async () => ({ state: "ready", repos: [] }),
    ...change,
  };
  const app = Fastify();
  registerProjectRoutes(app, projects, (reply, status) => reply.code(status).send({ error: "no" }));
  return app;
}

test("passes on only well-formed choices, and says why one was refused", async () => {
  const asked: string[] = [];
  const answer = (name: string) => {
    asked.push(name);
    return name.startsWith("b") ? { ok: false as const, reason: "not here" } : { ok: true as const };
  };
  const app = makeApp({ choose: answer, download: answer });
  const send = (method: "PUT" | "POST", url: string, payload: object) => app.inject({ method, url, payload });
  const choose = (id: unknown) => send("PUT", "/api/projects/current", { id });

  expect((await app.inject("/api/projects")).json()).toEqual(VIEW);
  expect((await app.inject("/api/projects/github")).json()).toEqual({ state: "ready", repos: [] });
  expect((await choose("a".repeat(16))).json()).toEqual(VIEW);
  const refused = await choose("b".repeat(16));
  expect([refused.statusCode, refused.json()]).toEqual([409, { error: "not here" }]);
  for (const id of ["/etc", "../x", 5, null]) expect((await choose(id)).statusCode).toBe(400);
  expect((await send("POST", "/api/projects/downloads", { name: "me/shop" })).statusCode).toBe(200);
  expect(asked).toEqual(["a".repeat(16), "b".repeat(16), "me/shop"]);
  await app.close();
});

test("the names of files come from the chosen project or that of a chat, and nobody can name a folder", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const dir = makeTempDir("project-routes-");
  const makeProject = (name: string, file: string) => {
    const folder = join(dir, name);
    mkdirSync(folder);
    git(folder, "init", "-q", "-b", "main");
    writeFileSync(join(folder, file), "x\n");
    git(folder, "add", "--all");
    git(folder, "commit", "-q", "-m", "x");
    return folder;
  };
  const [chosen, ofChat] = [makeProject("chosen", "now.txt"), makeProject("chat", "chat.txt")];
  writeFileSync(join(ofChat, "new.txt"), "x\n");
  const [CHAT, LOST, UNKNOWN] = ["1", "2", "3"].map((n) => `0000000${n}-0000-4000-8000-000000000000`);
  const folders = new Map<string | undefined, ChatFolder>([
    [CHAT, { ok: true, dir: ofChat }],
    [LOST, { ok: false, kind: "busy", reason: "its project is gone" }],
  ]);
  const current = { id: "c", name: "chosen", dir: chosen };
  const folder = (id: string) => folders.get(id) ?? { ok: false as const, kind: "not_found" as const };
  const app = makeApp({ files: createProjectFiles({ current: () => current }, { folder }) });
  const ask = async (query = "") => {
    const reply = await app.inject(`/api/projects/files${query}`);
    return [reply.statusCode, reply.json()];
  };

  expect(await ask()).toEqual([200, { files: ["now.txt"], newFiles: [], isCut: false }]);
  const ofTheChat = { files: ["chat.txt"], newFiles: ["new.txt"], isCut: false };
  expect(await ask(`?chat=${CHAT}`)).toEqual([200, ofTheChat]);
  expect(await ask(`?chat=${LOST}`)).toEqual([409, { error: "its project is gone" }]);
  expect((await ask(`?chat=${UNKNOWN}`))[0]).toBe(404);
  const path = encodeURIComponent(ofChat);
  for (const query of [
    `?chat=${path}`,
    `?dir=${path}`,
    `?chat=${CHAT}&dir=..`,
    `?chat=${CHAT}&chat=${CHAT}`,
  ]) {
    expect((await ask(query))[0]).toBe(400);
  }
  // A folder that is no project any more. The reason names no path.
  current.dir = join(dir, "gone");
  expect(await ask()).toEqual([409, { error: "the files of this project could not be listed" }]);
  await app.close();
  vi.restoreAllMocks();
  removeFolder(dir);
});
