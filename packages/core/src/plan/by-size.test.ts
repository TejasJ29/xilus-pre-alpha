/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by this test */
// The Lead judges how heavy each step is, and plain code checks who gets it.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { claudeAdapter } from "../agents/claude-adapter.ts";
import { createOpencodeAdapter } from "../agents/opencode-adapter.ts";
import { readyRegistry } from "../agents/test-helpers.ts";
import { CHOSEN_BY_USER } from "../storage/agent-change.ts";
import { saveAutoPick } from "../storage/auto-pick.ts";
import { openDatabase, type Database } from "../storage/db.ts";
import { getTask, taskSize } from "../storage/tasks.ts";
import { approvePlan, editPlan } from "./plan-decision.ts";
import { runPlanning } from "./run-planning.ts";
import type { PlanTask } from "./validate-plan.ts";

const fake = fileURLToPath(new URL("../runner/fixtures/fake-claude.mjs", import.meta.url));

let db: Database;
let dir: string;
beforeEach(() => {
  db = openDatabase(":memory:");
  dir = mkdtempSync(join(tmpdir(), "size-"));
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const task = (id: string, extra: object = {}) => ({
  id,
  goal: `Do ${id}`,
  allowed_files: [`${id}.ts`],
  acceptance_test: "npm test",
  dependencies: [],
  role: "backend",
  assigned_agent: "claude-sonnet",
  assignment_reason: "normal work",
  ...extra,
});
const sized = [
  task("t1", { size: "small", size_reason: "one word" }),
  task("t2", { size: "heavy", size_reason: "sign-in, others build on it" }),
];

async function plan(tasks: object[], agents = readyRegistry(), goal = "Add it") {
  const lines = [
    { type: "system", subtype: "init", tools: ["Read", "Grep", "Glob"], mcp_servers: [] },
    { type: "result", subtype: "success", is_error: false, result: JSON.stringify({ tasks }) },
  ];
  writeFileSync(join(dir, "lead.jsonl"), lines.map((line) => JSON.stringify(line)).join("\n") + "\n");
  const offer = (await agents).offer();
  const input = { goal, projectDir: dir, model: "opus", template: "web-dev" };
  return runPlanning(db, input, offer, process.execPath, {
    prefixArgs: [
      fake,
      "--fixture",
      join(dir, "lead.jsonl"),
      "--record-stdin",
      join(dir, "stdin"),
      "--record-args",
      join(dir, "args"),
    ],
  });
}
const agentsOf = (tasks: unknown[] | null) => (tasks as PlanTask[]).map((t) => t.assigned_agent);
const asked = () => readFileSync(join(dir, "stdin"), "utf8") + readFileSync(join(dir, "args"), "utf8");

describe("a new plan", () => {
  it("gives the small step to a small agent and the heavy one to a strong one", async () => {
    const made = await plan(sized);
    expect(agentsOf(made.tasks)).toEqual(["claude-haiku", "claude-opus"]);
    expect(asked()).toContain("size: how heavy the task is");
    const approved = approvePlan(db, made.id, made.revision, ["claude-haiku", "claude-opus"]);
    const [first] = approved.ok ? approved.taskIds : [];
    expect(taskSize(db, first!)).toEqual({ size: "small", reason: "one word" });
  });

  it("still works for a plan without sizes, and leaves its agents", async () => {
    const made = await plan([task("t1")]);
    expect([made.status, agentsOf(made.tasks)]).toEqual(["proposed", ["claude-sonnet"]]);
  });

  it("asks for no size and changes nothing when picking by itself is off", async () => {
    saveAutoPick(db, false);
    const made = await plan(sized);
    expect(asked()).not.toContain("how heavy");
    expect(agentsOf(made.tasks)).toEqual(["claude-sonnet", "claude-sonnet"]);
  });

  it("chooses among the models of the one AI there is, and never one that is off", async () => {
    const agents = await readyRegistry([claudeAdapter, createOpencodeAdapter({ model: "a/b" })]);
    agents.setSwitch("opencode", false);
    const made = await plan(sized, Promise.resolve(agents));
    expect(agentsOf(made.tasks)).toEqual(["claude-haiku", "claude-opus"]);
    expect(asked()).not.toContain("opencode");
  });

  it("gives everything to the only agent there is", async () => {
    const one = await readyRegistry([claudeAdapter], { off: ["claude-haiku", "claude-opus"] });
    const made = await plan(sized, Promise.resolve(one));
    expect(agentsOf(made.tasks)).toEqual(["claude-sonnet", "claude-sonnet"]);
  });
});

describe("with agents of two companies", () => {
  const both = async () => {
    const codex = { ...claudeAdapter, id: "codex", name: "Codex" };
    const agent = { id: "codex", name: "Codex", bestFor: "coding", model: "x" };
    return readyRegistry([claudeAdapter, { ...codex, agents: [agent] }]);
  };
  const three = ["t1", "t2", "t3"].map((id) => task(id, { size: "normal", size_reason: "usual" }));

  it("tells the Lead, and gives the one that would stand idle a step", async () => {
    const made = await plan(three, both());
    expect(asked()).toContain("These agents come from different companies");
    expect(made.tasks).toMatchObject([
      { assigned_agent: "claude-sonnet" },
      { assigned_agent: "claude-sonnet" },
      { assigned_agent: "codex", assignment_reason: expect.stringMatching(/different companies/) },
    ]);
  });

  it("leaves it to the Lead when the user names an AI, or picking by itself is off", async () => {
    const all = ["claude-sonnet", "claude-sonnet", "claude-sonnet"];
    expect(agentsOf((await plan(three, both(), "Add it, only with Claude")).tasks)).toEqual(all);
    saveAutoPick(db, false);
    expect(agentsOf((await plan(three, both())).tasks)).toEqual(all);
  });
});

it("an agent the user changes in the plan is marked as theirs, and the size stays", async () => {
  const made = await plan(sized);
  const ids = ["claude-haiku", "claude-opus", "claude-sonnet"];
  // As a page sends it, also one that knows nothing of sizes.
  const edited = (made.tasks as PlanTask[]).map(({ size, size_reason, ...rest }, i) => {
    void size;
    void size_reason;
    return i === 0 ? { ...rest, assigned_agent: "claude-opus" } : rest;
  });
  const result = editPlan(db, made.id, made.revision, edited, ids);
  expect(result.ok && result.plan.tasks).toMatchObject([
    { assigned_agent: "claude-opus", assignment_reason: CHOSEN_BY_USER, size: "small" },
    { assigned_agent: "claude-opus", size: "heavy" },
  ]);
  const approved = approvePlan(db, made.id, made.revision + 1, ids);
  const [first] = approved.ok ? approved.taskIds : [];
  expect(getTask(db, first!)!.assignmentReason).toBe(CHOSEN_BY_USER);
});
