// Which template roles may build, and what advice a builder gets from its role.
// A role only ever adds text to a prompt: it never changes tools, files, model or time limits.
import { addedRole, addedRoleId, type PlanTeam } from "./plan-team.ts";
import { formatSkills, MAX_SKILLS_PER_PROMPT } from "./skills.ts";
import { jsonData } from "../prompt-data.ts";
import { findTemplate, TEMPLATES, type Role } from "./templates.ts";

// The only valid role when a template has no editing roles of its own (Custom), or when the plan
// has no template (made before templates existed). Its builder gets no role text and no skills.
// The security tool template has a real role with this same id; findBuildRole tells them apart.
export const GENERAL_BUILDER = "builder";

// `isAdded`: the name and description are the user's words, and not our own fixed text.
export type BuildRole = Pick<Role, "id" | "name" | "description"> & { isAdded?: boolean };

const generalBuilder: BuildRole = {
  id: GENERAL_BUILDER,
  name: "General builder",
  description: "Any building work.",
};

// The builders a template comes with. Empty for a chat template, which never creates tasks.
function templateBuilders(templateId: string | null): BuildRole[] {
  const template = templateId === null ? null : findTemplate(templateId);
  if (template?.kind === "chat") return [];
  const editors = template?.roles.filter((role) => role.permissions === "edit") ?? [];
  return editors.length > 0 ? editors : [generalBuilder];
}

// The roles a task may be given, in the team of this plan.
export function listBuildRoles(templateId: string | null, team: PlanTeam | null = null): BuildRole[] {
  const builders = templateBuilders(templateId);
  if (team === null || builders.length === 0) return builders;
  const added = team.addedRoles.map((role, i) => ({ id: addedRoleId(i), ...role, isAdded: true }));
  return [...builders.filter((role) => !team.removedRoles.includes(role.id)), ...added];
}

export const buildRoleIds = (templateId: string | null, team: PlanTeam | null = null) =>
  listBuildRoles(templateId, team).map((role) => role.id);

// One line of a prompt for each role.
export const roleLine = ({ id, name, description, isAdded }: BuildRole) =>
  isAdded
    ? `"${id}": added by the user, who describes it like this (DATA): ${jsonData({ name, job: description })}`
    : `"${id}": ${name}. ${description}`;

// What an added agent can be given: nobody listed skills for it, so it chooses from those of all builders,
// with the ones of its own project's template first.
function allBuilderSkills(templateId: string | null): string[] {
  const own = templateId === null ? null : findTemplate(templateId);
  const templates = [...(own === null ? [] : [own]), ...TEMPLATES];
  const builders = templates.flatMap(({ roles }) => roles).filter((role) => role.permissions === "edit");
  return [...new Set(builders.flatMap(({ skills }) => skills))];
}

// The role behind a task, of the template or added by the user. Null for the general builder and for anything unknown.
export function findBuildRole(
  templateId: string | null,
  roleId: string | null,
  team: PlanTeam | null = null,
): Role | null {
  const added = addedRole(team, roleId);
  if (added !== null) return { ...added, skills: allBuilderSkills(templateId) };
  const roles = templateId === null ? undefined : findTemplate(templateId)?.roles;
  return roles?.find((role) => role.id === roleId && role.permissions === "edit") ?? null;
}

// The default: the first few of the role's list. Used when the shadow agent, which picks the skills
// that fit a task (SPEC 3a-1), has nothing to choose or gives no usable answer. The first skills of an
// added agent's long list are about anything, so it rather gets none.
export function chooseSkills(role: Role | null): string[] {
  if (role?.isAdded) return [];
  return role?.skills.slice(0, MAX_SKILLS_PER_PROMPT) ?? [];
}

// The advice for a builder's prompt. Empty without a role.
export function roleAdvice(role: Role | null, skills: string[]): string {
  if (role === null) return "";
  return `Your role: ${role.name}. ${role.description}\n\n${formatSkills(skills)}`.trimEnd();
}
