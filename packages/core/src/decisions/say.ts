// The shapes that the files with the sentences share (steps.ts, plans.ts, settings.ts).
import type { PlanNamed, StepNamed } from "../storage/decisions.ts";
import type { EventType, StoredEvent } from "../storage/events.ts";

// "checks": the project's own checks, and the plain rules of the app that look at finished work.
export type Decider = "lead" | "you" | "app" | "reviewer" | "checks";

// Who got a step of a plan, and why that one.
export type PlannedStep = { title: string; agent: string; why: string | null };

// `why`: null when the log does not say.
export type Said = { who: Decider; what: string; why?: string | null; steps?: PlannedStep[] };

// What else the log and the tables know. Only asked when a sentence needs it.
export type Look = {
  step: (taskId: string) => StepNamed | null;
  plan: (planId: string) => PlanNamed | null;
  chat: (planId: string) => string | null;
  before: (event: StoredEvent, types: EventType[]) => StoredEvent | null; // for the same task
  after: (event: StoredEvent, count: number) => StoredEvent[]; // the same
};

export type Told = {
  event: StoredEvent;
  payload: Record<string, unknown>;
  // The step or the plan it is about, as it stands in a sentence: “The menu page”, or "a step".
  name: string;
  plan: PlanNamed | null;
  look: Look;
};

// Null: this event is no decision, or too little of it is known.
export type Say = (told: Told) => Said | null;

export const you = (what: string, why: string | null = null): Said => ({ who: "you", what, why });
