// What an agent is called in the page: in plain words, not by the server's id.
import type { PlanChoices } from "../../tessera/plan-facts.ts";
import { createTeam, type TemplateInfo } from "../../tessera/team/team.ts";

// `given`: the server's own name, for a role that is not in the template (an agent the user added).
export function roleName(
  role: string,
  given: string,
  templateId: string | null,
  templates: TemplateInfo[] | null,
): string {
  const template = templates?.find(({ id }) => id === templateId);
  const known = template && createTeam(template).members.find(({ roleId }) => roleId === role);
  return known?.name ?? (given === "builder" ? "Builder" : given);
}

// The same names in "Who does this and what may it do?" as beside the step itself.
export const withRoleNames = (
  choices: PlanChoices,
  templateId: string | null,
  templates: TemplateInfo[] | null,
): PlanChoices => ({
  ...choices,
  roles: choices.roles.map((role) => ({
    ...role,
    name: roleName(role.id, role.name, templateId, templates),
  })),
});
