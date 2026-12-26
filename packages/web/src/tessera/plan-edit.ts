// Changing a plan by hand before it is approved: what is typed, what becomes of it, and the words for
// what the server refuses. No drawing and no requests here, so the rules can be tested without a browser.
//
// The server checks every change again and decides. This file only keeps the user's text together and
// says in plain words what the server found.
import type { Plan, PlanTask } from "./runs.ts";

export type StepDraft = {
  id: string;
  number: number; // as in the plan the user opened, also while another step is taken out
  was: PlanTask; // the step in the plan, to see what was changed
  goal: string;
  files: string; // one per line
  test: string;
  waitsFor: string[]; // ids. A removed step stays in here, so that putting it back changes nothing else.
  agent: string;
  isRemoved: boolean;
};

export type PlanDraft = { planId: string; revision: number; steps: StepDraft[] };

const linesOf = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
const isSame = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function stepDraft(task: PlanTask, number: number): StepDraft {
  return {
    ...{ id: task.id, number, was: task, goal: task.goal, files: task.allowed_files.join("\n") },
    ...{ test: task.acceptance_test, waitsFor: [...task.dependencies], agent: task.assigned_agent },
    isRemoved: false,
  };
}

export const draftOfPlan = ({ id, revision, tasks }: Plan): PlanDraft => ({
  planId: id,
  revision,
  steps: (tasks ?? []).map((task, index) => stepDraft(task, index + 1)),
});

const stepOf = ({ steps }: PlanDraft, id: string) => steps.find((step) => step.id === id);
const change = (draft: PlanDraft, ids: string[], edit: Partial<StepDraft>): PlanDraft => ({
  ...draft,
  steps: draft.steps.map((step) => (ids.includes(step.id) ? { ...step, ...edit } : step)),
});

export const editStep = (
  draft: PlanDraft,
  id: string,
  edit: Partial<Pick<StepDraft, "goal" | "files" | "test" | "agent">>,
) => change(draft, [id], edit);

// What a step really waits for. In place of a removed step it waits for what that one waited for, so that
// the order of the others stays as it was.
export function waitsNow(draft: PlanDraft, id: string): string[] {
  const found = new Set<string>();
  const seen = new Set<string>();
  const follow = (ids: string[]) => {
    for (const other of ids) {
      const step = stepOf(draft, other);
      if (step === undefined || seen.has(other)) continue;
      seen.add(other);
      if (step.isRemoved) follow(step.waitsFor);
      else found.add(other);
    }
  };
  follow(stepOf(draft, id)?.waitsFor ?? []);
  found.delete(id);
  return draft.steps.map((step) => step.id).filter((other) => found.has(other)); // always in the same order
}

export function setWait(draft: PlanDraft, id: string, other: string, waits: boolean): PlanDraft {
  const rest = waitsNow(draft, id).filter((one) => one !== other);
  return change(draft, [id], { waitsFor: waits ? [...rest, other] : rest });
}

const waitingOn = (draft: PlanDraft, id: string) =>
  draft.steps.filter((step) => !step.isRemoved && waitsNow(draft, step.id).includes(id));

// Every step that waits for this one, also through others.
function allWaitingOn(draft: PlanDraft, id: string): StepDraft[] {
  const found = new Set<StepDraft>();
  const follow = (one: string) => {
    for (const step of waitingOn(draft, one)) {
      if (step.id === id || found.has(step)) continue;
      found.add(step);
      follow(step.id);
    }
  };
  follow(id);
  return draft.steps.filter((step) => found.has(step));
}

// "step 2", "steps 2 and 4", "steps 2, 3 and 5"
export function stepNames(numbers: number[]): string {
  const last = numbers.at(-1);
  if (numbers.length < 2) return `step ${last}`;
  return `steps ${numbers.slice(0, -1).join(", ")} and ${last}`;
}
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const numbersOf = (steps: StepDraft[]) => steps.map((step) => step.number);

// Null: nothing waits for the step, so it can go without a question.
export type RemoveQuestion = { text: string; withThem: string; ids: string[] };
export function removeQuestion(draft: PlanDraft, id: string): RemoveQuestion | null {
  const step = stepOf(draft, id);
  const waiting = waitingOn(draft, id);
  if (step === undefined || waiting.length === 0) return null;
  const all = allWaitingOn(draft, id);
  const names = capital(stepNames(numbersOf(waiting)));
  const isOne = waiting.length === 1;
  return {
    text: `${names} ${isOne ? "waits" : "wait"} for step ${step.number} and may build on what it makes. If you remove only step ${step.number}, ${stepNames(numbersOf(waiting))} ${isOne ? "stays" : "stay"} in the plan and ${isOne ? "goes" : "go"} on without it. Look at ${isOne ? "its" : "their"} text then.`,
    withThem: `Remove ${stepNames(numbersOf(all))} too`,
    ids: [id, ...all.map((other) => other.id)],
  };
}

export const removeSteps = (draft: PlanDraft, ids: string[]) => change(draft, ids, { isRemoved: true });
export const putBackStep = (draft: PlanDraft, id: string) => change(draft, [id], { isRemoved: false });

export const CHOSEN_BY_USER = "Chosen by you.";

function taskOf(draft: PlanDraft, step: StepDraft): PlanTask {
  const { was, agent } = step;
  return {
    ...was,
    goal: step.goal.trim(),
    allowed_files: linesOf(step.files),
    acceptance_test: step.test.trim(),
    dependencies: waitsNow(draft, step.id),
    assigned_agent: agent,
    // The Lead's reason was about its own choice.
    assignment_reason: agent === was.assigned_agent ? was.assignment_reason : CHOSEN_BY_USER,
  };
}

// What is sent: the whole plan.
export const tasksOfDraft = (draft: PlanDraft): PlanTask[] =>
  draft.steps.filter((step) => !step.isRemoved).map((step) => taskOf(draft, step));

// Compared with what the plan says, in the same form, so that a typed and deleted space is no change.
export function isStepChanged(draft: PlanDraft, step: StepDraft): boolean {
  const now = taskOf(draft, step);
  const { was } = step;
  return (
    step.isRemoved ||
    now.goal !== was.goal.trim() ||
    now.acceptance_test !== was.acceptance_test.trim() ||
    now.assigned_agent !== was.assigned_agent ||
    !isSame(now.allowed_files, was.allowed_files) ||
    !isSame([...now.dependencies].sort(), [...was.dependencies].sort())
  );
}

export const isDraftChanged = (draft: PlanDraft) => draft.steps.some((step) => isStepChanged(draft, step));

export const ALL_REMOVED = "Every step is removed. Put one back, or go back to the plan and press Reject.";
export const isAllRemoved = ({ steps }: PlanDraft) => steps.every((step) => step.isRemoved);

// The plan was changed in another window meanwhile. What the user typed is kept; everything the user left
// alone is as in the newest plan. A step that is gone there stays if the user had changed it.
export function carryOver(draft: PlanDraft, latest: Plan): PlanDraft {
  const fresh = draftOfPlan(latest);
  const pick = <T>(typed: T, before: T, now: T): T => (isSame(typed, before) ? now : typed);
  const merged = fresh.steps.map((now): StepDraft => {
    const mine = stepOf(draft, now.id);
    if (mine === undefined) return now;
    const before = stepDraft(mine.was, mine.number);
    return {
      ...now,
      goal: pick(mine.goal, before.goal, now.goal),
      files: pick(mine.files, before.files, now.files),
      test: pick(mine.test, before.test, now.test),
      waitsFor: pick(mine.waitsFor, before.waitsFor, now.waitsFor),
      agent: pick(mine.agent, before.agent, now.agent),
      isRemoved: mine.isRemoved,
    };
  });
  const kept = draft.steps
    .filter((mine) => !stepOf(fresh, mine.id) && !mine.isRemoved && isStepChanged(draft, mine))
    .map((mine, index) => ({ ...mine, number: merged.length + index + 1 }));
  return { ...fresh, steps: [...merged, ...kept] };
}

// ---- What the server refuses ----

export type Field = "goal" | "files" | "test" | "waitsFor" | "agent";
export type FieldProblem = { stepIds: string[]; field: Field; text: string };

const FIELD_OF = new Map<unknown, Field>([
  ["goal", "goal"],
  ["allowed_files", "files"],
  ["acceptance_test", "test"],
  ["dependencies", "waitsFor"],
  ["assigned_agent", "agent"],
]);
const EMPTY = new Map<Field, string>([
  ["goal", "Say what this step should do."],
  ["files", "Name at least one file or folder. The agent may change nothing else."],
  ["test", "Say how one can tell that this step is done."],
]);

function wordsFor(field: Field, problem: Record<string, unknown>, numbers: number[]): string | null {
  const { kind, max, value } = problem;
  const file = typeof value === "string" && value !== "" ? `“${value}”` : "This";
  switch (kind) {
    case "empty":
      return EMPTY.get(field) ?? null;
    case "too_long":
      return `${field === "files" ? file : "This"} is too long. At most ${max} characters fit.`;
    case "too_many":
      return `These are too many. At most ${max} files or folders fit. A folder such as src/ counts as one.`;
    case "bad_path":
      return `${file} cannot be used. Write it as seen from your project's folder, such as src/page.ts, or src/ for a whole folder. Only letters, digits and . _ - * ? / may be in it.`;
    case "hidden_characters":
      return "There is a character in this text that cannot be seen. Type the text yourself instead of pasting it.";
    case "secret":
      return "This looks like a key or a password. Take it out: agents and the log must never see one.";
    case "twice":
      return field === "files" ? `${file} is in the list twice.` : "The same step is ticked twice.";
    case "overlap":
      return `${capital(stepNames(numbers))} may both change ${file}. Two steps cannot share a file: leave it to one of them.`;
    case "waits_for_itself":
    case "waits_for_missing":
      return "This waits for a step that is not in the plan. Untick it.";
    case "circle":
      return `${capital(stepNames(numbers))} wait for each other, so none of them could ever begin. Untick one of them.`;
    case "not_available":
      return "This agent cannot be used right now. Pick another one.";
    default:
      return null;
  }
}

// `body`: the server's answer to a refused change. Null if it does not name a field, so that its own words
// have to be shown.
export function fieldProblem(body: unknown, draft: PlanDraft): FieldProblem | null {
  const problem = (body as { problem?: Record<string, unknown> } | null)?.problem;
  if (typeof problem !== "object" || problem === null || !Array.isArray(problem.tasks)) return null;
  const field = FIELD_OF.get(problem.field);
  const steps = draft.steps.filter((step) => (problem.tasks as unknown[]).includes(step.id));
  if (field === undefined || steps.length === 0) return null;
  const text = wordsFor(field, problem, numbersOf(steps));
  return text === null ? null : { stepIds: steps.map((step) => step.id), field, text };
}

// ---- A plan that is no longer the one on screen ----

export type PlanNews = {
  text: string;
  canShowNew: boolean; // the same plan can still be decided on, in its newest version
};

// Null: it is still the version the user looks at. `isReplaced`: the chat has a newer plan.
export function planNews(
  shown: Pick<Plan, "revision">,
  now: Pick<Plan, "status" | "revision"> | undefined,
  isReplaced: boolean,
): PlanNews | null {
  if (now === undefined) return null;
  switch (now.status) {
    case "proposed":
      // Lower: the page has not heard yet of the version it saved itself.
      return now.revision <= shown.revision
        ? null
        : { text: "This plan was changed in another window.", canShowNew: true };
    case "approved":
      return { text: "This plan was approved already, so it cannot be changed any more.", canShowNew: false };
    case "rejected":
      return isReplaced
        ? {
            text: "The Lead made a newer plan in the chat. This one counts no more. Close this window and look at the newest plan.",
            canShowNew: false,
          }
        : { text: "This plan was turned down in another window.", canShowNew: false };
    default:
      return null;
  }
}

// Why a plan could not be approved. `plan`: the version that was sent.
export function approvalText(
  { status, error, body }: { status: number; error: string; body?: unknown },
  plan: Plan,
): string {
  if (status === 409 && /changed since/.test(error)) {
    return "This plan was changed meanwhile, so nothing was started. Look at its newest version, then decide.";
  }
  if (status === 409 && /plan is approved/.test(error)) return "This plan was approved already.";
  if (status === 409 && /plan is rejected/.test(error)) {
    return "This plan counts no more: it was turned down, or the Lead made a newer one.";
  }
  const found = fieldProblem(body, draftOfPlan(plan));
  if (found === null) return error;
  const numbers = draftOfPlan(plan).steps.filter(({ id }) => found.stepIds.includes(id));
  return `${capital(stepNames(numbersOf(numbers)))}: ${found.text} You can do that with Change the steps.`;
}
