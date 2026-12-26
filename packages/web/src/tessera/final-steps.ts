// What the window before the final OK says about each step: who accepted it, and whether it changed the
// checks themselves. No drawing here, so the rules can be tested without a browser.
import type { LiveTask, Plan } from "./runs.ts";

type Work = Pick<Plan, "liveTasks" | "final">;

export type FinalStep = {
  id: string;
  number: number;
  goal: string;
  said: string;
  canSee: boolean;
  changesChecks: boolean;
};

export function acceptedBy({ status, approvedBy }: LiveTask): string {
  if (status === "cancelled") return "Cancelled";
  if (status !== "done") return "Not finished";
  if (approvedBy === "lead") return "Accepted by the Lead";
  return approvedBy === "user" ? "Accepted by you" : "Accepted";
}

const changesChecks = ({ status, checkFiles }: LiveTask) => status !== "cancelled" && checkFiles.length > 0;

export const finalSteps = ({ liveTasks = [] }: Work): FinalStep[] =>
  liveTasks.map((task, index) => ({
    id: task.id,
    number: index + 1,
    goal: task.goal,
    said: acceptedBy(task),
    canSee: task.status === "done",
    changesChecks: changesChecks(task),
  }));

const LESS_SURE =
  "files that decide how your project is checked, so the checks may miss problems now. Look at them closely.";

// For the window of one step.
export const checksOfStep = ({ checkFiles }: LiveTask) =>
  checkFiles.length === 0 ? null : { text: `This step changed ${LESS_SURE}`, files: checkFiles };

// Null if nothing did. A step only knows it since the app notes it; the list of what goes into the project
// is made anew each time, so it also covers older plans.
export function checksChanged(plan: Work): { text: string; files: string[] } | null {
  const files = new Set([
    ...(plan.final?.contents?.checkFiles ?? []),
    ...(plan.liveTasks ?? []).filter(changesChecks).flatMap((task) => task.checkFiles),
  ]);
  if (files.size === 0) return null;
  const steps = finalSteps(plan)
    .filter((step) => step.changesChecks)
    .map(({ number }) => number);
  const who =
    steps.length === 0
      ? "This plan changes"
      : steps.length === 1
        ? `Step ${steps[0]} changed`
        : `Steps ${steps.slice(0, -1).join(", ")} and ${steps.at(-1)} changed`;
  return { text: `${who} ${LESS_SURE}`, files: [...files] };
}
