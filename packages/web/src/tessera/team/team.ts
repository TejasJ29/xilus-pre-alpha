// The rules of the team window: who is on a team, who may be removed, and what the user may add.
// No drawing here, so the rules can be tested without a browser. The server has to check everything
// again: this only gives quick, clear answers while the user is choosing.

export type TemplateRole = { id: string; name: string; description: string; permissions: string };
// What GET /api/templates sends (it holds more, which this window does not need).
export type TemplateInfo = {
  id: string;
  name: string;
  description: string;
  kind: string; // "chat" never builds anything
  roles: TemplateRole[];
};

export type Member = {
  key: string; // unique in the team
  roleId: string | null; // null for an agent the user added
  name: string;
  job: string;
  kind: "lead" | "reviewer" | "builder" | "added";
  isRemoved: boolean; // only builders of the template: they can be put back
};
// `autoAgents`: the Lead creates more agents that suit the project, when it makes the plan.
export type Team = { templateId: string; members: Member[]; nextKey: number; autoAgents: boolean };

export type TeamResult = {
  template: string;
  removedRoles: string[];
  addedRoles: { name: string; description: string }[];
  autoAgents: boolean;
};
export type Change = { ok: true; team: Team } | { ok: false; field: "name" | "job" | null; error: string };

export const MAX_AGENTS = 12; // with the Lead and the Reviewer; every agent makes the Lead's prompt longer
export const MAX_NAME = 40;
export const MIN_JOB = 10;
export const MAX_JOB = 300;

// The id the server uses when a template has no builders of its own (GENERAL_BUILDER in roles.ts).
const GENERAL_BUILDER = "builder";

export const LOCKED_REASONS = {
  lead: "Always on the team: it talks with you and plans the work.",
  reviewer: "Always on the team: it checks all work before you see it.",
};

// Names and jobs for people who do not write software, by the server's role id.
const PLAIN_ROLES = new Map([
  ["lead", { name: "Lead", job: "Talks with you and splits the project into tasks." }],
  ["reviewer", { name: "Reviewer", job: "Checks the finished work for mistakes." }],
  ["frontend", { name: "Front-end developer", job: "Builds the pages people see and click on." }],
  ["backend", { name: "Back-end developer", job: "Builds what happens behind the pages, like saving data." }],
  ["pipeline", { name: "Data engineer", job: "Loads your data and cleans it up." }],
  ["analyst", { name: "Data analyst", job: "Finds answers in the data and makes charts." }],
  ["app", { name: "App developer", job: "Builds the app's screens and how they work." }],
  [GENERAL_BUILDER, { name: "Builder", job: "Builds everything the project needs." }],
]);

function member(role: Pick<TemplateRole, "id" | "name" | "description">, kind: Member["kind"]): Member {
  // A role we have no words for yet still shows what the server says about it.
  const plain = PLAIN_ROLES.get(role.id) ?? { name: role.name, job: role.description };
  return { key: role.id, roleId: role.id, ...plain, kind, isRemoved: false };
}

export function createTeam(template: TemplateInfo): Team {
  const builders = template.roles
    .filter((role) => role.permissions === "edit")
    .map((role) => member(role, "builder"));
  if (builders.length === 0) {
    builders.push(member({ id: GENERAL_BUILDER, name: "", description: "" }, "builder"));
  }
  const members = [
    member({ id: "lead", name: "", description: "" }, "lead"),
    ...builders,
    member({ id: "reviewer", name: "", description: "" }, "reviewer"),
  ];
  return { templateId: template.id, members, nextKey: 1, autoAgents: false };
}

export const activeMembers = (team: Team) => team.members.filter((m) => !m.isRemoved);
export const removedMembers = (team: Team) => team.members.filter((m) => m.isRemoved);

const isBuilder = (m: Member) => m.kind === "builder" || m.kind === "added";
const refuse = (error: string, field: "name" | "job" | null = null): Change => ({ ok: false, field, error });
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
// Control and direction characters could make a name look like something else.
const HIDDEN = /[\p{Cc}\p{Cf}]/u;

export function addAgent(team: Team, rawName: string, rawJob: string): Change {
  const name = oneLine(rawName);
  const job = oneLine(rawJob);
  if (name === "") return refuse("Give the agent a name.", "name");
  if (!/\p{L}/u.test(name) || HIDDEN.test(name)) return refuse("Use a name made of normal letters.", "name");
  if (name.length > MAX_NAME) return refuse(`Keep the name under ${MAX_NAME + 1} characters.`, "name");
  const same = team.members.find((m) => m.name.toLowerCase() === name.toLowerCase());
  if (same?.isRemoved) return refuse(`You removed ${same.name}. Press "Put back" instead.`, "name");
  if (same) return refuse(`There is already an agent called ${same.name}.`, "name");
  if (job.length < MIN_JOB) return refuse("Say in a few words what this agent should do.", "job");
  if (HIDDEN.test(job)) return refuse("The description holds characters that cannot be shown.", "job");
  if (job.length > MAX_JOB) return refuse(`Keep the description under ${MAX_JOB + 1} characters.`, "job");
  if (activeMembers(team).length >= MAX_AGENTS) {
    return refuse(`A team has at most ${MAX_AGENTS} agents. Remove one first.`);
  }
  const added: Member = {
    ...{ key: `added-${team.nextKey}`, roleId: null, name, job },
    ...{ kind: "added", isRemoved: false },
  };
  // The Reviewer stays last, as it is the last one to see the work.
  const at = team.members.findIndex((m) => m.kind === "reviewer");
  return {
    ok: true,
    team: { ...team, members: team.members.toSpliced(at, 0, added), nextKey: team.nextKey + 1 },
  };
}

// Why this agent cannot be removed now, or null.
export function whyLocked(team: Team, m: Member): string | null {
  if (m.kind === "lead" || m.kind === "reviewer") return LOCKED_REASONS[m.kind];
  const builders = activeMembers(team).filter(isBuilder);
  return builders.length === 1 ? "The last one who builds. Add another agent before you remove it." : null;
}

export function removeAgent(team: Team, key: string): Change {
  const found = activeMembers(team).find((m) => m.key === key);
  if (found === undefined) return refuse("This agent is not on the team.");
  const locked = whyLocked(team, found);
  if (locked !== null) return refuse(locked);
  const members =
    found.kind === "added"
      ? team.members.filter((m) => m !== found)
      : team.members.map((m) => (m === found ? { ...m, isRemoved: true } : m));
  return { ok: true, team: { ...team, members } };
}

export function putBack(team: Team, key: string): Change {
  const found = removedMembers(team).find((m) => m.key === key);
  if (found === undefined) return refuse("This agent was not removed.");
  if (activeMembers(team).length >= MAX_AGENTS) {
    return refuse(`A team has at most ${MAX_AGENTS} agents. Remove one first.`);
  }
  const members = team.members.map((m) => (m === found ? { ...m, isRemoved: false } : m));
  return { ok: true, team: { ...team, members } };
}

export function setAutoAgents(team: Team, autoAgents: boolean): Change {
  if (autoAgents && activeMembers(team).length >= MAX_AGENTS) {
    return refuse(`A team has at most ${MAX_AGENTS} agents. Remove one first.`);
  }
  return { ok: true, team: { ...team, autoAgents } };
}

export function teamResult(team: Team): TeamResult {
  return {
    template: team.templateId,
    removedRoles: removedMembers(team).map((m) => m.key),
    addedRoles: team.members
      .filter((m) => m.kind === "added")
      .map(({ name, job }) => ({ name, description: job })),
    autoAgents: team.autoAgents,
  };
}
