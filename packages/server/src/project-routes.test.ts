import Fastify from "fastify";
import { expect, test } from "vitest";
import { registerProjectRoutes, type ProjectActions } from "./project-routes.ts";

const VIEW = { current: "a".repeat(16), problem: null, repos: [], downloading: null, downloadProblem: null };

test("passes on only well-formed choices, and says why one was refused", async () => {
  const asked: string[] = [];
  const answer = (name: string) => {
    asked.push(name);
    return name.startsWith("b") ? { ok: false as const, reason: "not here" } : { ok: true as const };
  };
  const projects: ProjectActions = {
    current: () => ({ id: "a", name: "a", dir: "/a" }),
    view: () => VIEW,
    choose: answer,
    download: answer,
    github: async () => ({ state: "ready", repos: [] }),
  };
  const app = Fastify();
  registerProjectRoutes(app, projects, (reply, status) => reply.code(status).send({ error: "no" }));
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
