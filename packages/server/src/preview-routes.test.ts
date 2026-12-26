import { afterEach, beforeEach, expect, test } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import type { PreviewResult } from "../../core/src/preview/previews.ts";
import { openDatabase, type Database } from "../../core/src/storage/db.ts";
import { createPlan, markPlanProposed } from "../../core/src/storage/plans.ts";
import type { PlanningConfig } from "./plan-routes.ts";
import { registerPreviewRoutes } from "./preview-routes.ts";

type View = ReturnType<NonNullable<PlanningConfig["finalView"]>>;
const candidate = "a".repeat(40);
const planTip = "b".repeat(40);

let app: FastifyInstance;
let db: Database;
let planId: string;
let asked: unknown[][];
let final: { candidate: string | null; planTip: string | null; contents: object | null };
let result: PreviewResult;

beforeEach(() => {
  db = openDatabase(":memory:");
  planId = createPlan(db, { goal: "a page", projectDir: "D:/shop", model: "opus" }).id;
  asked = [];
  const files = [
    { path: "public/quiz.html", notFromPlan: false },
    { path: "other.html", notFromPlan: true },
  ];
  final = { candidate, planTip, contents: { files } };
  result = { ok: true, url: "http://x.localhost:1/", note: "a note" };
  app = Fastify();
  const start = async (...args: unknown[]) => (asked.push(args), result);
  registerPreviewRoutes(
    app,
    db,
    () => final as View,
    { start },
    (reply, status) => reply.code(status).send({ error: "error" }),
  );
});

afterEach(async () => {
  await app.close();
  db.close();
});

const open = (id = planId, payload: object = {}) =>
  app.inject({ method: "POST", url: `/api/plans/${id}/preview`, payload });

test("shows what was checked, or else what is collected so far", async () => {
  expect((await open()).json()).toEqual({ url: "http://x.localhost:1/", note: "a note" });
  markPlanProposed(db, planId, [{ allowed_files: ["a.html"] }, { allowed_files: ["b.js"] }]);
  final = { candidate: null, planTip, contents: null };
  await open();
  expect(asked).toEqual([
    ["D:/shop", candidate, ["public/quiz.html"]],
    ["D:/shop", planTip, ["a.html", "b.js"]],
  ]);
});

test("says why when there is nothing to show", async () => {
  result = { ok: false, reason: "This project has no web page to show." };
  const refused = await open();
  expect([refused.statusCode, refused.json()]).toEqual([409, { error: result.reason }]);
  final = { candidate: null, planTip: null, contents: null };
  asked = [];
  expect((await open()).statusCode).toBe(409);
  expect(asked).toEqual([]);
});

test("the request cannot choose what is shown", async () => {
  expect((await open(planId, { commit: planTip })).statusCode).toBe(400);
  expect((await open("00000000-0000-4000-8000-000000000000")).statusCode).toBe(404);
  expect((await open("nope")).statusCode).toBe(404);
  expect(asked).toEqual([]);
});
