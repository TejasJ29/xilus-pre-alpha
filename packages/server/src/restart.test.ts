/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by this test */
// A plan that was being made when the app closed is made at the next start.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import { readyRegistry } from "../../core/src/agents/test-helpers.ts";
import { openDatabase, type Database } from "../../core/src/storage/db.ts";
import { getPlan, listPlans } from "../../core/src/storage/plans.ts";
import { HELD_PLAN } from "../../core/src/storage/resume.ts";
import { createLeadRunner, createPlanStarter, resumePlans } from "./plan-routes.ts";

const fake = fileURLToPath(new URL("../../core/src/runner/fixtures/fake-claude.mjs", import.meta.url));
const agents = await readyRegistry();
let dir: string;
let db: Database;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "restart-"));
  db = openDatabase(":memory:");
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const task = { id: "t1", goal: "Do it", allowed_files: ["a.ts"], acceptance_test: "npm test" };
const answer = JSON.stringify({
  tasks: [
    { ...task, dependencies: [], role: "backend", assigned_agent: "claude-sonnet", assignment_reason: "x" },
  ],
});

// The app as it starts, with a lead that answers, or one that is still busy.
function app(isBusy: boolean) {
  const init = { type: "system", subtype: "init", tools: ["Read", "Grep", "Glob"], mcp_servers: [] };
  const result = { type: "result", subtype: "success", is_error: false, result: answer };
  const fixture = join(dir, "lead.jsonl");
  writeFileSync(fixture, [init, result].map((line) => JSON.stringify(line)).join("\n") + "\n");
  const planning = { projectDir: dir, model: "opus" as const, agents };
  const lead = createLeadRunner(db, planning, process.execPath, {
    prefixArgs: [fake, "--fixture", fixture, ...(isBusy ? ["--hang"] : [])],
  });
  const starter = createPlanStarter(db, { ...planning, start: lead.start, resume: lead.resume });
  return { lead, starter, carryOn: () => resumePlans(db, starter.resume) };
}

it("makes the plan after a restart, and only one of them", async () => {
  const first = app(true);
  const started = first.starter("Add a page", "web-dev");
  const id = started.ok ? started.planId : "";
  await new Promise((r) => setTimeout(r, 200));
  await first.lead.stopRunning();
  expect(getPlan(db, id)).toMatchObject({ status: "planning" });

  expect(app(false).carryOn()).toEqual({ started: 1, isDone: true });
  await expect.poll(() => getPlan(db, id)!.status, { timeout: 15_000 }).not.toBe("planning");
  expect(getPlan(db, id)).toMatchObject({ error: null, status: "proposed" });
  expect(listPlans(db)).toHaveLength(1);
}, 40_000);

it("gives up after the app was closed on it several times, and keeps the goal", async () => {
  let running = app(true);
  const started = running.starter("Add a page", "web-dev");
  const id = started.ok ? started.planId : "";
  for (let i = 0; i < 3; i++) {
    await new Promise((r) => setTimeout(r, 200));
    await running.lead.stopRunning();
    running = app(true);
    expect(running.carryOn()).toMatchObject({ started: 1 });
  }
  await running.lead.stopRunning();
  expect(app(false).carryOn()).toEqual({ started: 0, isDone: true });
  expect(getPlan(db, id)).toMatchObject({ status: "failed", error: HELD_PLAN, goal: "Add a page" });
}, 40_000);
