// The GitHub routes are behind the same checks as all others, and take nothing but what the page shows.
import { afterEach, expect, it } from "vitest";
import { readyRegistry } from "../../core/src/agents/test-helpers.ts";
import { openDatabase } from "../../core/src/storage/db.ts";
import type { GithubActions } from "./github-routes.ts";
import { buildServer } from "./server.ts";

const agents = await readyRegistry();
const calls: unknown[][] = [];
const note =
  (name: string) =>
  (...args: unknown[]) => {
    calls.push([name, ...args]);
    return Promise.resolve({ ok: false as const, reason: "no" });
  };
const github = {
  send: note("send"),
  publish: note("publish"),
  getNewer: note("getNewer"),
  openPullRequest: note("openPullRequest"),
  preview: note("preview"),
} as unknown as GithubActions;
const db = openDatabase(":memory:");
const planning = { projectDir: import.meta.dirname, model: "opus" as const, agents };
const runner = { reviewState: () => null, final: {} } as never;
const app = buildServer({
  db,
  token: "secret",
  port: 4317,
  webDir: import.meta.dirname,
  planning,
  runner,
  github,
});
afterEach(() => void (calls.length = 0));

const headers = { host: "127.0.0.1:4317", authorization: "Bearer secret" };
const commit = "a".repeat(40);
const post = (url: string, payload: object, with_: Record<string, string> = headers) =>
  app.inject({ method: "POST", url, payload, headers: with_ });

it("needs the token", async () => {
  const answer = await post(
    "/api/github/send",
    { repo: "me/x", isPrivate: true, commit },
    { host: headers.host },
  );
  expect(answer.statusCode).toBe(401);
  expect(calls).toEqual([]);
});

it("takes only a whole, exact request", async () => {
  expect((await post("/api/github/send", { repo: "me/x", commit })).statusCode).toBe(400);
  expect((await post("/api/github/send", { repo: "me/x", isPrivate: true, commit: "main" })).statusCode).toBe(
    400,
  );
  expect(
    (await post("/api/github/publish", { name: "x", isPrivate: true, commit, force: true })).statusCode,
  ).toBe(400);
  expect(calls).toEqual([]);
  const answer = await post("/api/github/send", { repo: "me/x", isPrivate: true, commit });
  expect([answer.statusCode, answer.json()]).toEqual([409, { error: "no" }]);
  expect(calls).toEqual([["send", "me/x", true, commit]]);
});
