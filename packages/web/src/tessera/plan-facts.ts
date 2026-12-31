// "Who does this and what may it do?" for a step of a plan that has not started. Only what the code really
// holds an agent to; where each fact is enforced is named beside it. No drawing here.
import { filesOverlap } from "../../../core/src/plan/files-overlap.ts";
import { companyBehind } from "./connectors.ts";
import { agentOf, type Plan, type PlanTask } from "./runs.ts";

// GET /api/plans/:id/choices
export type AgentForStep = {
  id: string;
  name: string;
  tool: string;
  model: string;
  bestFor: string;
  preferredFor: string[];
};
export type PlanChoices = {
  agents: AgentForStep[];
  unavailable: { id: string; name: string; reason: string }[];
  roles: {
    id: string;
    name: string;
    description: string;
    isAdded: boolean;
    skills: string[];
    usualFiles?: string[];
  }[];
  maxSkills: number;
  minutes: number;
  readers: { lead: string; reviewer: string };
};

export type Fact = { label: string; text: string; items?: string[] };

const isClaude = (agentId: string) => agentOf(agentId).agent === "Claude";

// OpenCode names its models "company/model", and "opencode/..." is its own service. Codex only has OpenAI's.
function whoSeesCode({ id, tool, model }: AgentForStep): string {
  if (agentOf(id).agent === "Codex") return companyBehind(tool, "OpenAI", false);
  const [company = ""] = model.split("/", 1);
  return companyBehind(tool, company, company.toLowerCase() === tool.toLowerCase());
}

// Null: its company is the one that has the Lead and the reviewer too.
export const codeGoesTo = (agent: AgentForStep): string | null =>
  isClaude(agent.id)
    ? null
    : `Goes to another company: ${agent.tool} sends the files it works on to ${whoSeesCode(agent)}.`;

// What an agent is good for, in the words of the who-gets-what table.
export function goodFor({ bestFor, preferredFor }: AgentForStep): string {
  const more = preferredFor.length === 0 ? "" : ` The usual pick for ${preferredFor.join(", ")}.`;
  return `Good for ${bestFor}.${more}`;
}

export type AgentOption = { id: string; name: string; text: string; isOff: boolean };

// All that can be picked now, and the one the step has, also when that one cannot be used any more.
export function agentOptions(choices: PlanChoices, current: string): AgentOption[] {
  const usable = choices.agents.map((agent) => ({
    ...{ id: agent.id, name: agent.name, isOff: false },
    text: isClaude(agent.id)
      ? goodFor(agent)
      : `${goodFor(agent)} Your project's code goes to another company: ${whoSeesCode(agent)}.`,
  }));
  if (usable.some(({ id }) => id === current)) return usable;
  const gone = choices.unavailable.find(({ id }) => id === current);
  const why = gone === undefined ? "Not connected any more." : `Cannot be used now: ${gone.reason}.`;
  return [
    { id: current, name: gone?.name ?? current, text: `${why} Pick another one.`, isOff: true },
    ...usable,
  ];
}

export function agentName(choices: PlanChoices | null, id: string): string {
  const known = [...(choices?.agents ?? []), ...(choices?.unavailable ?? [])];
  return known.find((agent) => agent.id === id)?.name ?? id;
}

function skillsText({ skills, isAdded }: PlanChoices["roles"][number], max: number): Fact {
  const label = "Skills";
  if (skills.length === 0) return { label, text: "None. It gets only the text of this step." };
  // The same limits as builder-skills.ts: an added agent gets none by default.
  if (isAdded)
    return { label, text: `Up to ${max} short guides, if some fit. They are picked right before it starts.` };
  const some =
    skills.length > max ? `Up to ${max} short guides, picked right before it starts, from` : "Short guides";
  return { label, text: `${some}: ${skills.join(", ")}.` };
}

// The name and the model as they are: a model's name is an id, and some differ only in capital letters.
function agentText(agent: AgentForStep): string {
  const { name, tool, model } = agent;
  const what = name === tool ? `${name}, with` : `${name}. It runs in ${tool}, with`;
  return `${what} the model ${model}. ${goodFor(agent)}`;
}

// How the app knows that an agent had no other tools: Claude Code says it after a run. Other tools are asked
// before it, and what they used is read afterwards (core/src/agents).
const limitsText = (agent: AgentForStep | undefined) =>
  agent === undefined || isClaude(agent.id)
    ? "Run commands or use the internet. After every run the app checks that it had only its file tools, or refuses the work."
    : `Run commands or look things up on the internet. Before every run ${agent.tool} has to show that it has only its file tools, or it does not start. If it used another one, the work is refused.`;

// Files that are usually another builder's work. Many projects have other folders than the templates guess,
// so a file that nobody usually has is not worth a word.
function foreignFiles(task: PlanTask, choices: PlanChoices): Fact[] {
  const own = choices.roles.find(({ id }) => id === task.role);
  if (own === undefined || !own.usualFiles?.length) return [];
  const isOf = (file: string, { usualFiles = [] }: PlanChoices["roles"][number]) =>
    usualFiles.some((usual) => filesOverlap(file, usual));
  const items = task.allowed_files.flatMap((file) => {
    if (isOf(file, own)) return [];
    const other = choices.roles.find((role) => role !== own && isOf(file, role));
    return other === undefined ? [] : [`${file} (${other.name})`];
  });
  if (items.length === 0) return [];
  const text = `Some of its files are usually another builder's work, not the ${own.name}'s. That is fine if you want it so:`;
  return [{ label: "Look at this", text, items }];
}

export function factsOf(task: PlanTask, choices: PlanChoices): Fact[] {
  const agent = choices.agents.find(({ id }) => id === task.assigned_agent);
  const gone = choices.unavailable.find(({ id }) => id === task.assigned_agent);
  const role = choices.roles.find(({ id }) => id === task.role);
  const { minutes, maxSkills } = choices;
  const company = agent === undefined ? null : codeGoesTo(agent);
  return [
    {
      label: "Agent",
      text: agent
        ? agentText(agent)
        : `${gone?.name ?? task.assigned_agent} cannot be used now${gone ? `: ${gone.reason}` : ""}. Pick another one with Change the steps.`,
    },
    ...(company === null ? [] : [{ label: "Your code", text: company }]),
    { label: "Why this one", text: task.assignment_reason },
    ...(role
      ? [{ label: "Role", text: `${role.name}. ${role.description}` }, skillsText(role, maxSkills)]
      : []),
    {
      label: "May change",
      // commit-work.ts looks at what git sees.
      text: "Only the files listed for this step. If it changes any other, all its work is refused. Files that your project ignores (.gitignore) are the exception: the app does not see changes there, and they never go into your project.",
    },
    ...foreignFiles(task, choices),
    { label: "May read", text: "Its own copy of your project, and nothing else on your computer." },
    { label: "Cannot", text: limitsText(agent) },
    {
      label: "Time",
      text: `Each run is stopped after ${minutes} minutes. If its work is sent back, that is a new run.`,
    },
  ];
}

// The others who take part, once for the whole plan.
export const othersOf = ({ readers }: PlanChoices): Fact[] => [
  {
    label: "Your project's checks",
    text: "The app runs your project's own check command on every finished step. That is an ordinary program on your computer, without the limits of an agent.",
  },
  {
    label: "Reviewer",
    text: `${readers.reviewer} reads every finished step. It can only read, and change nothing.`,
  },
  {
    label: "Lead",
    text: `${readers.lead} answers the agents' questions and looks at finished steps if you set approval to Auto. It can only read. The last OK into your project is always yours.`,
  },
];

// The company's tool in the name of a reader, such as "Codex (gpt-5.5)". Null: it is Claude.
const otherTool = (name: string) => (/^Claude\b/.test(name) ? null : name.replace(/ \(.*$/, ""));

// Beside the button that starts the plan. `readers`: once they are known.
export function startNote(
  tasks: Pick<PlanTask, "assigned_agent">[],
  readers?: PlanChoices["readers"],
): string {
  const ids = tasks.map((task) => task.assigned_agent).filter((id) => !isClaude(id));
  const builders = [...new Set(ids.map((id) => agentOf(id).agentLabel))];
  const lead = readers ? otherTool(readers.lead) : null;
  const reviewer = readers ? otherTool(readers.reviewer) : null;
  const all = [...new Set([...builders, ...[lead, reviewer].filter((name) => name !== null)])].join(" and ");
  if (all === "") return "Starting lets agents work, which uses your Claude allowance.";
  const who = [
    ...(builders.length > 0 ? [`the steps of ${builders.join(" and ")}`] : []),
    ...(lead === null ? [] : ["the Lead"]),
    ...(reviewer === null ? [] : ["the reviewer"]),
  ];
  const last = who.pop()!;
  const senders = who.length === 0 ? last : `${who.join(", ")} and ${last}`;
  const isOne = who.length === 0 && builders.length === 0;
  const isAll = tasks.length > 0 && ids.length === tasks.length && lead !== null && reviewer !== null;
  return `Starting lets agents work. ${senders.charAt(0).toUpperCase()}${senders.slice(1)} ${isOne ? "sends" : "send"} your project's code to another company, and any costs go through your own ${all} account.${isAll ? "" : " Everything else uses your Claude allowance."}`;
}

// The line under a step in the closed state.
export function whoLine(task: PlanTask, plan: Pick<Plan, "tasks">, choices: PlanChoices | null): string {
  const numbers = task.dependencies.map((id) => (plan.tasks ?? []).findIndex((t) => t.id === id) + 1);
  const after = numbers.length === 0 ? "" : ` · after step ${numbers.join(", ")}`;
  return `${agentName(choices, task.assigned_agent)}${after}`;
}
