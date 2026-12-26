// The three short answers on top of the review windows: what was made, was it checked, what happens if I
// say yes. For someone who does not program. No drawing here, so the rules can be tested without a browser.
import { hidesLines, marksBroughtIn, marksIn } from "../../../core/src/run/diff-marks.ts";
import {
  shortTitle,
  type Checks,
  type CheckResult,
  type FinalView,
  type LiveTask,
  type Plan,
} from "./runs.ts";

export type Answer = {
  question: string;
  text: string;
  tone: "good" | "careful" | "plain";
};

const WAS_CHECKED = "Was it checked?";
const IF_YES = "What happens if I say yes?";
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

const PROJECT = new Map<CheckResult, string>([
  ["failed", "Your project's own checks found a problem."],
  ["unclear", "Your project's own checks could not be run properly, so they say nothing."],
  ["stopped", "Your project's own checks were stopped before they were done."],
  ["not_run", "Your project's own checks have not run on it."],
]);
const REVIEWER = new Map<CheckResult, string>([
  ["failed", "a second agent, which only reads, found something wrong"],
  ["unclear", "a second agent looked at it and gave no clear answer"],
  ["stopped", "the second agent that looks it over was stopped"],
  ["not_run", "no second agent has looked it over"],
]);

// GET /api/tasks/:id/difference, as far as it is needed here.
export type Change = { text: string; cutFiles: number; files?: string[] };

// What the user must hear about a change before saying yes, also with the details closed. Show each as a
// warning above the answers, and open the details.
export function changeWarnings({ text, cutFiles, files = [] }: Change): string[] {
  const warnings: string[] = [];
  if (cutFiles > 0) {
    warnings.push(
      `This change is too long to show whole. Something is missing from ${count(cutFiles, "file")}.`,
    );
  }
  if (hidesLines(text)) {
    warnings.push(
      "Some lines of this change are not text, for example a picture or a program. The app cannot show them, only count them.",
    );
  }
  const marks = [...new Set([...marksIn(files.join("\n")), ...marksBroughtIn(text)])];
  if (marks.length > 0) {
    const shown = marks.slice(0, 3).join(", ") + (marks.length > 3 ? " and others" : "");
    warnings.push(
      `This change brings in characters that a screen does not show. They can make code look different from what it does. In the details they are marked: ${shown}.`,
    );
  }
  return warnings;
}

// `changedChecks` and `hasWarning` (changeWarnings): a pass says less then. What it is stands above the answers.
export function checkedAnswer(
  checks: Checks | undefined,
  changedChecks: boolean,
  hasWarning = false,
): Answer {
  const say = (text: string, tone: Answer["tone"]) => ({ question: WAS_CHECKED, text, tone });
  if (checks === undefined) return say("The app does not know. Look at the change yourself.", "careful");
  const { project, reviewer } = checks;
  if (project !== "passed") return say(`No. ${PROJECT.get(project) ?? "It is not known."}`, "careful");
  if (reviewer !== "passed") {
    const said = REVIEWER.get(reviewer) ?? "it is not known what the second agent said";
    return say(`Only in part. Your project's own checks passed, but ${said}.`, "careful");
  }
  const both = "Your project's own checks passed, and a second agent read it and found nothing wrong.";
  if (changedChecks) {
    return say(
      `Yes, but look closer. ${both} The checks themselves were changed, so this says less.`,
      "careful",
    );
  }
  return hasWarning
    ? say(`Yes, but look closer. ${both} But read the warning above first.`, "careful")
    : say(`Yes. ${both}`, "good");
}

// The window of one step that waits for the user. `files`: how many it changed.
export function stepAnswers(live: LiveTask, files: number, hasWarning = false): Answer[] {
  return [
    {
      question: "What was made?",
      text: `The step “${shortTitle(live.goal)}”. The agent changed ${count(files, "file")}.`,
      tone: "plain",
    },
    checkedAnswer(live.checks, live.checkFiles.length > 0, hasWarning),
    {
      question: IF_YES,
      text: "This step counts as done, and steps that wait for it can begin. Your project stays as it is: you are asked once more when the whole plan is ready.",
      tone: "plain",
    },
  ];
}

function thirdAnswer({ state, branch, findings }: FinalView): Answer | null {
  const main = branch ?? "the main branch";
  switch (state) {
    case "waiting_for_ok":
      return {
        question: IF_YES,
        text: `The work goes into your project on this computer (${main}). Nothing is put online. If you do not like it, Undo this plan can take it out again.`,
        tone: "plain",
      };
    case "failed":
      return {
        question: "What can I do now?",
        text: `Press ${findings === null ? "Ask for a change" : "Fix these problems"} and an agent works on it. Nothing goes into your project before you say yes.`,
        tone: "plain",
      };
    default:
      return null;
  }
}

// The window of the whole plan.
export function planAnswers(
  plan: Pick<Plan, "goal" | "liveTasks">,
  final: FinalView,
  changedChecks: boolean,
): Answer[] {
  const done = (plan.liveTasks ?? []).filter((task) => task.status === "done").length;
  const { contents } = final;
  const files = contents === null ? null : contents.files.length + contents.moreFiles;
  const size = `${count(done, "finished step")}${files === null ? "" : `, ${count(files, "changed file")}`}`;
  const made = {
    question: "What was made?",
    text: `${shortTitle(plan.goal)}. ${size}.`,
    tone: "plain",
  } as const;
  const third = thirdAnswer(final);
  return [made, checkedAnswer(final.checks, changedChecks), ...(third === null ? [] : [third])];
}

// The project went on while the plan was worked on: one line that stands outside the details.
export function mainNews({ mainSince, branch }: Pick<FinalView, "mainSince" | "branch">): string | null {
  if (mainSince === null) return null;
  const main = branch ?? "main";
  const { commits, moreCommits, commitsNotByApp: strange = 0, isRewritten = false } = mainSince;
  const all = commits.length + moreCommits;
  const parts = isRewritten ? [`The history of ${main} was rewritten since this plan began.`] : [];
  if (all > 0) {
    const from = strange > 0 ? `, ${strange} not brought in by this app` : "";
    const where = all === 1 ? "It is" : "They are";
    parts.push(
      `New in ${main} since this plan began: ${count(all, "change")}${from}. ${where} listed under Technical details.`,
    );
  }
  return parts.length === 0 ? null : parts.join(" ");
}

// Something that goes in, but was not made by this plan: the user has to see it. The lists of the server are
// cut off at some length, so its numbers count too.
export function strangersText({ contents }: Pick<FinalView, "contents">): string | null {
  if (contents === null) return null;
  const isListed = [...contents.commits, ...contents.files].some((one) => one.notFromPlan);
  if (!isListed && !contents.commitsNotFromPlan && !contents.filesNotFromPlan) return null;
  return "Some of what would go in was not made by this plan. It is marked under Technical details.";
}
