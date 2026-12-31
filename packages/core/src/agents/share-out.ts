// Spreads the steps of a plan over the AI tools the user has connected, so that agents of different companies
// work side by side. The Lead does this first; this only helps a tool that would stand idle, and only with a
// step that fits it (size-table.ts). The user sees who does what before anything starts.
import { SIZE_TABLE, type Size } from "./size-table.ts";

type Step = { id: string; dependencies: string[]; assigned_agent: string; size?: Size };
export type Worker = { id: string; tool: string };

// The ids of all steps that have to be done before this one, also through others.
function allBefore(step: Step, steps: Step[]): Set<string> {
  const found = new Set(step.dependencies);
  // A set takes in what is added while it is walked through.
  for (const id of found) {
    for (const next of steps.find((other) => other.id === id)?.dependencies ?? []) found.add(next);
  }
  return found;
}

// Gives the new agent of every step that gets another one.
export function shareOut(steps: Step[], workers: Worker[]): Map<string, string> {
  const changes = new Map<string, string>();
  const before = new Map(steps.map((step) => [step.id, allBefore(step, steps)]));
  const toolOf = (agent: string) => workers.find(({ id }) => id === agent)?.tool;
  const agentOf = (step: Step) => changes.get(step.id) ?? step.assigned_agent;
  const canMeet = (a: Step, b: Step) =>
    a.id !== b.id && !before.get(a.id)!.has(b.id) && !before.get(b.id)!.has(a.id);

  // From the last one: the Lead usually puts what matters most first.
  for (const step of steps.toReversed()) {
    if (step.size === undefined) continue;
    const busy = steps.filter((other) => canMeet(step, other)).map((other) => toolOf(agentOf(other)));
    // Its own tool has something else to do at the same time, so nothing is taken from it.
    if (!busy.includes(toolOf(step.assigned_agent))) continue;
    const { fits } = SIZE_TABLE[step.size];
    const idle = fits.find((id) => toolOf(id) !== undefined && !busy.includes(toolOf(id)));
    if (idle !== undefined) changes.set(step.id, idle);
  }
  return changes;
}
