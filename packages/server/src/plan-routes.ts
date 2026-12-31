// Routes for the prompt window: start a plan, read one, list them, then edit, approve or reject it.
// They are registered on the same app, so the host, origin and token checks in server.ts already apply.
import { basename } from "node:path";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import type { AgentRegistry } from "../../core/src/agents/registry.ts";
import type { Crew } from "../../core/src/agents/crew.ts";
import { modelFor } from "../../core/src/runner/run-reader.ts";
import { planChoices } from "../../core/src/plan/plan-choices.ts";
import { approvePlan, editPlan, rejectPlan, type Refusal } from "../../core/src/plan/plan-decision.ts";
import {
  createPlanRow,
  executePlan,
  MAX_GOAL_LENGTH,
  planningPause,
  type PlanModel,
  type PlanningExtras,
} from "../../core/src/plan/run-planning.ts";
import type { PlanTask } from "../../core/src/plan/validate-plan.ts";
import type { PlanFinisher } from "../../core/src/run/finish-plan.ts";
import { plainText } from "../../core/src/run/findings.ts";
import { ruleFor } from "../../core/src/run/reasons.ts";
import { lastRepair } from "../../core/src/storage/repairs.ts";
import { pauseText } from "../../core/src/run/pausing.ts";
import { holdsKey } from "../../core/src/runner/redact.ts";
import type { TaskRunner } from "../../core/src/run/task-runner.ts";
import { addedCheck } from "../../core/src/run/basic-check.ts";
import { agentChange, CHOSEN_BY_USER } from "../../core/src/storage/agent-change.ts";
import { allowancePause } from "../../core/src/storage/allowance.ts";
import { taskCheckResults } from "../../core/src/storage/check-results.ts";
import type { Database } from "../../core/src/storage/db.ts";
import { latestTaskEvent, saveEvent } from "../../core/src/storage/events.ts";
import { waitingWork } from "../../core/src/storage/pauses.ts";
import { blockedSecrets } from "../../core/src/storage/secrets.ts";
import {
  failStalePlans,
  getPlan,
  listPlanningPlans,
  listPlans,
  markPlanFailed,
  type Plan,
} from "../../core/src/storage/plans.ts";
import { HELD_PLAN, MAX_RESUMES, recordResumed, resumesInARow } from "../../core/src/storage/resume.ts";
import { planLogId } from "../../core/src/storage/plan-final.ts";
import {
  latestBlockedReason,
  listPlanTasks,
  planCollected,
  submittedCheckFiles,
  approvedBy,
  submittedCommit,
  taskSize,
  type Task,
} from "../../core/src/storage/tasks.ts";
import { leadDecision, openCorrection } from "../../core/src/team/lead-decision.ts";
import { shownMessages } from "../../core/src/team/team-view.ts";
import type { PlanTeam } from "../../core/src/templates/plan-team.ts";
import { loadSkill } from "../../core/src/templates/skills.ts";
import { findTemplate, TEMPLATES } from "../../core/src/templates/templates.ts";

// What a started planning run looks like to the server: the id now, the end later.
export type StartedPlanning = { planId: string; done: Promise<unknown> };

export type PlanningConfig = {
  projectDir: string;
  // The project the user has chosen; without it the one above.
  currentDir?: () => string;
  model: PlanModel;
  agents: Pick<AgentRegistry, "offer" | "availableIds" | "list" | "find">; // who may be given tasks
  // main.ts passes its LeadRunner's start (so it can stop the lead on shutdown);
  // tests pass a fake so no real Claude call is made. Default: a LeadRunner of its own.
  start?: (goal: string, template: string, team: PlanTeam | null, projectDir?: string) => StartedPlanning;
  resume?: LeadRunner["resume"];
  // How far a finished plan is on its way to the main branch. main.ts passes the task runner's own;
  // without it `final` is null (tests of other things).
  finalView?: PlanFinisher["view"];
  // The same for tasks that wait because the user's allowance runs low.
  pausedView?: TaskRunner["pausedView"];
  // What a step's finished work changes. The Lead in the project chat gets it, to explain a decision.
  difference?: TaskRunner["difference"];
  isRetryWaiting?: TaskRunner["isRetryWaiting"];
  cutOffView?: TaskRunner["cutOffView"];
  repairing?: TaskRunner["repairing"];
  crew?: Pick<Crew, "view">; // who leads and reviews; without it Claude
  // main.ts shares one with the project chat, so only one plan is made at a time.
  startPlan?: PlanStarter;
};

export const RESTART_REASON = "the server restarted";

// Call once at startup, after the agents were looked at: a plan that was being made when the app closed is
// made now. `resume`: false if that cannot start now; then call again later. True when nothing is left.
export function resumePlans(
  db: Database,
  resume: (plan: Plan) => boolean,
): { started: number; isDone: boolean } {
  let started = 0;
  for (const plan of listPlanningPlans(db)) {
    const key = planLogId(plan.id);
    if (resumesInARow(db, key) >= MAX_RESUMES) {
      markPlanFailed(db, plan.id, HELD_PLAN);
      saveEvent(db, {
        type: "plan_failed",
        agentId: "lead",
        payload: { planId: plan.id, reason: HELD_PLAN },
      });
      continue;
    }
    if (!resume(plan)) return { started, isDone: false };
    recordResumed(db, key);
    started += 1;
  }
  return { started, isDone: true };
}

// A plan still 'planning' belongs to a run that died with the old server. Each one is marked failed and
// logged. The app itself picks them up instead (resumePlans); tests use this. belongs to a run that died
// with the old server, so it can never finish. Each one is marked failed and logged.
export function failPlansLeftRunning(db: Database): string[] {
  const ids = failStalePlans(db, RESTART_REASON);
  for (const planId of ids) {
    saveEvent(db, { type: "plan_failed", agentId: "lead", payload: { planId, reason: RESTART_REASON } });
  }
  return ids;
}

export type LeadRunner = {
  start: (goal: string, template: string, team?: PlanTeam | null, projectDir?: string) => StartedPlanning;
  // Runs the lead again for a plan that is still 'planning'.
  resume: (plan: Plan) => StartedPlanning;
  // What runs now, in words for the user; empty when idle.
  running: () => string[];
  // Stops the running lead (if any) and waits for it. Its plan stays 'planning' for the next start. After this,
  // start() refuses new runs: it is meant for shutting down.
  stopRunning: () => Promise<void>;
};

// Starts real lead-agent runs and keeps the running one's stop function, so shutting down
// the server never leaves a lead agent running on its own. `command` and `extras` are for tests.
export function createLeadRunner(
  db: Database,
  config: Pick<PlanningConfig, "projectDir" | "model" | "agents">,
  command?: string,
  extras: Omit<PlanningExtras, "onStart"> = {},
): LeadRunner {
  let current: { stop: () => void; done: Promise<unknown> } | null = null;
  let closed = false;

  function start(
    goal: string,
    template: string,
    team: PlanTeam | null = null,
    projectDir = config.projectDir,
  ): StartedPlanning {
    if (closed) throw new Error("the server is shutting down");
    // The one that really makes it, when the user has chosen who leads.
    const model = command === undefined ? modelFor(db, "lead", config.model) : config.model;
    return run(createPlanRow(db, { goal, projectDir, model, template, team }));
  }

  function resume(plan: Plan): StartedPlanning {
    if (closed) throw new Error("the server is shutting down");
    return run(plan);
  }

  function run(plan: Plan): StartedPlanning {
    let stop: () => void = () => {};
    const done = executePlan(db, plan, config.agents.offer(), command, {
      ...extras,
      onStart: (fn) => (stop = fn),
      isClosing: () => closed,
    });
    const job = { stop: () => stop(), done };
    current = job;
    const clear = () => {
      if (current === job) current = null;
    };
    done.then(clear, clear);
    return { planId: plan.id, done };
  }

  async function stopRunning(): Promise<void> {
    closed = true;
    const run = current;
    if (run === null) return;
    run.stop();
    // runAgent always settles, at the latest a grace time after the stop.
    await run.done.catch(() => {});
  }

  return { start, resume, running: () => (current === null ? [] : ["1 plan"]), stopRunning };
}

export const PLAN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_BODY_BYTES = 16 * 1024;
// An edit sends the whole plan. The largest valid one (8 tasks with every field full) is about
// 450 KiB if the client writes every character as a \uXXXX escape.
const MAX_EDIT_BODY_BYTES = 512 * 1024;

const revision = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
// The tasks themselves are checked by validatePlan, which also gives the user a readable reason.
const editBody = z.strictObject({ revision, tasks: z.array(z.unknown()) });
const approveBody = z.strictObject({ revision });
const rejectBody = z.strictObject({ revision, reason: z.string().optional() });

const createBody = z.strictObject({
  goal: z
    .string()
    .trim()
    .min(1)
    .max(MAX_GOAL_LENGTH)
    .refine((goal) => !goal.includes("\0")),
  template: z.string().max(50),
});
const KEY_IN_GOAL = "the goal holds something that looks like a real key or password; take it out first";
const CHAT_ONLY = "this template is for chat only and cannot create tasks";
const NO_AGENT = "no agent is installed and switched on, so nobody could build the tasks";
const listQuery = z.strictObject({
  limit: z
    .string()
    .regex(/^\d{1,3}$/)
    .transform(Number)
    .pipe(z.number().min(1).max(50))
    .optional(),
});

// "application/json", optionally with parameters such as "; charset=utf-8".
function isJson(contentType: string | undefined): boolean {
  return contentType?.split(";")[0]?.trim().toLowerCase() === "application/json";
}

function toJson(db: Database, plan: Plan) {
  return {
    id: plan.id,
    project: basename(plan.projectDir), // never the whole path
    goal: plan.goal,
    template: plan.template,
    team: plan.team,
    status: plan.status,
    tasks: plan.tasks,
    error: plan.error,
    revision: plan.revision,
    createdAt: plan.createdAt,
    updatedAt: plan.updatedAt,
    // Only for a 'failed' plan: it could not be made because the user's allowance ran low
    // ({window, percent, limit, until}). Asking for it again after `until` works.
    paused: planningPause(db, plan),
  };
}

const MAX_TOLD = 6000; // characters of what a check found, for the Lead

type ReviewStateOf = TaskRunner["reviewState"];

function secretsView(db: Database, task: Task) {
  const found = blockedSecrets(db, task);
  return found === null ? null : { ...found, folder: task.worktreePath };
}

// The names of the skills its agent started with, or none while it has not started.
function skillNames(db: Database, { id }: Task): string[] {
  const skills = latestTaskEvent(db, id, "task_started")?.payload.skills;
  return (Array.isArray(skills) ? skills : []).flatMap((skill) => {
    try {
      return [loadSkill(String(skill)).name];
    } catch {
      return []; // taken away since
    }
  });
}

// Why the user may have to decide on finished work: the Lead's words. A correction can also wait here: the
// app was closed before its agent began. Then Start has it made, with "auto" on.
function leadWords(db: Database, { id, status }: Task) {
  if (status !== "review") return { leadAsks: null, correctionWaits: false };
  const correction = openCorrection(db, id);
  if (correction === null) {
    const said = leadDecision(db, id);
    return { leadAsks: said?.decision === "ask" ? said.text : null, correctionWaits: false };
  }
  const { text, hasBegun } = correction;
  const how = hasBegun ? "but its agent left the work as it was" : "and its agent has not begun yet";
  return { leadAsks: `The Lead wants a correction, ${how}:\n${text}`, correctionWaits: !hasBegun };
}

// Why the agent of a step that is not over cannot work on it now, or null. A step that has begun goes on also
// when its agent was switched off since (AgentRegistry), and one that is worked on is left alone.
function agentProblem(db: Database, task: Task, agents?: Pick<AgentRegistry, "find">): string | null {
  if (agents === undefined || !["todo", "blocked", "review"].includes(task.status)) return null;
  const pause = waitingWork(db, task);
  const isUnderWay = task.status === "review" || (pause !== null && pause.goOnWith.kind !== "start");
  const found = agents.find(task.assignedAgent, { isUnderWay });
  return found.ok ? null : found.reason;
}

type LiveFrom = Pick<PlanningConfig, "pausedView" | "isRetryWaiting" | "cutOffView" | "repairing"> & {
  agents?: Pick<AgentRegistry, "find">;
};

function needsOf(db: Database, task: Task) {
  if (task.status !== "blocked" || waitingWork(db, task) !== null) return null;
  const { need, newTry } = ruleFor(latestBlockedReason(db, task.id) ?? "");
  return { text: need, newTry };
}

// The real tasks of an approved plan, so a screen can show live states. `tasks` in toJson is the
// plan as it was approved (with ids t1, t2, ...); these have the ids the events use.
function liveTasks(
  db: Database,
  planId: string,
  reviewState: ReviewStateOf,
  {
    pausedView = () => null,
    isRetryWaiting = () => false,
    cutOffView = () => null,
    repairing = () => null,
    agents,
  }: LiveFrom,
) {
  const tasks = listPlanTasks(db, planId);
  const done = new Set(tasks.filter((t) => t.status === "done").map((t) => t.id));
  return tasks.map((task) => ({
    id: task.id,
    goal: task.goal,
    role: task.role,
    assignedAgent: task.assignedAgent, // also after the user gave the step to another one
    agentProblem: agentProblem(db, task, agents),
    // How heavy the Lead judged it, or null, and whether the user chose the agent themselves.
    size: taskSize(db, task.id),
    chosenByUser: task.assignmentReason === CHOSEN_BY_USER,
    // {from, to, at, hasBegun}: the last time the user gave it to another agent, or null. `tasks` still has the
    // agent of the approved plan.
    agentChange: agentChange(db, task.id),
    allowedFiles: task.allowedFiles, // `tasks` does not have the ones added later, to fix the last check
    status: task.status,
    dependencies: task.dependencies,
    // What still has to be done first. A cancelled task in here means this one can never start.
    waitingFor:
      task.status === "done" || task.status === "cancelled"
        ? []
        : task.dependencies.filter((id) => !done.has(id)),
    blockedReason: task.status === "blocked" ? latestBlockedReason(db, task.id) : null,
    // Set when it is 'blocked' because its work seems to hold a real key or password: where (`places`), and
    // if the user can say that it is none (`canAllow`, with this `id`). The files are in `folder`.
    secrets: secretsView(db, task),
    // Set when it is 'blocked' only because the user's allowance runs low: until when, and if it goes on by
    // itself (PausedView in run/paused-tasks.ts). It is no failure.
    paused: pausedView(task),
    // Set when it is 'blocked' only because the app was closed while it ran (CutOffView).
    cutOff: cutOffView(task),
    // Set while the app is about to try it again by itself: why, in the words of the block.
    repairing: repairing(task),
    // For a step the user has to decide on: what is needed, and if building it again could help.
    needs: needsOf(db, task),
    triedAgain: lastRepair(db, task.id)?.cause ?? null,
    // The user pressed Try again or Fix it, and it starts by itself. Until then it is still 'blocked'.
    retryWaiting: isRetryWaiting(task.id),
    review: reviewState(task), // null unless the task is in 'review'
    skills: skillNames(db, task),
    // `leadAsks`: why the Lead leaves the decision on this work to the user, or what it wants corrected, or
    // null. `correctionWaits`: that correction has not begun.
    ...leadWords(db, task),
    // "lead" or "user". Also for work that was approved and could not be collected.
    approvedBy: task.status === "done" || reviewState(task) === "approved" ? approvedBy(db, task.id) : null,
    failedReviews: task.failedReviews, // how many times its work did not pass the checks
    // What `review` is about. The screen sends it with the user's decision; null if nothing was handed in.
    submittedCommit: submittedCommit(db, task.id),
    submittedAt: latestTaskEvent(db, task.id, "task_submitted")?.timestamp ?? null,
    checkFiles: submittedCheckFiles(db, task.id), // a warning: the work changes what its checks do
    // `checks`: what the project's checks and the reviewer said about that commit. `mayStillRun`:
    // something this try started may still be alive (storage/check-results.ts).
    ...taskCheckResults(db, task),
  }));
}

// For a step the user has to decide on: what the Lead needs to explain it.
function workToExplain(db: Database, taskId: string, difference: PlanningConfig["difference"]) {
  const work = difference?.(taskId);
  const review = latestTaskEvent(db, taskId, "review_result")?.payload.findings;
  return {
    changes: work?.ok ? plainText(work.text, MAX_TOLD) : null,
    reviewer: typeof review === "string" ? plainText(review, 1500) : null,
  };
}

// How far a plan is, for the Lead in the project chat: only what it needs to talk about it.
export function describePlan(
  db: Database,
  {
    finalView,
    pausedView,
    cutOffView,
    difference,
    agents,
  }: Omit<LiveFrom, "isRetryWaiting"> & Pick<PlanningConfig, "finalView" | "difference">,
  reviewState: ReviewStateOf,
  planId: string,
) {
  const plan = getPlan(db, planId);
  if (plan === null) return null;
  const about = { goal: plan.goal, status: plan.status, error: plan.error };
  if (plan.status !== "approved") {
    const tasks = (plan.tasks ?? []) as PlanTask[]; // checked when the plan was stored
    return { ...about, tasks: tasks.map(({ goal }) => ({ goal })) };
  }
  const final = finalView?.(planId);
  return {
    ...about,
    tasks: liveTasks(db, planId, reviewState, { pausedView, cutOffView, agents }).map(
      (
        { id, goal, assignedAgent: agent, agentProblem, status, review, leadAsks, blockedReason, paused },
        index,
      ) => ({
        step: index + 1,
        ...{ goal, agent, agentProblem, status, review, leadAsks, blockedReason, paused },
        ...(review === "waiting_for_approval" ? { work: workToExplain(db, id, difference) } : {}),
      }),
    ),
    // "merged" means the work is in the project's main branch.
    wholePlan: final
      ? { state: final.state, reason: final.reason, findings: final.findings?.slice(0, MAX_TOLD) ?? null }
      : null,
  };
}

// Turns a refused decision into its HTTP answer.
function refuse(reply: FastifyReply, refusal: Refusal) {
  if (refusal.kind === "invalid") {
    return reply.code(400).send({ error: refusal.reason, problem: refusal.problem });
  }
  if (refusal.kind === "not_found") return reply.code(404).send({ error: "not found" });
  const error =
    refusal.kind === "stale"
      ? "the plan has changed since you loaded it"
      : `the plan is ${refusal.status}, so it can no longer be changed`;
  return reply.code(409).send({ error });
}

const currentDir = ({ currentDir: ask, projectDir }: PlanningConfig) => ask?.() ?? projectDir;

export type PlanStarter = ((
  goal: string,
  templateId: string,
  team?: PlanTeam | null,
  projectDir?: string, // without it: the project the user has chosen
) => PlanStarted) & {
  // For a plan that was being made when the app closed. False: it cannot start now.
  resume: (plan: Plan) => boolean;
};
type PlanStarted =
  { ok: true; planId: string } | { ok: false; status: number; error: string; pausedUntil?: string };

// The one way to have a plan made, for the route and for the project chat. The caller has checked the
// goal's length and that the template exists.
export function createPlanStarter(db: Database, planning: PlanningConfig): PlanStarter {
  const own = planning.start === undefined ? createLeadRunner(db, planning) : null;
  const start = planning.start ?? own!.start;
  const resumeRun = planning.resume ?? own?.resume;
  // Only one lead agent at a time: it is slow and uses the user's usage allowance.
  let running = false;

  // Frees the lock when the run has ended. Whatever happens, never crash the server.
  function follow({ done }: StartedPlanning) {
    running = true;
    void Promise.resolve(done)
      .catch(() => {
        // The plan row (if any) already holds the outcome; there is nobody to tell here.
      })
      .finally(() => {
        running = false;
      });
  }

  const startNew = (
    goal: string,
    templateId: string,
    team: PlanTeam | null = null,
    projectDir = currentDir(planning),
  ): PlanStarted => {
    // The goal is stored as it is and given to agents, so a key in it would end up in many places.
    if (holdsKey(goal)) return { ok: false, status: 400, error: KEY_IN_GOAL };
    if (findTemplate(templateId)?.kind === "chat") return { ok: false, status: 400, error: CHAT_ONLY };
    if (planning.agents.availableIds().length === 0) return { ok: false, status: 409, error: NO_AGENT };
    if (running) return { ok: false, status: 409, error: "a plan is already being made" };
    // Refused and not queued: the user may want another plan by then.
    const pause = allowancePause(db);
    if (pause !== null) {
      return { ok: false, status: 409, error: pauseText(pause), pausedUntil: pause.until };
    }

    let started: StartedPlanning;
    try {
      started = start(goal, templateId, team, projectDir);
    } catch {
      return { ok: false, status: 500, error: "internal error" };
    }
    follow(started); // the run continues after we return
    return { ok: true, planId: started.planId };
  };

  function resume(plan: Plan): boolean {
    if (running || resumeRun === undefined || allowancePause(db) !== null) return false;
    follow(resumeRun(plan));
    return true;
  }

  return Object.assign(startNew, { resume });
}

export function registerPlanRoutes(
  app: FastifyInstance,
  db: Database,
  planning: PlanningConfig,
  reviewState: ReviewStateOf,
  fail: (reply: FastifyReply, status: number) => FastifyReply,
): void {
  const startPlan = planning.startPlan ?? createPlanStarter(db, planning);

  app.get("/api/templates", async () => TEMPLATES);

  // Which project the agents work on, for the screen. Only the folder's name, never the whole path.
  app.get("/api/project", async () => ({ name: basename(currentDir(planning)) }));

  app.post("/api/plans", { bodyLimit: MAX_BODY_BYTES }, async (request, reply) => {
    // Only JSON bodies. Fastify would also parse text/plain; server.ts removes that parser, and this
    // check also covers a request with no content type at all.
    if (!isJson(request.headers["content-type"])) return fail(reply, 415);
    const body = createBody.safeParse(request.body);
    if (!body.success) return fail(reply, 400);
    const template = findTemplate(body.data.template);
    if (template === null) return fail(reply, 400);
    const started = startPlan(body.data.goal, template.id);
    if (started.ok) return reply.code(202).send({ planId: started.planId });
    const { status, error, pausedUntil } = started;
    return reply.code(status).send({ error, pausedUntil });
  });

  app.get("/api/plans", async (request, reply) => {
    const query = listQuery.safeParse(request.query);
    if (!query.success) return fail(reply, 400);
    return listPlans(db, query.data.limit ?? 20).map((plan) => toJson(db, plan));
  });

  app.get("/api/plans/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    if (!PLAN_ID.test(id)) return fail(reply, 404);
    const plan = getPlan(db, id);
    if (plan === null) return fail(reply, 404);
    if (plan.status !== "approved") return toJson(db, plan);
    // collected: what the plan's own branch holds, the approved work.
    // final: the whole plan's way into the project's main branch, and what it would bring there.
    return {
      ...toJson(db, plan),
      liveTasks: liveTasks(db, id, reviewState, planning),
      messages: shownMessages(db, id), // what its agents wrote to each other, oldest first. Untrusted text.
      collected: planCollected(db, id),
      basicCheck: addedCheck(db, id) !== null, // the app added a check script, because the project had none
      final: planning.finalView?.(id) ?? null,
    };
  });

  // What the user can choose for the steps of this plan, and what their agents may do. Apart from the plan,
  // because agents can be switched on and off while a plan waits.
  app.get("/api/plans/:id/choices", async (request, reply) => {
    const { id } = request.params as { id: string };
    const plan = PLAN_ID.test(id) ? getPlan(db, id) : null;
    return plan === null ? fail(reply, 404) : planChoices(plan, planning.agents, planning.crew?.view());
  });

  // The same checks as above for all three decisions: JSON only, a well-formed id, a strict body.
  function decisionRoute<T>(
    method: "PUT" | "POST",
    url: string,
    schema: z.ZodType<T>,
    decide: (id: string, body: T, reply: FastifyReply) => FastifyReply,
    bodyLimit = MAX_BODY_BYTES,
  ): void {
    app.route({
      method,
      url,
      bodyLimit,
      handler: async (request, reply) => {
        if (!isJson(request.headers["content-type"])) return fail(reply, 415);
        const { id } = request.params as { id: string };
        if (!PLAN_ID.test(id)) return fail(reply, 404);
        const body = schema.safeParse(request.body);
        if (!body.success) return fail(reply, 400);
        return decide(id, body.data, reply);
      },
    });
  }

  decisionRoute(
    "PUT",
    "/api/plans/:id/tasks",
    editBody,
    (id, body, reply) => {
      const result = editPlan(db, id, body.revision, body.tasks, planning.agents.availableIds());
      return result.ok ? reply.send(toJson(db, result.plan)) : refuse(reply, result);
    },
    MAX_EDIT_BODY_BYTES,
  );

  decisionRoute("POST", "/api/plans/:id/approve", approveBody, (id, body, reply) => {
    const result = approvePlan(db, id, body.revision, planning.agents.availableIds());
    if (!result.ok) return refuse(reply, result);
    return reply.send({ ...toJson(db, result.plan), taskIds: result.taskIds });
  });

  decisionRoute("POST", "/api/plans/:id/reject", rejectBody, (id, body, reply) => {
    const result = rejectPlan(db, id, body.revision, body.reason);
    return result.ok ? reply.send(toJson(db, result.plan)) : refuse(reply, result);
  });
}
