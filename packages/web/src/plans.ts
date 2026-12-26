// Plan shape (matches what GET /api/plans/:id returns) and small pure helpers for the prompt panel.
import { OLD_LINK_TEXT } from "./token.ts";

export const MAX_GOAL_LENGTH = 4000; // same limit as the server

export type PlanTaskView = {
  id: string;
  goal: string;
  allowed_files: string[];
  acceptance_test: string;
  dependencies: string[];
  role?: string; // missing in plans made before roles existed
  assigned_agent: string;
  assignment_reason: string;
};

export type PlanView = {
  id: string;
  goal: string;
  status: string; // planning, proposed, failed (later also approved, rejected)
  tasks: PlanTaskView[] | null;
  error: string | null;
};

const isString = (value: unknown): value is string => typeof value === "string";
const isStringArray = (value: unknown): value is string[] => Array.isArray(value) && value.every(isString);

function isTask(value: unknown): value is PlanTaskView {
  if (typeof value !== "object" || value === null) return false;
  const t = value as Record<string, unknown>;
  return (
    isString(t.id) &&
    isString(t.goal) &&
    isStringArray(t.allowed_files) &&
    isString(t.acceptance_test) &&
    isStringArray(t.dependencies) &&
    (t.role === undefined || isString(t.role)) &&
    isString(t.assigned_agent) &&
    isString(t.assignment_reason)
  );
}

// The server already validated the plan; we still check the shape so a odd reply cannot break the page.
export function parsePlanView(value: unknown): PlanView | null {
  if (typeof value !== "object" || value === null) return null;
  const p = value as Record<string, unknown>;
  if (!isString(p.id) || !isString(p.goal) || !isString(p.status)) return null;
  if (p.error !== null && !isString(p.error)) return null;
  if (p.tasks !== null && !(Array.isArray(p.tasks) && p.tasks.every(isTask))) return null;
  return { id: p.id, goal: p.goal, status: p.status, tasks: p.tasks, error: p.error };
}

export type TemplateChoice = { id: string; name: string; description: string };

// From GET /api/templates, keeps only the templates that can make a plan (chat is not built yet).
// Null means the reply was not a template list at all.
export function parseBuildTemplates(value: unknown): TemplateChoice[] | null {
  if (!Array.isArray(value)) return null;
  const choices: TemplateChoice[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null) return null;
    const t = item as Record<string, unknown>;
    if (!isString(t.id) || !isString(t.name) || !isString(t.description) || !isString(t.kind)) return null;
    if (t.kind === "build") choices.push({ id: t.id, name: t.name, description: t.description });
  }
  return choices;
}

// Polling: ask every 2 s, and give up after 11 minutes (the server's own limit for the
// lead agent is 10 minutes, so by then the plan should long be finished).
export const POLL_MS = 2000;
export const POLL_LIMIT_MS = 11 * 60_000;
export const PLAN_GONE_TEXT = "This plan no longer exists.";
export const NO_ANSWER_TEXT = "No answer from the server; reload the page.";

// What one poll got back: a plan, a 404, a 401 (our token is no longer valid), or nothing usable
// (network error, odd reply, other status).
export type PollReply =
  { kind: "plan"; plan: PlanView } | { kind: "gone" } | { kind: "rejected" } | { kind: "error" };

// What to do next: ask again later, or stop and show `plan` (null clears it) and `problem`.
export type PollStep = { kind: "again" } | { kind: "stop"; plan: PlanView | null; problem: string | null };

export function pollReplyFrom(status: number, body: unknown): PollReply {
  if (status === 404) return { kind: "gone" };
  if (status === 401) return { kind: "rejected" };
  if (status !== 200) return { kind: "error" };
  const plan = parsePlanView(body);
  return plan === null ? { kind: "error" } : { kind: "plan", plan };
}

// Pure, so the stop rules can be tested without React or a server.
export function nextPollStep(reply: PollReply, elapsedMs: number): PollStep {
  if (reply.kind === "plan" && reply.plan.status !== "planning") {
    return { kind: "stop", plan: reply.plan, problem: null };
  }
  if (reply.kind === "gone") return { kind: "stop", plan: null, problem: PLAN_GONE_TEXT };
  // Asking again cannot help: the token only changes when the user opens the new link.
  if (reply.kind === "rejected") return { kind: "stop", plan: null, problem: OLD_LINK_TEXT };
  // Still planning, or a network blip: keep trying, but not forever.
  if (elapsedMs >= POLL_LIMIT_MS) return { kind: "stop", plan: null, problem: NO_ANSWER_TEXT };
  return { kind: "again" };
}

// The button is off until a template is chosen, while the box is empty, or while a plan is being made.
export function canMakePlan(goal: string, template: string, busy: boolean): boolean {
  return !busy && template !== "" && goal.trim().length > 0 && goal.length <= MAX_GOAL_LENGTH;
}

export function statusText(plan: PlanView | null, submitting: boolean): string {
  if (submitting) return "Sending the goal…";
  if (plan === null) return "Type a goal and press Make plan.";
  if (plan.status === "planning") return "The lead agent is studying the project…";
  if (plan.status === "proposed") return "Plan proposed. Nothing has been started.";
  if (plan.status === "failed") return "The plan could not be made.";
  return plan.status;
}
