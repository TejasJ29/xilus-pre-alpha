// The routes that run tasks: start an approved plan (approving starts nothing), and stop, retry,
// cancel or check one task. A task blocked during its checks can be retried or checked again. Finished
// work is approved (it is then collected on the plan's branch, never on main) or sent back to its agent
// with a note. A finished plan is checked as a whole, and then brought into the project's main branch by
// the user's final OK, or dropped. A plan that is in main can be taken out again.
// What was paused because the user's allowance ran low goes on with one press on Continue.
// Registered on the same app, so the host, origin and token checks in server.ts already apply.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { MOST_AGENTS } from "../../core/src/storage/agents-at-once.ts";
import { APPROVAL_MODES } from "../../core/src/storage/approval-mode.ts";
import { TASK_STATUSES } from "../../core/src/storage/task-states.ts";
import type { TaskRunner } from "../../core/src/run/task-runner.ts";
import { PLAN_ID as UUID } from "./plan-routes.ts";

// There is nothing to choose, so the body is empty: no body at all, or {}.
const emptyBody = z.strictObject({}).nullish();
// A decision names the commit the user looked at: a full id, SHA-1 or SHA-256.
const commit = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);
const approveBody = z.strictObject({ commit }); // also for dropping a plan: the tip of its branch
const sendBackBody = z.strictObject({ commit, note: z.string() }); // the runner checks the note
// An empty note: only what the last check found, or why the task is blocked.
const fixPlanBody = z.strictObject({ commit, note: z.string() });
const fixTaskBody = z.strictObject({ note: z.string() });
const mergeBody = z.strictObject({ candidate: commit });
// `despiteFailure`: the user's second, separate word when the project's checks fail without the plan.
const undoBody = z.strictObject({ candidate: commit, despiteFailure: z.boolean().optional() });
const SMALL_BODY = 1024;
// The longest note is about 12 KiB if the client writes every character as a \uXXXX escape.
const NOTE_BODY = 16 * 1024;

// The id of what the secret scan found (`secrets.id` of the task).
const approvalBody = z.strictObject({ mode: z.enum(APPROVAL_MODES) });
const agentsBody = z.strictObject({
  agents: z.union([z.literal("auto"), z.int().min(1).max(MOST_AGENTS)]),
});
// `seen`: what was on the user's screen when they chose, so that a step that moved on is left alone.
const giveBody = z.strictObject({
  agent: z.string().max(40),
  seen: z.strictObject({
    agent: z.string().max(200).nullable(),
    status: z.enum(TASK_STATUSES),
    commit: commit.nullable(),
  }),
});
const allowBody = z.strictObject({ finding: z.int().positive() });
const autoPickBody = z.strictObject({ on: z.boolean() });

type TaskAction = "stop" | "retry" | "cancel" | "check" | "approve" | "sendBack";
type PlanAction = "check" | "stopCheck" | "merge" | "drop";
export type RunActions = Pick<TaskRunner, "start" | "reviewState" | "difference" | TaskAction> & {
  final: Pick<TaskRunner["final"], PlanAction> & {
    fix?: TaskRunner["final"]["fix"]; // without it there is no such route
    undo?: Pick<TaskRunner["final"]["undo"], "check" | "stopCheck" | "undo">; // without it: no such routes
  };
  fix?: TaskRunner["fix"]; // the same
  giveTo?: TaskRunner["giveTo"]; // the same
  allowSecrets?: TaskRunner["allowSecrets"]; // the same
  approvalMode?: TaskRunner["approvalMode"]; // without both of these the user approves every step
  setApprovalMode?: TaskRunner["setApprovalMode"];
  agentsAtOnce?: TaskRunner["agentsAtOnce"]; // without both of these there are no such routes
  setAgentsAtOnce?: TaskRunner["setAgentsAtOnce"];
  continueAll?: TaskRunner["continueAll"]; // without it there is no such route (tests of other things)
  goOn?: TaskRunner["goOn"]; // the same
  autoPick?: TaskRunner["autoPick"]; // without both of these there are no such routes
  setAutoPick?: TaskRunner["setAutoPick"];
};
type Refusable = { ok: true } | Extract<Awaited<ReturnType<RunActions["sendBack"]>>, { ok: false }>;

export function registerRunRoutes(
  app: FastifyInstance,
  runner: RunActions,
  fail: (reply: FastifyReply, status: number) => FastifyReply,
): void {
  // `pausedUntil` is only there when the user's allowance is the reason.
  const refuse = (reply: FastifyReply, { reason, pausedUntil }: { reason: string; pausedUntil?: string }) =>
    reply.code(409).send({ error: reason, pausedUntil });

  app.post("/api/plans/:id/start", { bodyLimit: 1024 }, async (request, reply) => {
    const { id } = request.params as { id: string };
    if (!UUID.test(id)) return fail(reply, 404);
    if (!emptyBody.safeParse(request.body).success) return fail(reply, 400);
    const result = runner.start(id);
    // 202: the builders have been started, not finished. Progress is in the plan and the events.
    if (result.ok)
      return reply.code(202).send({
        started: result.started,
        queued: result.queued,
        waitsFor: result.waitsFor,
        pausedUntil: result.pausedUntil,
      });
    if (result.kind === "not_found") return fail(reply, 404);
    return refuse(reply, result);
  });

  const { continueAll } = runner;
  if (continueAll) {
    // 202: started or queued, not finished. `goingOn`: task ids. `plans`: ids of the plans that are checked
    // again. `cannot`: {id, kind: "task" | "plan", reason}. 409 while the allowance is still low.
    app.post("/api/continue", { bodyLimit: SMALL_BODY }, async (request, reply) => {
      if (!emptyBody.safeParse(request.body).success) return fail(reply, 400);
      const result = continueAll();
      if (result.ok) {
        const { goingOn, plans, cannot } = result;
        return reply.code(202).send({ goingOn, plans, cannot });
      }
      return result.kind === "not_found" ? fail(reply, 404) : refuse(reply, result);
    });
  }

  // The actions on one task or one plan share their checks and their refusals.
  function actionRoute<B, T extends Refusable>(
    url: string,
    schema: z.ZodType<B>,
    act: (id: string, body: B) => T | Promise<T>,
    answer: (reply: FastifyReply, result: Extract<T, { ok: true }>) => FastifyReply,
    bodyLimit = SMALL_BODY,
  ): void {
    app.post(url, { bodyLimit }, async (request: FastifyRequest, reply) => {
      const { id } = request.params as { id: string };
      if (!UUID.test(id)) return fail(reply, 404);
      const body = schema.safeParse(request.body);
      if (!body.success) return fail(reply, 400);
      const result = await act(id, body.data);
      if (result.ok) return answer(reply, result as Extract<T, { ok: true }>);
      if (result.kind === "not_found") return fail(reply, 404);
      if (result.kind === "invalid") return reply.code(400).send({ error: result.reason });
      return refuse(reply, result);
    });
  }

  // "Pick the AI for each step automatically".
  const { autoPick, setAutoPick } = runner;
  if (autoPick && setAutoPick) {
    app.get("/api/auto-pick", async () => ({ on: autoPick() }));
    app.put("/api/auto-pick", { bodyLimit: 1024 }, async (request, reply) => {
      const body = autoPickBody.safeParse(request.body);
      if (!body.success) return fail(reply, 400);
      setAutoPick(body.data.on);
      return { on: autoPick() };
    });
  }

  // Who accepts finished tasks: the Lead ("auto") or the user ("manual"). Null: there is no choice here.
  app.get("/api/approval", async () => ({ mode: runner.approvalMode?.() ?? null }));
  app.put("/api/approval", { bodyLimit: 1024 }, async (request, reply) => {
    const body = approvalBody.safeParse(request.body);
    if (!body.success) return fail(reply, 400);
    const { approvalMode, setApprovalMode } = runner;
    if (!approvalMode || !setApprovalMode || approvalMode() === null) {
      return reply.code(409).send({ error: "every step waits for your approval in this app" });
    }
    setApprovalMode(body.data.mode);
    return { mode: approvalMode() };
  });

  // How many agents may work at the same time: "auto" or a number. The answer also says what "auto" comes
  // to now, and why.
  const { agentsAtOnce, setAgentsAtOnce } = runner;
  if (agentsAtOnce && setAgentsAtOnce) {
    app.get("/api/agents-at-once", async () => agentsAtOnce());
    app.put("/api/agents-at-once", { bodyLimit: SMALL_BODY }, async (request, reply) => {
      const body = agentsBody.safeParse(request.body);
      if (!body.success) return fail(reply, 400);
      setAgentsAtOnce(body.data.agents);
      return agentsAtOnce();
    });
  }

  const { final } = runner;
  // 202: the checks have been started, not finished. `final` in the plan shows how far they are.
  // 200: the plan's work is in the main branch already, so there was nothing to check.
  actionRoute("/api/plans/:id/check", emptyBody, final.check, (reply, { inMain }) =>
    reply.code(inMain ? 200 : 202).send({ checking: !inMain, inMain }),
  );
  actionRoute("/api/plans/:id/stop-check", emptyBody, final.stopCheck, (reply) =>
    reply.code(202).send({ stopping: true }),
  );
  // The final OK, for exactly the candidate on screen. This moves the project's main branch.
  actionRoute(
    "/api/plans/:id/merge",
    mergeBody,
    (id, body) => final.merge(id, body.candidate),
    (reply, { branch, candidate, mainBefore, leftover }) =>
      reply.send({ merged: true, branch, candidate, mainBefore, leftover }),
  );
  actionRoute(
    "/api/plans/:id/drop",
    approveBody,
    (id, body) => final.drop(id, body.commit),
    (reply, { branch, maybeInMain }) => reply.send({ dropped: true, branch, maybeInMain }),
  );

  const { fix, undo } = final;
  if (fix) {
    // 202: one more task was added to the plan and starts as soon as it can.
    actionRoute(
      "/api/plans/:id/fix",
      fixPlanBody,
      (id, body) => fix(id, body.commit, body.note),
      (reply, { taskId }) => reply.code(202).send({ taskId }),
      NOTE_BODY,
    );
  }
  if (undo) {
    // 202: the project's checks run on main without the plan; `final.undo` shows how far they are.
    // 200: the plan was taken out already, before the app was cut off.
    actionRoute("/api/plans/:id/undo/check", emptyBody, undo.check, (reply, { undone }) =>
      reply.code(undone ? 200 : 202).send({ checking: !undone, undone }),
    );
    actionRoute("/api/plans/:id/undo/stop-check", emptyBody, undo.stopCheck, (reply) =>
      reply.code(202).send({ stopping: true }),
    );
    // The OK, for exactly the candidate on screen. This moves the project's main branch.
    actionRoute(
      "/api/plans/:id/undo",
      undoBody,
      (id, body) => undo.undo(id, body.candidate, body.despiteFailure === true),
      (reply, { branch, candidate, mainBefore, leftover }) =>
        reply.send({ undone: true, branch, candidate, mainBefore, leftover }),
    );
  }

  // 202: the builder or the checks are being ended; the task turns 'blocked' once they are gone.
  actionRoute("/api/tasks/:id/stop", emptyBody, runner.stop, (reply) =>
    reply.code(202).send({ stopping: true }),
  );
  actionRoute("/api/tasks/:id/retry", emptyBody, runner.retry, (reply, { queued, waitsFor, pausedUntil }) =>
    reply.code(202).send({ queued, waitsFor, pausedUntil }),
  );
  const { fix: fixTask } = runner;
  if (fixTask) {
    actionRoute(
      "/api/tasks/:id/fix",
      fixTaskBody,
      (id, body) => fixTask(id, body.note),
      (reply, { queued, waitsFor, pausedUntil }) => reply.code(202).send({ queued, waitsFor, pausedUntil }),
      NOTE_BODY,
    );
  }
  const { giveTo } = runner;
  if (giveTo) {
    // The step gets another agent. 200: it had not begun. 202: it begins anew, as with Try again.
    actionRoute(
      "/api/tasks/:id/agent",
      giveBody,
      (id, body) => giveTo(id, body.agent, body.seen),
      (reply, result) => {
        if (!result.startsAnew) return reply.send({ startsAnew: false });
        const { startsAnew, queued, waitsFor, pausedUntil } = result;
        return reply.code(202).send({ startsAnew, queued, waitsFor, pausedUntil });
      },
    );
  }
  const { goOn } = runner;
  if (goOn) {
    // A step that was cut off because the app closed goes on in its folder. 202: started or queued.
    actionRoute("/api/tasks/:id/go-on", emptyBody, goOn, (reply) => reply.code(202).send({ goingOn: true }));
  }
  // 202: the checks have been started, not finished. The task's `review` in the plan shows how far they are.
  actionRoute("/api/tasks/:id/check", emptyBody, runner.check, (reply) =>
    reply.code(202).send({ checking: true }),
  );
  const { allowSecrets } = runner;
  if (allowSecrets) {
    // "Not a secret". 202: the work is committed as it is and then checked, as any other work.
    actionRoute(
      "/api/tasks/:id/not-secret",
      allowBody,
      (id, body) => allowSecrets(id, body.finding),
      (reply) => reply.code(202).send({ checking: true }),
    );
  }
  actionRoute("/api/tasks/:id/cancel", emptyBody, runner.cancel, (reply, { folderLeftBehind }) =>
    reply.send({ folderLeftBehind }),
  );
  actionRoute(
    "/api/tasks/:id/approve",
    approveBody,
    (id, body) => runner.approve(id, body.commit),
    (reply, { branch, mergeCommit, folderLeftBehind }) =>
      reply.send({ approved: true, collected: { branch, commit: mergeCommit }, folderLeftBehind }),
  );
  // What the user decides on: the text the reviewer got, for the commit that was handed in last. The
  // screen sends that commit with the decision. Not in the plan, which a screen asks for all the time.
  app.get("/api/tasks/:id/difference", async (request, reply) => {
    const { id } = request.params as { id: string };
    if (!UUID.test(id)) return fail(reply, 404);
    const result = runner.difference(id);
    if (!result.ok) {
      return result.kind === "not_found" ? fail(reply, 404) : reply.code(409).send({ error: result.reason });
    }
    const { commit, text, cutFiles, files, moreFiles } = result;
    return reply.send({ commit, text, cutFiles, files, moreFiles });
  });
  // 202: the agent works on it as soon as a place is free; then all checks run again.
  actionRoute(
    "/api/tasks/:id/send-back",
    sendBackBody,
    (id, body) => runner.sendBack(id, body.commit, body.note),
    (reply) => reply.code(202).send({ sentBack: true }),
    NOTE_BODY,
  );
}
