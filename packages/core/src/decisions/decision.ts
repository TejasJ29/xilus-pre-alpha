// Turns one stored event into a decision a person can read: who decided what, when and why. Null for an event
// in which nobody decided anything, or of which too little was saved. It never throws on an old or a damaged
// event: what is not known is left out.
import type { EventType, StoredEvent } from "../storage/events.ts";
import type { PlanNamed } from "../storage/decisions.ts";
import { ABOUT_PLANS } from "./plans.ts";
import type { Decider, Look, PlannedStep, Say } from "./say.ts";
import { ABOUT_SETTINGS } from "./settings.ts";
import { ABOUT_STEPS } from "./steps.ts";
import { titleOf } from "./words.ts";

export type Decision = {
  id: number; // of the event, so also the order
  at: string;
  who: Decider;
  what: string; // a whole sentence
  why: string | null; // null: not known
  // "end": the finished work of a whole plan.
  about: "step" | "plan" | "end" | "settings";
  step: string | null; // names, as they stand in `what`
  plan: string | null;
  taskId: string | null;
  planId: string | null;
  chatId: string | null;
  steps: PlannedStep[]; // of a new plan: who got what
};

const SENTENCES = new Map<EventType, Say>([...ABOUT_STEPS, ...ABOUT_PLANS, ...ABOUT_SETTINGS]);

type About = Pick<Decision, "about" | "step" | "plan" | "taskId" | "planId"> & {
  name: string;
  found: PlanNamed | null;
};

const quote = (title: string | null, before: string, unknown: string) =>
  title === null ? unknown : `${before}“${title}”`;

function aboutPlan(planId: string | null, about: "plan" | "end", look: Look): About {
  const found = planId === null ? null : look.plan(planId);
  const plan = found === null ? null : titleOf(found.goal);
  return { about, planId, plan, taskId: null, step: null, name: quote(plan, "the plan ", "the plan"), found };
}

function aboutStep(taskId: string, look: Look): About {
  const found = look.step(taskId);
  const planId = found?.planId ?? null;
  const step = found === null ? null : titleOf(found.goal);
  const { plan } = aboutPlan(planId, "plan", look);
  return { about: "step", taskId, planId, step, plan, name: quote(step, "", "a step"), found: null };
}

const SETTINGS: About = {
  ...{ about: "settings", taskId: null, planId: null, step: null, plan: null },
  ...{ name: "", found: null },
};

// Which step or plan an event is about says its task id: that of a task, "plan:<id>", or none.
function aboutOf({ type, taskId, payload }: StoredEvent, look: Look): About | null {
  if (taskId?.startsWith("plan:")) return aboutPlan(taskId.slice("plan:".length), "end", look);
  // For example the answer of a chat, which has no decisions.
  if (taskId?.includes(":")) return null;
  if (taskId !== null) return aboutStep(taskId, look);
  if (!type.startsWith("plan_")) return SETTINGS;
  return aboutPlan(typeof payload.planId === "string" ? payload.planId : null, "plan", look);
}

export function decisionOf(event: StoredEvent, look: Look): Decision | null {
  const say = SENTENCES.get(event.type);
  const about = say === undefined ? null : aboutOf(event, look);
  if (say === undefined || about === null) return null;
  const { name, found, ...facts } = about;
  const said = say({ event, payload: event.payload, name, plan: found, look });
  if (said === null) return null;
  const { who, what, why = null, steps = [] } = said;
  const chatId = facts.planId === null ? null : look.chat(facts.planId);
  return { id: event.id, at: event.timestamp, who, what, why, ...facts, chatId, steps };
}
