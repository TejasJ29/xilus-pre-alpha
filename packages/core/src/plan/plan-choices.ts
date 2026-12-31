// For the screen where the user approves a plan: which agents a step can be given to, and what the ones who
// work on it may do. Only facts that the code holds an agent to. The words are the screen's.
//
// This decides nothing. Whether an agent may have a step is checked when a plan is changed and when it is
// approved (plan-decision.ts), with the same list of available agents.
import type { AgentRegistry } from "../agents/registry.ts";
import type { CrewView } from "../agents/crew.ts";
import { claudeAdapter } from "../agents/claude-adapter.ts";
import { REVIEW_MODEL } from "../review/run-review.ts";
import { BUILD_TIME_LIMIT_MS } from "../run/build-task.ts";
import type { Plan } from "../storage/plans.ts";
import { LEAD_MODEL } from "../team/ask-lead.ts";
import { findBuildRole, listBuildRoles } from "../templates/roles.ts";
import { loadSkill, MAX_SKILLS_PER_PROMPT } from "../templates/skills.ts";

export type AgentForStep = {
  id: string;
  name: string;
  tool: string; // the program it is, such as "Claude Code"
  model: string;
  bestFor: string;
  // Kinds of work for which the who-gets-what table names it and not every agent that can be used now.
  preferredFor: string[];
};

export type RoleInPlan = {
  id: string;
  name: string;
  description: string;
  isAdded: boolean; // the name and description are the user's or the lead's words
  usualFiles: string[]; // a guess about where its work lies; nothing holds an agent to it. Empty: not known
  skills: string[]; // names; at most `maxSkills` of them are picked when a step starts
};

export type PlanChoices = {
  agents: AgentForStep[];
  unavailable: { id: string; name: string; reason: string }[]; // a step may still have one of these
  roles: RoleInPlan[];
  maxSkills: number;
  minutes: number; // after that an agent is stopped
  // They only read. The Lead looks at finished steps when the user lets it, the reviewer at all of them.
  readers: { lead: string; reviewer: string };
};

export type ChoicesFrom = Pick<AgentRegistry, "list" | "offer" | "find">;

function agentsForSteps(agents: ChoicesFrom): AgentForStep[] {
  const offer = agents.offer();
  const isForAll = (ids: string[]) => ids.length === offer.agents.length;
  return offer.agents.flatMap(({ id, bestFor }) => {
    const found = agents.find(id);
    if (!found.ok) return [];
    const { adapter, agent } = found;
    const preferredFor = offer.choices
      .filter(({ agentIds }) => agentIds.includes(id) && !isForAll(agentIds))
      .map(({ description }) => description);
    return [{ id, name: agent.name, tool: adapter.name, model: agent.model, bestFor, preferredFor }];
  });
}

function skillNames(ids: string[]): string[] {
  return ids.flatMap((id) => {
    try {
      return [loadSkill(id).name];
    } catch {
      return []; // a step does not get a skill that cannot be read either
    }
  });
}

// Until the user chooses, the reviewer and the Lead are Claude, whichever agent builds.
const claudeName = (model: string) =>
  claudeAdapter.agents.find((agent) => agent.model === model)?.name ?? model;

export function planChoices(
  { template, team }: Pick<Plan, "template" | "team">,
  agents: ChoicesFrom,
  crew?: CrewView,
) {
  const lead = crew?.lead.isChosen ? crew.lead.name : claudeName(LEAD_MODEL);
  const choices: PlanChoices = {
    agents: agentsForSteps(agents),
    unavailable: agents
      .list()
      .flatMap(({ id, name, reason }) => (reason === null ? [] : [{ id, name, reason }])),
    roles: listBuildRoles(template, team).map(({ id, name, description, isAdded = false }) => {
      const role = findBuildRole(template, id, team);
      const usualFiles = isAdded ? [] : (role?.allowedFiles ?? []);
      return { id, name, description, isAdded, usualFiles, skills: skillNames(role?.skills ?? []) };
    }),
    maxSkills: MAX_SKILLS_PER_PROMPT,
    minutes: BUILD_TIME_LIMIT_MS / 60_000,
    readers: { lead, reviewer: crew?.reviewer.name ?? claudeName(REVIEW_MODEL) },
  };
  return choices;
}
