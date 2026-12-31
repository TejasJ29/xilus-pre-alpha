// What was decided about a whole plan, in words: at its start, and at its end.
import type { EventType } from "../storage/events.ts";
import type { PlanNamed } from "../storage/decisions.ts";
import { you, type PlannedStep, type Said, type Say } from "./say.ts";
import { agentName, asSentence, endOfOutput, findingsOf, reasonOf, titleOf } from "./words.ts";

const countOf = (count: unknown) =>
  typeof count === "number" ? ` with ${count} ${count === 1 ? "step" : "steps"}` : "";

// A plan only keeps its newest version. So who got which step is known for the event that made that version,
// and for no other.
function stepsOf(plan: PlanNamed | null, revision: unknown): PlannedStep[] {
  if (plan === null || plan.revision !== revision) return [];
  return plan.steps.map(({ goal, assigned_agent, assignment_reason }) => ({
    title: (typeof goal === "string" ? titleOf(goal) : null) ?? "A step",
    agent: agentName(assigned_agent),
    why: reasonOf(assignment_reason),
  }));
}

const proposed: Say = ({ payload, name, plan }) => ({
  who: "lead",
  what: `The Lead made ${name}${countOf(payload.taskCount)}`,
  steps: stepsOf(plan, 1),
});

const edited: Say = ({ payload, name, plan }) => ({
  ...you(`You changed ${name}`),
  steps: stepsOf(plan, payload.revision),
});

// replaceOlderPlans in chat/lead-chat-store.ts turns a plan down with these words.
const REPLACED = "replaced by a newer one in the chat";

const turnedDown: Say = ({ payload: { reason }, name }) =>
  reason === REPLACED
    ? { who: "app", what: `The app put ${name} aside`, why: "There is a newer one in the same chat." }
    : you(`You turned down ${name}`, reasonOf(reason));

// The rest of such a reason says how to merge with git, which stands where the user can do something about it.
const DOES_NOT_FIT = /^the plan (does not fit on [^:;]+: [^;]+)/;

const lastCheck: Say = ({ payload: { reason, from, findings }, name }) => {
  const what = `refused the finished work of ${name}`;
  if (from === "checks") return { who: "checks", what: `The checks ${what}`, why: endOfOutput(findings) };
  if (from === "reviewer")
    return { who: "reviewer", what: `The reviewer ${what}`, why: findingsOf(findings) };
  const said = String(reason);
  if (said.startsWith("the user stopped")) return you(`You stopped the last check of ${name}`);
  const problem = DOES_NOT_FIT.exec(said)?.[1];
  if (problem === undefined) return null; // the checks could not run: nobody has decided anything
  return { who: "app", what: `The app held ${name} back`, why: reasonOf(asSentence(`It ${problem}`)) };
};

const merged: Say = ({ payload, name }) =>
  you(`You brought ${name} into your project${payload.byHand === true ? " yourself, with git" : ""}`);

const undone: Say = ({ event, payload: { candidate, mainBefore }, name, look }) => {
  const isByHand = typeof candidate === "string" && candidate === mainBefore;
  const what = `You took ${name} out of your project again${isByHand ? ", with git" : ""}`;
  if (isByHand) return you(what);
  const started = look.before(event, ["plan_undo_started"]);
  return you(
    started?.payload.despiteFailure === true ? `${what}, although the checks failed without it` : what,
  );
};

const undoChecked = ({ payload: { result, findings }, name }: Parameters<Say>[0]): Said | null =>
  result === "failed"
    ? { who: "checks", what: `The checks refused your project without ${name}`, why: endOfOutput(findings) }
    : null;

export const ABOUT_PLANS: [EventType, Say][] = [
  ["plan_proposed", proposed],
  ["plan_edited", edited],
  ["plan_approved", ({ name }) => you(`You approved ${name}`)],
  ["plan_rejected", turnedDown],
  [
    "check_added",
    ({ name }) => ({ who: "app", what: `The app added a check to ${name}`, why: "The project had none." }),
  ],
  ["plan_check_failed", lastCheck],
  ["plan_merged", merged],
  ["plan_dropped", ({ name }) => you(`You dropped ${name}`)],
  ["plan_undo_checked", undoChecked],
  ["plan_undone", undone],
];
