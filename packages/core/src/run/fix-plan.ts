// The extra task that repairs, or changes, what a finished plan made. It belongs to the same plan, so it
// starts from the plan's own branch and goes through the same checks and the user's OK as any other task.
import { validateNewTask, type NewTask, type Task } from "../storage/tasks.ts";
import { plainText } from "./findings.ts";

const MAX_FINDINGS = 6000;

export type FixWish = {
  note: string; // from the user, cleaned already; may be empty
  findings: { from: "checks" | "reviewer"; text: string } | null;
};

const TITLES = {
  reviewer: "Fix what the last review found",
  checks: "Fix what the last checks found",
  change: "Change the finished work",
};
const KEEP_THE_REST =
  "The finished work of this plan is already in the project. Correct it and keep everything else as it is.";
const USER_ASKS = "What the user asks for:\n";
const ONLY_A_REPORT = "(a report that only describes problems):";
const FOUND = {
  reviewer: `What the reviewer found ${ONLY_A_REPORT}`,
  checks: `What the project's checks said ${ONLY_A_REPORT}`,
};

// The agent that did most of the work, so one the user has approved for this plan.
function mainWorker(done: Task[]): Task {
  const count = (task: Task) => done.filter((other) => other.assignedAgent === task.assignedAgent).length;
  return done.reduce((best, task) => (count(task) > count(best) ? task : best));
}

// `done`: the plan's finished tasks, at least one. Only their files may be changed.
export function fixTask(done: Task[], { note, findings }: FixWish): NewTask {
  const parts = [findings === null ? TITLES.change : TITLES[findings.from], KEEP_THE_REST];
  if (note !== "") parts.push(`${USER_ASKS}${note}`);
  if (findings !== null) {
    const { from, text } = findings;
    // The end of a check's output says what failed; a review begins with what matters most.
    const report = plainText(text, MAX_FINDINGS, from === "checks" ? "end" : "start");
    parts.push(`${FOUND[from]}\n${report}`);
  }
  const worker = mainWorker(done);
  const task = {
    goal: parts.join("\n\n"),
    allowedFiles: [...new Set(done.flatMap((task) => task.allowedFiles))],
    acceptanceTest: "Everything the goal names is corrected, and all that worked before still works.",
    dependencies: done.map((task) => task.id),
    role: worker.role,
    assignedAgent: worker.assignedAgent,
    assignmentReason: "did most of the work of this plan",
  };
  validateNewTask(task);
  return task;
}

// A task's goal for a commit message. The report of a repair is long, untrusted output: its agent and its
// reviewer need it, but it must not stay in the project's history. It is the last part of such a goal.
export function goalForCommit(goal: string): string {
  if (![TITLES.checks, TITLES.reviewer].some((title) => goal.startsWith(`${title}\n`))) return goal;
  const reports = [FOUND.checks, FOUND.reviewer].map((heading) => goal.indexOf(`\n\n${heading}\n`));
  return goal.slice(0, Math.min(goal.length, ...reports.filter((at) => at !== -1)));
}

// The user's own words in the goal of such a task, null if there were none. Undefined: it is another task.
export function noteOfFix(goal: string): string | null | undefined {
  if (!Object.values(TITLES).some((title) => goal.startsWith(`${title}\n\n${KEEP_THE_REST}`)))
    return undefined;
  const own = goalForCommit(goal);
  const start = own.indexOf(`\n\n${USER_ASKS}`);
  return start === -1 ? null : own.slice(start + USER_ASKS.length + 2);
}
