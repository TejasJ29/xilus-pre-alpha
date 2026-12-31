// Plans made by the lead agent. A plan starts as 'planning' and ends as
// 'proposed' (with tasks) or 'failed' (with a short reason). The user then edits, approves or
// rejects a proposed plan (rules in plan/plan-decision.ts).
import { randomUUID } from "node:crypto";
import type { PlanTeam } from "../templates/plan-team.ts";
import type { Database } from "./db.ts";

export type PlanStatus = "planning" | "proposed" | "failed" | "approved" | "rejected";

export type Plan = {
  id: string;
  goal: string;
  projectDir: string;
  model: string;
  template: string | null; // null for plans made before templates existed
  team: PlanTeam | null; // null: the template's own team
  status: PlanStatus;
  tasks: unknown[] | null;
  error: string | null;
  // 0 while planning, 1 once the tasks are there, +1 on every edit. So a screen loaded before the
  // tasks arrived can never approve them.
  revision: number;
  createdAt: string;
  updatedAt: string;
};

export type NewPlan = {
  goal: string;
  projectDir: string;
  model: string;
  template?: string;
  team?: PlanTeam | null; // checked already
};

export function createPlan(db: Database, input: NewPlan): Plan {
  const id = randomUUID();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO plans (id, goal, project_dir, model, template, team, status, revision, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'planning', 0, ?, ?)`,
  ).run(
    ...[id, input.goal.trim(), input.projectDir, input.model, input.template ?? null],
    ...[input.team ? JSON.stringify(input.team) : null, now, now],
  );
  return getPlanOrThrow(db, id);
}

export function getPlan(db: Database, id: string): Plan | null {
  const row = db.prepare("SELECT * FROM plans WHERE id = ?").get(id);
  return row ? rowToPlan(row) : null;
}

function getPlanOrThrow(db: Database, id: string): Plan {
  const plan = getPlan(db, id);
  if (!plan) throw new Error(`no plan with id ${id}`);
  return plan;
}

// Newest first.
export function listPlans(db: Database, limit = 20): Plan[] {
  const capped = Math.min(Math.max(Math.trunc(limit), 1), 100);
  return db
    .prepare("SELECT * FROM plans ORDER BY created_at DESC, rowid DESC LIMIT ?")
    .all(capped)
    .map(rowToPlan);
}

// Every project that ever had a plan.
export function listProjectDirs(db: Database): string[] {
  const rows = db.prepare("SELECT DISTINCT project_dir FROM plans").all();
  return rows.map((row) => String(row.project_dir));
}

// The WHERE status = 'planning' makes the change happen only once: a second call changes nothing.
function finishPlan(
  db: Database,
  id: string,
  status: PlanStatus,
  tasks: string | null,
  error: string | null,
  team: PlanTeam | null = null, // null: stays as it is
) {
  const result = db
    .prepare(
      `UPDATE plans SET status = ?, tasks = ?, error = ?, team = COALESCE(?, team), revision = revision + 1, updated_at = ?
       WHERE id = ? AND status = 'planning'`,
    )
    .run(status, tasks, error, team && JSON.stringify(team), new Date().toISOString(), id);
  if (Number(result.changes) !== 1) throw new Error(`plan ${id} is not in the planning state`);
  return getPlanOrThrow(db, id);
}

// `tasks` must already be validated (see plan/validate-plan.ts).
// `team`: with the agents the lead created for these tasks.
export function markPlanProposed(
  db: Database,
  id: string,
  tasks: unknown[],
  team: PlanTeam | null = null,
): Plan {
  return finishPlan(db, id, "proposed", JSON.stringify(tasks), null, team);
}

export function markPlanFailed(db: Database, id: string, reason: string): Plan {
  return finishPlan(db, id, "failed", null, reason);
}

// The next two only touch a plan that is still 'proposed' and still at the revision the user saw.
// Checking both inside the UPDATE means two requests cannot both win. They return false if refused.

// `tasks` must already be validated.
export function replaceProposedTasks(db: Database, id: string, revision: number, tasks: unknown[]): boolean {
  const result = db
    .prepare(
      `UPDATE plans SET tasks = ?, revision = revision + 1, updated_at = ?
       WHERE id = ? AND status = 'proposed' AND revision = ?`,
    )
    .run(JSON.stringify(tasks), new Date().toISOString(), id, revision);
  return Number(result.changes) === 1;
}

export function closeProposedPlan(
  db: Database,
  id: string,
  revision: number,
  status: "approved" | "rejected",
): boolean {
  const result = db
    .prepare(
      "UPDATE plans SET status = ?, updated_at = ? WHERE id = ? AND status = 'proposed' AND revision = ?",
    )
    .run(status, new Date().toISOString(), id, revision);
  return Number(result.changes) === 1;
}

export const listPlanningPlans = (db: Database): Plan[] =>
  db.prepare("SELECT * FROM plans WHERE status = 'planning' ORDER BY rowid").all().map(rowToPlan);

// At startup no lead agent can still be running, so any plan left in 'planning' (the server
// stopped or crashed mid-run) will never finish: mark it failed. Returns the ids it changed.
export function failStalePlans(db: Database, reason: string): string[] {
  return db
    .prepare(
      "UPDATE plans SET status = 'failed', error = ?, updated_at = ? WHERE status = 'planning' RETURNING id",
    )
    .all(reason, new Date().toISOString())
    .map((row) => String(row.id));
}

function rowToPlan(row: Record<string, unknown>): Plan {
  return {
    id: String(row.id),
    goal: String(row.goal),
    projectDir: String(row.project_dir),
    model: String(row.model),
    template: row.template === null ? null : String(row.template),
    team: row.team === null ? null : (JSON.parse(String(row.team)) as PlanTeam),
    status: String(row.status) as PlanStatus,
    tasks: row.tasks === null ? null : (JSON.parse(String(row.tasks)) as unknown[]),
    error: row.error === null ? null : String(row.error),
    revision: Number(row.revision),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}
