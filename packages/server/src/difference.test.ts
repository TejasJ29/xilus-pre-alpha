// The change of a step stays readable after it was accepted: the user looks at it before the final OK.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { readyRegistry } from "../../core/src/agents/test-helpers.ts";
import { World } from "../../core/src/run/plan-test-helpers.ts";
import type { TaskRunner } from "../../core/src/run/task-runner.ts";
import { latestSubmission } from "../../core/src/storage/tasks.ts";
import { buildServer } from "./server.ts";

const agents = await readyRegistry();
const token = "test-token-abcdefghijklmnopqrstuvwxyz";
const headers = { host: "127.0.0.1:4317", authorization: `Bearer ${token}` };

let world: World;
beforeEach(() => {
  world = new World();
});
afterEach(() => world.close());

async function ask(runner: TaskRunner, taskId: string) {
  const { db, repo } = world;
  const planning = { projectDir: repo, model: "opus" as const, agents };
  const app = buildServer({ db, token, port: 4317, webDir: "/unused", planning, runner });
  const reply = await app.inject({ url: `/api/tasks/${taskId}/difference`, headers });
  await app.close();
  return { status: reply.statusCode, body: reply.json() as Record<string, unknown> };
}

it("shows what a collected step changed: after a restart, without its folder, and once it is in main", async () => {
  const planId = world.plan();
  const alpha = world.collect(planId, "alpha");
  const beta = world.collect(planId, "beta");
  expect(world.status(alpha)).toBe("done");
  expect(existsSync(join(world.root, alpha))).toBe(false); // removed when it was collected

  const runner = world.runner(); // a new one knows nothing of what ran before
  const shown = await ask(runner, alpha);
  expect(shown).toMatchObject({ status: 200, body: { cutFiles: 0, files: ["src/alpha.txt"], moreFiles: 0 } });
  expect(shown.body.commit).toBe(latestSubmission(world.db, alpha)!.commit);
  expect(shown.body.text).toContain("+alpha");
  expect(shown.body.text).not.toContain("beta"); // only its own work
  expect((await ask(runner, beta)).body.text).toContain("+beta");

  const candidate = await world.passed(runner, planId);
  expect(runner.final.merge(planId, candidate)).toMatchObject({ ok: true });
  expect((await ask(world.runner(), alpha)).body).toEqual(shown.body);
}, 60_000);
