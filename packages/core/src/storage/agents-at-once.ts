// How many agents may work at the same time: a number the user chose, or "auto", where the app works it
// out (run/agent-count.ts).
import type { Database } from "./db.ts";
import { payloadOrEmpty, saveEvent } from "./events.ts";

export const MOST_AGENTS = 8;
export type AgentsSetting = "auto" | number;

export const isAgentsSetting = (value: unknown): value is AgentsSetting =>
  value === "auto" || (Number.isInteger(value) && Number(value) >= 1 && Number(value) <= MOST_AGENTS);

// Null: never chosen, or saved broken. Reads the whole log if it was never chosen, so ask only once.
export function savedAgentsSetting(db: Database): AgentsSetting | null {
  const row = db
    .prepare("SELECT payload FROM events WHERE type = 'agents_at_once_set' ORDER BY id DESC LIMIT 1")
    .get();
  const { agents } = payloadOrEmpty(row?.payload);
  return isAgentsSetting(agents) ? agents : null;
}

export function saveAgentsSetting(db: Database, agents: AgentsSetting): void {
  if (!isAgentsSetting(agents)) throw new Error("not a number of agents the app allows");
  saveEvent(db, { type: "agents_at_once_set", payload: { agents } });
}
