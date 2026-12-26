// The team the user shaped for one project: which builders of the template were taken out, and which agents
// were added. An added agent is a builder like the others: it may change only the files of its own task,
// and its work goes through the same checks. Its name and job are the user's words, so in every prompt
// they are data.
import { z } from "zod";
import { removeHidden } from "../hidden-chars.ts";
import { holdsKey } from "../runner/redact.ts";
import { findTemplate, type Role } from "./templates.ts";

export type PlanTeam = {
  removedRoles: string[]; // ids of the template's builders
  // `isAuto`: created by the Lead with the plan, and not by the user.
  addedRoles: { name: string; description: string; isAuto?: boolean }[];
  // The Lead may create more agents that suit the goal. A plan shows them before the user starts it.
  autoAgents?: boolean | undefined;
};

// The window that makes a team has the same limits (web/src/tessera/team/team.ts).
export const MAX_AGENTS = 12; // with the Lead and the Reviewer, who are always there
const MAX_AUTO_AGENTS = 3;
const MAX_NAME = 40;
const MAX_JOB = 300;

const words = (min: number, max: number) =>
  z
    .string()
    .trim()
    .min(min)
    .max(max)
    .refine((text) => removeHidden(text, "") === text && !/[\r\n\t]/.test(text), "one line of plain text");

// The same for an agent of the user and for one the Lead creates.
export const newAgentSchema = z.strictObject({
  name: words(1, MAX_NAME).refine((name) => /\p{L}/u.test(name), "a name needs a letter"),
  description: words(10, MAX_JOB),
});
export type NewAgent = z.infer<typeof newAgentSchema>;

const teamSchema = z.strictObject({
  removedRoles: z.array(z.string().max(50)).max(MAX_AGENTS),
  addedRoles: z.array(newAgentSchema).max(MAX_AGENTS),
  autoAgents: z.boolean().optional(),
});

// What the Lead may add to a team: the role ids of new agents, in order, and the names that are taken.
export type NewAgentRules = { ids: string[]; taken: string[] };

// `builders`: everyone in the team who builds. Undefined: the user did not ask for it, or the team is full.
export function newAgentRules(
  team: PlanTeam | null,
  builders: { name: string }[],
): NewAgentRules | undefined {
  if (!team?.autoAgents) return undefined;
  const room = Math.min(MAX_AUTO_AGENTS, MAX_AGENTS - 2 - builders.length);
  if (room <= 0) return undefined;
  const ids = Array.from({ length: room }, (_, i) => addedRoleId(team.addedRoles.length + i));
  return { ids, taken: ["Lead", "Reviewer", ...builders.map(({ name }) => name)] };
}

// Ids no template uses.
export const addedRoleId = (index: number) => `added-${index + 1}`;

export function addedRole(team: PlanTeam | null, roleId: string | null): Role | null {
  const index = team?.addedRoles.findIndex((_, i) => addedRoleId(i) === roleId) ?? -1;
  const added = team?.addedRoles.at(index);
  if (index === -1 || added === undefined) return null;
  return {
    id: addedRoleId(index),
    ...added,
    model: "sonnet",
    cli: "claude",
    permissions: "edit",
    allowedFiles: ["**"],
    skills: [], // findBuildRole fills them in
    isAdded: true,
  };
}

export type TeamCheck = { ok: true; team: PlanTeam } | { ok: false; reason: string };

// `builders`: the ids of the template's own builders.
export function checkTeam(templateId: string, builders: string[], value: unknown): TeamCheck {
  const refuse = (reason: string): TeamCheck => ({ ok: false, reason });
  if (findTemplate(templateId)?.kind !== "build") return refuse("this template has no team");
  const parsed = teamSchema.safeParse(value);
  if (!parsed.success) return refuse("the team is not valid");
  const team = parsed.data;
  const { removedRoles, addedRoles } = team;
  if (
    new Set(removedRoles).size !== removedRoles.length ||
    !removedRoles.every((id) => builders.includes(id))
  )
    return refuse("the team leaves out an agent that this template does not have");
  const names = addedRoles.map(({ name }) => name.toLowerCase());
  if (new Set(names).size !== names.length) return refuse("two added agents have the same name");
  const count = builders.length - removedRoles.length + addedRoles.length;
  if (count === 0) return refuse("the team needs at least one agent that builds");
  if (count + 2 > MAX_AGENTS) return refuse(`a team has at most ${MAX_AGENTS} agents`);
  if (addedRoles.some(({ name, description }) => holdsKey(name) || holdsKey(description)))
    return refuse("the team holds something that looks like a real key or password; take it out first");
  return { ok: true, team };
}
