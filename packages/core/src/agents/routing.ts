// Finds the best agents that can be used now for each kind of work in the routing table.
import type { WorkRoute } from "./routing-table.ts";

// `agentIds` is empty when neither choice is available.
export type WorkChoice = { work: string; description: string; agentIds: string[]; isFirstChoice: boolean };

export function chooseAgents(
  table: WorkRoute[],
  available: { id: string; adapterId: string }[],
): WorkChoice[] {
  const matching = (choice: string) =>
    available.filter((agent) => agent.id === choice || agent.adapterId === choice).map((agent) => agent.id);
  return table.map(({ work, description, firstChoice, backup }) => {
    const first = matching(firstChoice);
    const isFirstChoice = first.length > 0;
    return { work, description, agentIds: isFirstChoice ? first : matching(backup), isFirstChoice };
  });
}
