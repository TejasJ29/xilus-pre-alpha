// The team as the user shaped it, for each template, so that it is there again the next time. Kept in the browser.
import { readSaved, writeSaved } from "../../studio/lib/saved.ts";
import {
  addAgent,
  createTeam,
  removeAgent,
  setAutoAgents,
  teamResult,
  type Change,
  type Team,
  type TemplateInfo,
} from "./team.ts";

const KEY = "tessera-teams";

export function isShaped(team: Team): boolean {
  const { removedRoles, addedRoles, autoAgents } = teamResult(team);
  return removedRoles.length > 0 || addedRoles.length > 0 || autoAgents;
}

function readAll(): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(readSaved(KEY) ?? "{}");
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

// Made again step by step, by the same rules as in the window. What does not fit any more is left out: the
// template can have changed since, and the browser's store can hold anything.
export function savedTeam(template: TemplateInfo): Team {
  const saved = new Map(Object.entries(readAll())).get(template.id);
  const { removedRoles, addedRoles, autoAgents } = (saved ?? {}) as Record<string, unknown>;
  let team = createTeam(template);
  const take = (change: Change) => {
    if (change.ok) team = change.team;
  };
  // The last builder cannot be taken out, and a full team takes no one more. So who can go goes first, and the
  // others as soon as someone new is there.
  const removeOld = () => {
    for (const id of listOf(removedRoles)) if (typeof id === "string") take(removeAgent(team, id));
  };
  if (autoAgents === true) take(setAutoAgents(team, true)); // a full team would refuse it
  removeOld();
  for (const added of listOf(addedRoles)) {
    const { name, description } = (added ?? {}) as Record<string, unknown>;
    if (typeof name === "string" && typeof description === "string") take(addAgent(team, name, description));
    removeOld();
  }
  return team;
}

// A team that is as the template has it needs no place.
export function saveTeam(team: Team): void {
  const rest = Object.entries(readAll()).filter(([id]) => id !== team.templateId);
  const { removedRoles, addedRoles, autoAgents } = teamResult(team);
  const own = isShaped(team) ? [[team.templateId, { removedRoles, addedRoles, autoAgents }]] : [];
  writeSaved(KEY, JSON.stringify(Object.fromEntries([...rest, ...own])));
}
