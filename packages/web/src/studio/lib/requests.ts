// What a button of the work screen does: a request to the server, a window, or a question first. The
// server refuses anything that does not fit the present state, so nothing is decided here.
import { sentence } from "./connections.ts";
import type { Reply } from "../../tessera/api.ts";
import type { Chat } from "../../tessera/chat.ts";
import { approvalText } from "../../tessera/plan-edit.ts";
import type { Plan, Run } from "../../tessera/runs.ts";

export type Request = { path: string; body?: unknown };
type Send = (path: string, body?: unknown) => Promise<Reply>;

// These open a window instead of sending something.
export const WINDOWS = [
  "open-work",
  "open-change",
  "open-messages",
  "open-final",
  "open-undo",
  "check-secret",
  "open-plan",
  "edit-plan",
  "give",
] as const;
export type WindowName = (typeof WINDOWS)[number];
export const isWindow = (op: string): op is WindowName => WINDOWS.some((name) => name === op);

// Asked first, because it cannot be taken back.
export const QUESTIONS = new Map([
  [
    "cancel",
    {
      title: "Cancel this step?",
      text: "It ends for good, and its working copy is removed. Steps that wait for it can never start.",
      yes: "Cancel this step",
      no: "Keep it",
    },
  ],
  [
    "drop-plan",
    {
      title: "Give up this work?",
      text: "None of it will go into your project. This cannot be taken back in the app.",
      yes: "Give up this work",
      no: "Keep it",
    },
  ],
  [
    "reject",
    {
      title: "Turn this plan down?",
      text: "Nothing is built from it. You can go on talking with the Lead and get another plan.",
      yes: "Turn it down",
      no: "Keep it",
    },
  ],
]);

// Null: this button makes no sense for the state on screen.
export function requestFor(op: string, run: Run, taskId: string | null): Request | null {
  const plan = `/api/plans/${run.id}`;
  const { final } = run.plan;
  switch (op) {
    case "start":
      return { path: `${plan}/start` };
    case "reject":
      return { path: `${plan}/reject`, body: { revision: run.plan.revision } };
    case "check-plan":
      return { path: `${plan}/check` };
    case "stop-check-plan":
      return { path: `${plan}/stop-check` };
    case "stop-undo":
      return { path: `${plan}/undo/stop-check` };
    case "fix-plan":
      return final?.planTip ? { path: `${plan}/fix`, body: { commit: final.planTip, note: "" } } : null;
    case "drop-plan":
      return final?.planTip ? { path: `${plan}/drop`, body: { commit: final.planTip } } : null;
  }
  if (taskId === null) return null;
  const task = `/api/tasks/${taskId}`;
  switch (op) {
    case "stop":
    case "retry":
    case "check":
    case "cancel":
      return { path: `${task}/${op}` };
    case "fix-task":
      return { path: `${task}/fix`, body: { note: "" } };
    default:
      return null;
  }
}

const refuse = (error: string): Reply => ({ ok: false, status: 409, error });

// Start: approves exactly the version on the screen, then lets the agents begin.
// Approved stays approved, also when starting fails, and the answer says so.
export async function startPlan(send: Send, plan: Plan): Promise<Reply> {
  const approved = await send(`/api/plans/${plan.id}/approve`, { revision: plan.revision });
  if (!approved.ok) return { ...approved, error: approvalText(approved, plan) };
  const started = await send(`/api/plans/${plan.id}/start`);
  if (started.ok) return started;
  const why = started.status === 0 ? "the app did not answer" : started.error;
  return refuse(`The plan is approved, but it did not start: ${why}. Press Start to try again.`);
}

// The user agreed to what the Lead wants corrected. Finished work goes back to its own agent; anything
// else is a new try, or one more step for the whole work.
export async function sendFix(send: Send, chat: Chat | null, run: Run | undefined, taskId: string | null) {
  const fix = chat?.turns.at(-1)?.answer?.fix;
  const task = run?.plan.liveTasks?.find(({ id }) => id === taskId);
  const tip = run?.plan.final?.planTip;
  const gone = refuse("There is nothing to fix here any more.");
  if (!fix || run === undefined) return gone;
  const { note } = fix;
  if (taskId === null) return tip ? send(`/api/plans/${run.id}/fix`, { commit: tip, note }) : gone;
  if (task === undefined) return gone;
  return task.status === "review"
    ? send(`/api/tasks/${taskId}/send-back`, { commit: task.submittedCommit, note })
    : send(`/api/tasks/${taskId}/fix`, { note });
}

// A few of the server's refusals are written for developers. Said plainly first, with its own words after.
const PLAIN: [RegExp, string][] = [
  [
    /assigned_agent: must be an agent that is available/,
    "An agent of this plan cannot work right now. Look at AI tools in the settings.",
  ],
  [
    /^the work could not be collected/,
    "It could not be added to the rest of the work. Another program may be using the project's git files. Try again in a moment.",
  ],
  [/^plan is invalid/, "The steps of this plan did not pass the app's own check."],
];
// The answer to a new try that cannot start yet: no place is free, or something else comes first.
export function isWaiting(data: unknown): boolean {
  const { queued, waitsFor } = (data ?? {}) as { queued?: unknown; waitsFor?: unknown };
  return queued === true || (typeof waitsFor === "string" && waitsFor !== "");
}

// Why there is no plan. A plan with mistakes is described field by field.
export const noPlanBecause = (error: string | null) =>
  /^(?:plan is invalid|tasks?\b|the answer is not)/.test(error ?? "")
    ? `The steps did not pass the app's own check, also on a second try. (${error})`
    : sentence(error ?? "No reason was given.");

export function plainRefusal(error: string): string {
  const plain = PLAIN.find(([pattern]) => pattern.test(error))?.[1];
  const own = error.trim().replace(/:$/, "");
  return plain === undefined ? sentence(error) : `${plain} (${own})`;
}
