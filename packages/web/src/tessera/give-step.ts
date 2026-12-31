// The window in which the user gives a step of a running plan to another agent, for both pages. The server
// decides if it is possible (run/task-runner.ts giveTo); this only says what will happen. No drawing here.
import { agentOptions, codeGoesTo, type AgentOption, type PlanChoices } from "./plan-facts.ts";
import { agentOf, asSentence, GIVE_LABEL, type AgentChange, type LiveTask } from "./runs.ts";

export { GIVE_LABEL };

export type GiveView = {
  now: string; // who has it
  why: string | null; // that agent cannot be used
  happens: string;
  options: AgentOption[]; // empty: there is no other one
  company: string | null; // the code goes to another one than now
  button: string | null; // null: nobody is picked yet
};

const labelOf = (id: string | null | undefined) => agentOf(id ?? undefined).agentLabel;

const STAYS = "What it has to do, its files and when it is done stay as you approved them.";

// Null: this step can get another agent now. Else what the user has to do first.
export function giveFirst(task: LiveTask): string | null {
  switch (task.status) {
    case "todo":
    case "blocked":
      return null;
    case "done":
      return "This step is done, so it needs no other agent.";
    case "cancelled":
      return "This step was cancelled.";
    case "review":
      if (task.review === "approved") {
        return "This step is approved already. It only has to be added to the rest of the work.";
      }
      return task.review === "waiting_for_approval" || task.review === "needs_check" ? null : STOP_FIRST;
    default:
      return STOP_FIRST;
  }
}

const STOP_FIRST = "Somebody works on this step now. Stop it first, then you can give it to another agent.";

// For the place where the agent of a step is named: how one gets to the button.
export const stopFirst = (task: LiveTask): string | null =>
  giveFirst(task) === STOP_FIRST ? "Want another agent? Stop the step first." : null;

function whatHappens({ status }: LiveTask): string {
  if (status === "todo") return `This step has not begun, so no work is lost. ${STAYS}`;
  const work = status === "review" ? "The finished work" : "What was done so far";
  return `The new agent starts from the beginning, in a folder of its own. It is told what went wrong before. ${work} is kept, but not used, and every check is done anew. ${STAYS}`;
}

export function giveView(task: LiveTask, choices: PlanChoices, picked: string | null): GiveView {
  const current = task.assignedAgent ?? "";
  const agent = choices.agents.find(({ id }) => id === picked && id !== current);
  const company = agent === undefined ? null : codeGoesTo(agent);
  return {
    now: labelOf(task.assignedAgent),
    why: task.agentProblem ? asSentence(task.agentProblem) : null,
    happens: whatHappens(task),
    options: agentOptions(choices, current).filter(({ id }) => id !== current),
    company: company === null ? null : `Your code ${company.replace(/^Goes/, "goes")}`,
    button: agent === undefined ? null : `Give it to ${agent.name}`,
  };
}

// What was on the screen goes with it, so that a step that has moved on is left alone.
export const giveBody = ({ assignedAgent, status, submittedCommit }: LiveTask, agent: string) => ({
  agent,
  seen: { agent: assignedAgent ?? null, status, commit: submittedCommit },
});

// Where the agent of a step is explained: it is not the one of the approved plan any more.
export function changeText(change: AgentChange | null | undefined): string | null {
  if (!change) return null;
  if (change.why) {
    const had = change.from === null ? "" : ` Before that, ${labelOf(change.from)} had it.`;
    return `${change.why} Now ${labelOf(change.to)} has it.${had}`;
  }
  const before = change.from === null ? "" : ` Before that, ${labelOf(change.from)} had it.`;
  return `You gave this step to ${labelOf(change.to)}.${before}`;
}
