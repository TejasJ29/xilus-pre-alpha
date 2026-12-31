// Asks a read-only lead agent to turn a goal into a task plan, validates the answer hard,
// and stores it as a "proposed" plan. It never creates tasks or starts anything: approval is a later task.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import type { AgentOffer } from "../agents/registry.ts";
import { shareOut } from "../agents/share-out.ts";
import { pickForSize } from "../agents/size-table.ts";
import { autoPick } from "../storage/auto-pick.ts";
import { replaceOlderPlans } from "../chat/lead-chat-store.ts";
import { sandboxProblem } from "../review/run-review.ts";
import { pauseText } from "../run/pausing.ts";
import { projectHead } from "../run/project.ts";
import { addDetachedWorktree, discardWorktree, isUncPath } from "../worktree.ts";
import type { StartExtras } from "../claude.ts";
import { clean } from "../runner/redact.ts";
import { runReader, type ReaderResult } from "../runner/run-reader.ts";
import { allowancePause, type AllowancePause } from "../storage/allowance.ts";
import type { Database } from "../storage/db.ts";
import { latestTaskEvent, saveEvent } from "../storage/events.ts";
import { planLogId } from "../storage/plan-final.ts";
import { createPlan, getPlan, markPlanFailed, markPlanProposed, type Plan } from "../storage/plans.ts";
import { newAgentRules, type NewAgent, type PlanTeam } from "../templates/plan-team.ts";
import { buildRoleIds, listBuildRoles } from "../templates/roles.ts";
import { buildPlanAgainPrompt, buildPlanPrompt } from "./plan-prompt.ts";
import { ruleFor } from "../run/reasons.ts";
import { parsePlanText, type PlanTask } from "./validate-plan.ts";

export const PLAN_MODELS = ["opus", "sonnet", "haiku"] as const;
const MODEL_NAME = /^[a-z0-9][\w.-]{0,60}$/i;
export type PlanModel = (typeof PLAN_MODELS)[number];

// `template` is the id the user chose; the server checks it is a real one.
export type PlanningInput = {
  goal: string;
  projectDir: string;
  model: string; // one of Claude's, or the model of the AI that leads in its place (agents/crew.ts)
  template?: string;
  team?: PlanTeam | null; // checked already
};

export const MAX_GOAL_LENGTH = 4000;
const TIME_LIMIT_MS = 10 * 60_000;

// `timeoutMs` is only here so tests do not have to wait ten minutes.
// `onStart` receives the running lead's stop function, so a server can stop it when shutting down.
export type PlanningExtras = Pick<StartExtras, "prefixArgs"> & {
  timeoutMs?: number;
  onStart?: (stop: () => void) => void;
  // An absolute folder of the app. With it, the lead studies a copy of the project's newest commit there
  // and not the project folder, which can hold files that are in no commit, such as .env.
  scratchDir?: string;
  // True once the app is closing. A run that is stopped then leaves the plan 'planning': the next start
  // makes it (resume).
  isClosing?: () => boolean;
  // Waits before the lead is asked again after it crashed, ran out of time or gave no usable answer.
  again?: number[];
};

// Stored when the outcome itself could not be saved (for example the database was busy or full).
const SAVE_FAILED = "the plan could not be saved";
const STOPPED = "the lead agent was stopped";

function validateInput(input: PlanningInput): void {
  const { goal, projectDir, model, template, team = null } = input;
  if (typeof goal !== "string" || goal.trim().length < 1 || goal.trim().length > MAX_GOAL_LENGTH) {
    throw new Error(`goal must be 1 to ${MAX_GOAL_LENGTH} characters`);
  }
  if (goal.includes("\0")) throw new Error("goal must not contain NUL characters");
  if (typeof model !== "string" || !MODEL_NAME.test(model))
    throw new Error("this is not the name of a model");
  // Without a role to give its tasks, no plan could ever be valid: do not start the lead for it.
  if (buildRoleIds(template ?? null, team).length === 0) throw new Error("this template cannot create tasks");
  if (typeof projectDir !== "string" || !isAbsolute(projectDir)) {
    throw new Error("projectDir must be an absolute path");
  }
  if (isUncPath(projectDir)) throw new Error("projectDir must be a local path, not a network path");
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- checked to be an absolute directory; only used as cwd
  if (!statSync(projectDir, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error("projectDir must be an existing directory");
  }
}

// Step 1: check the input, store the plan as "planning" and record the user's goal.
// Split from step 2 so a server can reply with the plan id before the agent has finished.
export function createPlanRow(db: Database, input: PlanningInput): Plan {
  validateInput(input);
  const plan = createPlan(db, input);
  saveEvent(db, {
    type: "user_prompt",
    payload: { source: "dashboard", planId: plan.id, goal: clean(plan.goal, MAX_GOAL_LENGTH) },
  });
  return plan;
}

// The folder the lead works in, and how to remove it. The builders start from the same commit. A
// folder that is no git repository with a commit is studied as it is. `id` is a UUID, which is how
// clean-up.ts knows the folder; the project chat uses a new one for every answer.
export function leadFolder(
  { id, projectDir }: Pick<Plan, "id" | "projectDir">,
  scratchDir: string | undefined,
) {
  const asItIs = { cwd: projectDir, remove: () => {} };
  if (scratchDir === undefined) return asItIs;
  const head = projectHead(projectDir);
  if (!head.ok) return asItIs;
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the app's own data folder
  mkdirSync(scratchDir, { recursive: true });
  const cwd = join(scratchDir, `lead-${id}`);
  const remove = () => removeFolder(projectDir, cwd, scratchDir);
  try {
    addDetachedWorktree(projectDir, cwd, head.commit, { worktreesRoot: scratchDir });
  } catch (err) {
    remove(); // what git had made of it
    throw err;
  }
  return { cwd, remove };
}

// Never throws: the plan itself does not depend on it, and a later start tries again (run/clean-up.ts).
function removeFolder(projectDir: string, folder: string, scratchDir: string): void {
  try {
    if (discardWorktree(projectDir, folder, { worktreesRoot: scratchDir })) return;
  } catch {
    // Said below.
  }
  console.error(`could not remove the lead's folder ${folder}`);
}

// Step 2: run the lead agent, then mark the plan proposed or failed. Never throws for agent problems.
// `offer` holds the agents the lead may give tasks to.
export async function executePlan(
  db: Database,
  plan: Plan,
  offer: AgentOffer,
  command?: string,
  extras: PlanningExtras = {},
): Promise<Plan> {
  const {
    timeoutMs = TIME_LIMIT_MS,
    onStart,
    scratchDir,
    isClosing = () => false,
    again = [],
    ...startExtras
  } = extras;
  const pause = allowancePause(db);
  if (pause !== null) return savePlanEnd(db, plan, { ok: false, reason: pauseText(pause) }, pause);
  let folder: ReturnType<typeof leadFolder>;
  try {
    // A folder of its own for every run: one of an earlier run can still be there, or even be in use.
    const isUsed = scratchDir !== undefined && existsSync(join(scratchDir, `lead-${plan.id}`));
    folder = leadFolder({ id: isUsed ? randomUUID() : plan.id, projectDir: plan.projectDir }, scratchDir);
  } catch (err) {
    const why = clean(err instanceof Error ? err.message : String(err), 200);
    return savePlanEnd(db, plan, { ok: false, reason: `no copy of the project could be made: ${why}` });
  }
  // Remembered here too: runAgent ignores a stop once the process has exited.
  let stopRequested = false;
  const askLead = (prompt: string) => {
    const run = runReader(
      db,
      "lead",
      {
        taskId: `plan:${plan.id}`,
        agentId: "lead",
        prompt,
        cwd: folder.cwd,
        model: plan.model,
        tools: ["Read", "Grep", "Glob"], // read-only: no Bash, Edit or Write
        sandboxed: true, // keeps reads inside the project and loads no MCP servers
        timeoutMs,
        // No resumeSessionId: the lead always starts fresh.
      },
      command,
      startExtras,
    );
    onStart?.(() => {
      stopRequested = true;
      run.stop();
    });
    return run.done;
  };
  const roles = listBuildRoles(plan.template, plan.team);
  const newAgents = newAgentRules(plan.team, roles);
  const rules = {
    newAgents,
    roles: roles.map((role) => role.id),
    agents: offer.agents.map((agent) => agent.id),
  };
  const bySize = autoPick(db);
  const prompt = buildPlanPrompt(plan.goal, roles, offer, newAgents, bySize);

  let result = await askLead(prompt);
  let failure = leadFailure(result);
  let check = failure === null ? parsePlanText(result.resultText, rules) : null;
  // Often only a small rule was broken, such as a length. Once more with the reason, before the user has to.
  if (check?.ok === false && stopRequested) check = { ok: false, reason: STOPPED };
  else if (
    check?.ok === false &&
    result.resultText?.trim() &&
    !result.mayStillRun &&
    allowancePause(db) === null
  ) {
    result = await askLead(buildPlanAgainPrompt(prompt, result.resultText, check.reason));
    failure = leadFailure(result);
    check = failure === null ? parsePlanText(result.resultText, rules) : null;
  }
  // A problem of the run, not of the goal: a little later it often works.
  for (const wait of again) {
    const isDone = check?.ok === true || stopRequested || result.stopped || isClosing();
    if (isDone || result.mayStillRun || allowancePause(db) !== null) break;
    if (ruleFor(check?.ok === false ? check.reason : (failure ?? "")).cause === "sign-in") break;
    if (result.init !== null && sandboxProblem(result.init) !== null) break;
    await new Promise((resolve) => setTimeout(resolve, wait));
    if (stopRequested || isClosing()) break;
    result = await askLead(prompt);
    failure = leadFailure(result);
    check = failure === null ? parsePlanText(result.resultText, rules) : null;
  }
  if (result.mayStillRun) console.error(`kept ${folder.cwd}: the lead may still use it`);
  else folder.remove();
  if (isClosing() && (result.stopped || stopRequested)) return plan;

  // Claude can refuse in the middle of the run. A lead with tools it must not have stays a failure.
  const isOther = result.stopped || (result.init !== null && sandboxProblem(result.init) !== null);
  const refusedFor = failure === null || isOther ? null : allowancePause(db);
  if (refusedFor !== null) {
    return savePlanEnd(db, plan, { ok: false, reason: pauseText(refusedFor) }, refusedFor);
  }
  if (bySize && check?.ok)
    check = {
      ...check,
      tasks: sharedOut(
        plan.goal,
        check.tasks.map((task) => bySizeOf(task, rules.agents)),
        offer,
      ),
    };
  return savePlanEnd(db, plan, check ?? { ok: false, reason: failure ?? "unknown problem" });
}

// Plain code has the last word on who fits the size the Lead judged.
function bySizeOf(task: PlanTask, available: string[]): PlanTask {
  if (task.size === undefined) return task;
  const agent = pickForSize(task.size, task.assigned_agent, available);
  if (agent === task.assigned_agent) return task;
  const reason = `The app picked it, because this is a ${task.size} step.`;
  return { ...task, assigned_agent: agent, assignment_reason: reason };
}

// The user may have said who should do it, and only the Lead understands that.
const NAMES_AN_AI = /claude|anthropic|codex|openai|chatgpt|opencode/i;

// Nobody stands idle while another company's agents have several steps to do at the same time.
function sharedOut(goal: string, tasks: PlanTask[], { agents }: AgentOffer): PlanTask[] {
  if (NAMES_AN_AI.test(goal)) return tasks;
  const changes = shareOut(tasks, agents);
  return tasks.map((task) => {
    const agent = changes.get(task.id);
    if (agent === undefined) return task;
    const reason =
      "The app picked it, so that agents of different companies work on the plan at the same time.";
    return { ...task, assigned_agent: agent, assignment_reason: reason };
  });
}

// A crash, a stop, a time-out or an error result means no trustworthy plan, whatever the text says.
function leadFailure(result: ReaderResult): string | null {
  if (result.timedOut) return "the lead agent ran out of time";
  if (result.stopped) return STOPPED;
  if (result.init?.refusal !== undefined) return `the lead could not work: ${result.init.refusal}`;
  if (result.exitCode !== 0) return "the lead agent did not finish cleanly";
  if (result.isError)
    return `the lead agent reported an error${result.said === null ? "" : `: ${result.said}`}`;
  // Like the reviewer: what it was really started with decides, not what was asked for.
  return sandboxProblem(result.init);
}

// The pause that kept the lead from making this plan, or null. The plan's goal is kept, and asking for it
// again is all there is to do, so nothing goes on by itself.
export function planningPause(db: Database, plan: Pick<Plan, "id" | "status">): AllowancePause | null {
  if (plan.status !== "failed") return null;
  const payload = latestTaskEvent(db, planLogId(plan.id), "plan_failed")?.payload;
  return (payload?.paused as AllowancePause | undefined) ?? null;
}

// The agents the lead created belong to the team of this plan from now on.
function withNewAgents(team: PlanTeam | null, created: NewAgent[] = []): PlanTeam | null {
  if (team === null || created.length === 0) return team;
  return {
    ...team,
    addedRoles: [...team.addedRoles, ...created.map((agent) => ({ ...agent, isAuto: true }))],
  };
}

function savePlanEnd(
  db: Database,
  plan: Plan,
  check: ReturnType<typeof parsePlanText>,
  paused?: AllowancePause,
): Plan {
  try {
    if (check.ok) {
      const done = markPlanProposed(db, plan.id, check.tasks, withNewAgents(plan.team, check.newAgents));
      saveEvent(db, {
        type: "plan_proposed",
        agentId: "lead",
        payload: { planId: plan.id, taskCount: check.tasks.length },
      });
      replaceOlder(db, plan.id);
      return done;
    }
    const reason = clean(check.reason, 300);
    const done = markPlanFailed(db, plan.id, reason);
    const payload = { planId: plan.id, reason, ...(paused ? { paused } : {}) };
    // With an id for the log, so that planningPause finds it quickly.
    const taskId = paused ? planLogId(plan.id) : null;
    saveEvent(db, { type: "plan_failed", agentId: "lead", taskId, payload });
    return done;
  } catch (err) {
    // A short line only: never the plan or the agent's text, which may hold secrets.
    const message = err instanceof Error ? err.message : "unknown error";
    console.error(`could not store the outcome of plan ${plan.id}: ${clean(message, 200)}`);
    return failAfterSaveError(db, plan.id, err);
  }
}

// The new plan is good, also when the older ones could not be closed. The user can still turn those down.
function replaceOlder(db: Database, planId: string): void {
  try {
    replaceOlderPlans(db, planId);
  } catch (err) {
    console.error(`could not close the plans that ${planId} replaces: ${clean(String(err), 200)}`);
  }
}

// One more try to leave the plan 'failed' rather than stuck in 'planning'.
function failAfterSaveError(db: Database, planId: string, original: unknown): Plan {
  try {
    return markPlanFailed(db, planId, SAVE_FAILED);
  } catch {
    // The status may already have changed (only the event write failed): then that state stands.
    const current = getPlanSafe(db, planId);
    if (current !== null && current.status !== "planning") return current;
    throw original;
  }
}

function getPlanSafe(db: Database, planId: string): Plan | null {
  try {
    return getPlan(db, planId);
  } catch {
    return null;
  }
}

// Both steps in one call (used by tests and scripts).
export async function runPlanning(
  db: Database,
  input: PlanningInput,
  offer: AgentOffer,
  command?: string,
  extras: PlanningExtras = {},
): Promise<Plan> {
  return executePlan(db, createPlanRow(db, input), offer, command, extras);
}
