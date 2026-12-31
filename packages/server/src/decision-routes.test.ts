// The decision log is behind the same checks as every other route, and only takes exact questions.
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { readyRegistry } from "../../core/src/agents/test-helpers.ts";
import { openDatabase, type Database } from "../../core/src/storage/db.ts";
import { saveEvent } from "../../core/src/storage/events.ts";
import { createPlan } from "../../core/src/storage/plans.ts";
import { insertTask, listPlanTasks } from "../../core/src/storage/tasks.ts";
import { buildServer } from "./server.ts";

const agents = await readyRegistry();
const headers = { host: "127.0.0.1:4317", authorization: "Bearer secret" };
let db: Database;
let app: FastifyInstance;

beforeEach(async () => {
  await app?.close();
  db = openDatabase(":memory:");
  const planning = { projectDir: import.meta.dirname, model: "opus" as const, agents };
  const runner = { reviewState: () => null, final: {} } as never;
  app = buildServer({ db, token: "secret", port: 4317, webDir: import.meta.dirname, planning, runner });
});
afterAll(() => app.close());

const ask = (query = "", with_: Record<string, string> = headers) =>
  app.inject({ method: "GET", url: `/api/decisions${query}`, headers: with_ });
const accept = (taskId: string) =>
  saveEvent(db, { type: "lead_decision", taskId, payload: { decision: "approve", text: "Fine." } }).id;

function planWith(goal: string, step: string): { planId: string; taskId: string } {
  const { id: planId } = createPlan(db, { goal, projectDir: "/p", model: "opus" });
  insertTask(db, { goal: step, allowedFiles: ["a.ts"], acceptanceTest: "it works" }, null, { planId });
  return { planId, taskId: listPlanTasks(db, planId)[0]!.id };
}

describe("GET /api/decisions", () => {
  it("says who decided what, when and why", async () => {
    const { planId, taskId } = planWith("A shop", "The menu page");
    const id = accept(taskId);
    const answer = await ask();
    expect(answer.statusCode).toBe(200);
    expect(answer.headers["cache-control"]).toBe("no-store");
    expect(answer.json()).toEqual({
      decisions: [
        {
          ...{ id, at: expect.stringMatching(/^\d{4}-.*Z$/), who: "lead", about: "step" },
          ...{ what: "The Lead accepted “The menu page”", why: "Fine." },
          ...{ step: "The menu page", plan: "A shop", taskId, planId, chatId: null, steps: [] },
        },
      ],
      next: null,
      newest: id,
    });
  });

  it("gives only what came later", async () => {
    const { taskId } = planWith("A shop", "The menu page");
    const [old, news] = [accept(taskId), accept(taskId)];
    expect((await ask(`?after=${old}`)).json()).toMatchObject({ decisions: [{ id: news }], newest: news });
    expect((await ask(`?after=${news}`)).json()).toEqual({ decisions: [], next: null, newest: null });
  });

  it("goes on where the last page ended", async () => {
    const { taskId } = planWith("A shop", "The menu page");
    const ids = [1, 2, 3].map(() => accept(taskId));
    const first = (await ask("?limit=2")).json();
    expect(first.decisions.map(({ id }: { id: number }) => id)).toEqual([ids[2], ids[1]]);
    const second = (await ask(`?limit=2&before=${first.next}`)).json();
    expect(second).toMatchObject({ decisions: [{ id: ids[0] }], next: null });
  });

  it("gives 50 at a time when nothing else is asked for", async () => {
    const { taskId } = planWith("A shop", "The menu page");
    for (let i = 0; i < 60; i++) accept(taskId);
    expect((await ask()).json().decisions).toHaveLength(50);
    expect((await ask("?limit=100")).json().decisions).toHaveLength(60);
  });

  it("shows only one plan, one step, or one of those who decide", async () => {
    const [shop, blog] = [planWith("A shop", "The menu page"), planWith("A blog", "The first post")];
    accept(shop.taskId);
    accept(blog.taskId);
    saveEvent(db, { type: "plan_approved", payload: { planId: shop.planId } });
    const said = async (query: string) =>
      (await ask(query)).json().decisions.map(({ what }: { what: string }) => what);
    const lead = "The Lead accepted “The menu page”";
    expect(await said(`?plan=${shop.planId}`)).toEqual(["You approved the plan “A shop”", lead]);
    expect(await said(`?plan=${shop.planId}&who=lead`)).toEqual([lead]);
    expect(await said(`?task=${shop.taskId}`)).toEqual([lead]);
    expect(await said("?who=you")).toEqual(["You approved the plan “A shop”"]);
    expect(await said("?who=app")).toEqual([]);
    expect(await said(`?plan=${randomUUID()}`)).toEqual([]);
  });

  it.each([
    ...["?limit=0", "?limit=101", "?limit=-1", "?limit=1.5", "?limit=", "?limit=abc", "?limit=1&limit=2"],
    ...["?before=0", "?before=-3", "?before=x", "?before=9999999999999999", "?before="],
    ...["?after=0", "?after=x", "?after=", "?after=1&after=2"],
    ...["?plan=1", "?plan=", "?plan=' OR 1=1 --", "?task=plan:1", "?task="],
    ...["?who=reviewer", "?who=", "?who=lead&who=you", "?type=tool_called", "?limit=5&x=1"],
  ])("refuses %s", async (query) => {
    expect((await ask(encodeURI(query))).statusCode).toBe(400);
  });

  it("needs the token and our own address", async () => {
    expect((await ask("", { host: headers.host })).statusCode).toBe(401);
    expect((await ask("", { ...headers, authorization: "Bearer other" })).statusCode).toBe(401);
    expect((await ask("", { ...headers, host: "evil.example" })).statusCode).toBe(403);
    expect((await ask("", { ...headers, origin: "https://evil.example" })).statusCode).toBe(403);
  });

  it("cannot be written to", async () => {
    for (const method of ["POST", "PUT", "DELETE"] as const) {
      expect((await app.inject({ method, url: "/api/decisions", headers })).statusCode).toBe(404);
    }
  });
});
