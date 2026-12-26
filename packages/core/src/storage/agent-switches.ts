// The user's on/off choices for agents and whole tools, kept in the event log: the newest one for each
// id counts.
import type { Database } from "./db.ts";
import { payloadOrEmpty, saveEvent } from "./events.ts";

// `model`: the one the user agreed to, for a tool that needs a yes first. It stays known while the tool
// is off, so that switching it on again does not ask anew.
export type SavedChoice = { on: boolean; model: string | null };

export function saveAgentSwitch(db: Database, agentId: string, on: boolean): void {
  saveEvent(db, { type: "agent_switched", payload: { agentId, on } });
}

// The user read what this tool means, chose this model and said yes.
export function saveAgreedSwitch(db: Database, agentId: string, model: string): void {
  saveEvent(db, { type: "agent_switched", payload: { agentId, on: true, model } });
}

// Read once at startup, so it needs no index.
export function savedChoices(db: Database): Map<string, SavedChoice> {
  const rows = db.prepare("SELECT payload FROM events WHERE type = 'agent_switched' ORDER BY id").iterate();
  const choices = new Map<string, SavedChoice>();
  for (const row of rows) {
    const { agentId, on, model } = payloadOrEmpty(row.payload);
    if (typeof agentId !== "string" || typeof on !== "boolean") continue;
    const earlier = choices.get(agentId)?.model ?? null;
    choices.set(agentId, { on, model: typeof model === "string" ? model : earlier });
  }
  return choices;
}
