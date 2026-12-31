// Checks that a template is safe to use: every role is complete, and no two roles
// that can edit are allowed to touch the same files.
import { filesOverlap } from "../plan/files-overlap.ts";
import { pathProblem } from "../plan/validate-plan.ts";
import { listSkills, MAX_SKILLS_PER_ROLE } from "./skills.ts";
import { ROLE_CLIS, ROLE_MODELS, ROLE_PERMISSIONS, type Role, type Template } from "./templates.ts";

const isOneOf = (allowed: readonly string[], value: unknown) => allowed.includes(value as string);

function roleProblems(role: Role): string[] {
  const problems: string[] = [];
  const say = (text: string) => problems.push(`role "${role.id}": ${text}`);
  if (!role.description?.trim()) say("needs a description");
  if (!isOneOf(ROLE_MODELS, role.model)) say(`needs a model (${ROLE_MODELS.join(", ")})`);
  if (!isOneOf(ROLE_CLIS, role.cli)) say(`needs a cli (${ROLE_CLIS.join(", ")})`);
  if (!isOneOf(ROLE_PERMISSIONS, role.permissions)) {
    say(`needs permissions (${ROLE_PERMISSIONS.join(" or ")})`);
  }
  if (!Array.isArray(role.allowedFiles) || role.allowedFiles.length === 0) {
    say("needs at least one allowed file");
  } else {
    // Same spelling rules as a plan's files: the overlap check below is only right for those.
    for (const path of role.allowedFiles) {
      const problem = path === "" ? "must not be empty" : pathProblem(path);
      if (problem) say(`allowed file "${path}" ${problem}`);
    }
  }
  return problems;
}

function skillProblems(role: Role): string[] {
  const { skills } = role;
  if (!Array.isArray(skills) || skills.length < 1 || skills.length > MAX_SKILLS_PER_ROLE) {
    return [`role "${role.id}": needs 1 to ${MAX_SKILLS_PER_ROLE} skills`];
  }
  const problems: string[] = [];
  if (new Set(skills).size !== skills.length) problems.push(`role "${role.id}": skills must be unique`);
  const known = listSkills();
  for (const id of skills) {
    if (!known.includes(id)) problems.push(`role "${role.id}": unknown skill "${id}"`);
  }
  return problems;
}

function overlapProblems(roles: Role[]): string[] {
  const editors = roles.filter((role) => role.permissions === "edit");
  const problems: string[] = [];
  for (const [i, first] of editors.entries()) {
    for (const second of editors.slice(i + 1)) {
      const clash = first.allowedFiles?.some((a) => second.allowedFiles?.some((b) => filesOverlap(a, b)));
      if (clash) problems.push(`roles "${first.id}" and "${second.id}" may both edit the same files`);
    }
  }
  return problems;
}

// Returns every problem found; an empty list means the template is valid.
export function validateTemplate(template: Template): string[] {
  const { id, kind, roles } = template;
  if (roles.length === 0) return ["a template needs at least one role"];

  const problems = [...roles.flatMap(roleProblems), ...roles.flatMap(skillProblems)];
  if (new Set(roles.map((role) => role.id)).size !== roles.length) problems.push("role ids must be unique");
  problems.push(...overlapProblems(roles));

  if (id === "custom" && roles.some((role) => role.permissions !== "read-only")) {
    problems.push("every role in the custom template must be read-only");
  }
  if (kind === "chat" && roles.some((role) => role.permissions === "edit")) {
    problems.push("a chat template must not have roles that can edit");
  }
  return problems;
}
