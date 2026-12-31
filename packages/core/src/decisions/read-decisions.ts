// Reads the decision log page by page, newest first. The words are in decision.ts, the SQL in
// storage/decisions.ts.
import type { Database } from "../storage/db.ts";
import {
  chatsOfPlans,
  eventBefore,
  eventsAfter,
  listDecisionEvents,
  planNamed,
  stepNamed,
  type DecisionFilter,
} from "../storage/decisions.ts";
import { decisionOf, type Decision } from "./decision.ts";
import type { Look } from "./say.ts";

// What the user can ask for. "app": everything that is decided without a person and without the Lead, so also
// the checks and the reviewer.
export const DECIDERS = ["lead", "you", "app"] as const;
export type DeciderFilter = (typeof DECIDERS)[number];

export type DecisionQuery = DecisionFilter & { who?: DeciderFilter };
// `next`: ask with it as `before` to go on. Null: there is nothing older. A page can hold fewer decisions than
// asked for, even none, and still have a next one: see MAX_EVENTS.
// `newest`: the newest event that was looked at. Ask with it as `after` to get only what came later. Null: none.
export type DecisionPage = { decisions: Decision[]; next: number | null; newest: number | null };

const isBy = (who: DeciderFilter | undefined, decision: Decision) => {
  if (who === undefined) return true;
  return who === "app" ? !["lead", "you"].includes(decision.who) : decision.who === who;
};

const BATCH = 200;
// The server does nothing else while it reads, so one page never looks at more events than these.
const MAX_EVENTS = 2000;

function once<T>(read: (id: string) => T): (id: string) => T {
  const known = new Map<string, T>();
  return (id) => {
    if (!known.has(id)) known.set(id, read(id));
    return known.get(id)!;
  };
}

// Keeps in mind which chat asked for which plan: that never changes, and to find it all chats are read.
export function createDecisionReader(db: Database): (query: DecisionQuery) => DecisionPage {
  const chats = new Map<string, string>();
  let readUpTo = 0;
  function chatOf(planId: string): string | null {
    if (!chats.has(planId)) {
      const { newest, pairs } = chatsOfPlans(db, readUpTo);
      for (const [plan, chat] of pairs) chats.set(plan, chat);
      readUpTo = newest;
    }
    return chats.get(planId) ?? null;
  }

  return ({ who, limit, before, ...filter }) => {
    const look: Look = {
      step: once((id) => stepNamed(db, id)),
      plan: once((id) => planNamed(db, id)),
      chat: once(chatOf),
      before: (event, types) => eventBefore(db, event, types),
      after: (event, count) => eventsAfter(db, event, count),
    };
    const found: Decision[] = [];
    let newest: number | null = null;
    let last = before;
    for (let read = 0; read < MAX_EVENTS; read += BATCH) {
      const events = listDecisionEvents(db, { ...filter, before: last, limit: BATCH });
      newest ??= events[0]?.id ?? null;
      for (const event of events) {
        const decision = decisionOf(event, look);
        if (decision === null || !isBy(who, decision)) continue;
        // One more than asked for: so there is a next page.
        if (found.length === limit) return { decisions: found, next: found.at(-1)!.id, newest };
        found.push(decision);
      }
      if (events.length < BATCH) return { decisions: found, next: null, newest };
      last = events.at(-1)!.id;
    }
    return { decisions: found, next: last ?? null, newest };
  };
}
