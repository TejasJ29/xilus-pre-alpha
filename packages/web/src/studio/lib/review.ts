// What the review window says: was it checked, what was found, and the raw difference file by file.
import { marksIn } from "../../../../core/src/run/diff-marks.ts";
import { checkedAnswer } from "../../tessera/review-answers.ts";
import type { FinalView, LiveTask } from "../../tessera/runs.ts";
import type { CheckResult, Checks } from "./server-extras.ts";

export const MAX_NOTE = 2000; // the server's own limit for a note to an agent (findings.ts)

// GET /api/tasks/:id/difference
export type Difference = {
  commit: string; // what a decision is about
  text: string;
  cutFiles: number; // files of which something is missing in `text`
  files?: string[];
  moreFiles?: number;
};

export type CheckLine = { who: string; text: string; tone: "good" | "bad" | "open" };

const PROJECT = new Map<CheckResult, Omit<CheckLine, "who">>([
  ["passed", { text: "passed", tone: "good" }],
  ["failed", { text: "found problems", tone: "bad" }],
  ["unclear", { text: "gave no usable answer", tone: "open" }],
  ["stopped", { text: "were stopped before the end", tone: "open" }],
  ["not_run", { text: "have not run", tone: "open" }],
]);
const REVIEWER = new Map<CheckResult, Omit<CheckLine, "who">>([
  ["passed", { text: "found nothing wrong", tone: "good" }],
  ["failed", { text: "found problems", tone: "bad" }],
  ["unclear", { text: "gave no usable answer", tone: "open" }],
  ["stopped", { text: "was stopped before the end", tone: "open" }],
  ["not_run", { text: "has not looked at it", tone: "open" }],
]);

// `isPassed`: the server lets the user decide now, which it only does after both checks passed. Older
// servers send no results, so that is all there is to say then.
export function checkLines(checks: Checks | null, isPassed: boolean): CheckLine[] {
  const who = ["Your project's own checks", "The reviewer, a second agent,"] as const;
  if (checks === null) {
    if (!isPassed) return [];
    return [
      { who: who[0], text: "passed", tone: "good" },
      { who: who[1], text: "found nothing wrong", tone: "good" },
    ];
  }
  const unclear = { text: "gave no usable answer", tone: "open" as const };
  return [
    { who: who[0], ...(PROJECT.get(checks.project) ?? unclear) },
    { who: who[1], ...(REVIEWER.get(checks.reviewer) ?? unclear) },
  ];
}

// What makes a pass say less. `hasWarning`: changeWarnings found something, and it stands above.
export type Doubt = { changedChecks: boolean; hasWarning?: boolean };

// Said in place of two plain passes when there is a doubt. Null: there is none, or a check did not pass.
export function carefulAnswer(lines: CheckLine[], doubt: Doubt): string | null {
  const { changedChecks, hasWarning = false } = doubt;
  if (lines.length === 0 || !(changedChecks || hasWarning)) return null;
  if (lines.some(({ tone }) => tone !== "good")) return null;
  return checkedAnswer({ project: "passed", reviewer: "passed" }, changedChecks, hasWarning).text;
}

export type Found = { title: string; text: string | null };

// Null: nothing was found. `text` null: something was, but it cannot be shown.
export function foundBy(checks: Checks | null, findings: string | null = null): Found | null {
  const from = checks?.from ?? null;
  const text = checks?.findings ?? findings;
  if (from === null && text === null) return null;
  return { title: from === "reviewer" ? "What the reviewer found" : "What the checks found", text };
}
export const HELD_BACK =
  "The text is not shown, because it seems to hold a key or a password. Fix it still tells the agent.";

export type DiffLine = { kind: "added" | "removed" | "same" | "place" | "note"; text: string };
export type DiffFile = {
  path: string;
  added: number;
  removed: number;
  isNew: boolean;
  isGone: boolean;
  needsLook: boolean; // a warning of changeWarnings is about it
  lines: DiffLine[];
};

const pathOf = (line: string) => {
  // "diff --git a/x b/x": both halves are the same, unless a file was renamed.
  const names = line.slice("diff --git ".length);
  const half = names.slice((names.length + 1) / 2);
  return half.startsWith("b/") ? half.slice(2) : (names.split(" b/").at(-1) ?? names);
};
const HEAD =
  /^(?:index |old mode |new mode |similarity |dissimilarity |rename |copy |deleted file |new file )/;

// Only git starts a line with "diff": the lines of a file begin with a space, "+", "-" or a backslash.
export function diffFiles(text: string): DiffFile[] {
  const files: DiffFile[] = [];
  let isHead = false; // between "diff --git" and the first "@@"
  for (const line of text.split("\n")) {
    if (line.startsWith("diff --git ")) {
      const path = pathOf(line);
      const needsLook = marksIn(path).length > 0;
      files.push({ path, added: 0, removed: 0, isNew: false, isGone: false, needsLook, lines: [] });
      isHead = true;
      continue;
    }
    const file = files.at(-1);
    if (file === undefined) continue;
    if (line.startsWith("@@")) {
      isHead = false;
      if (file.lines.length > 0) file.lines.push({ kind: "place", text: "" });
      continue;
    }
    if (isHead && (HEAD.test(line) || line.startsWith("--- ") || line.startsWith("+++ "))) {
      if (line.startsWith("new file ")) file.isNew = true;
      if (line.startsWith("deleted file ")) file.isGone = true;
      if (line.startsWith("rename from ")) file.lines.push({ kind: "note", text: `was ${line.slice(12)}` });
      continue;
    }
    const rest = line.slice(1);
    if (line.startsWith("+")) {
      file.added++;
      file.lines.push({ kind: "added", text: rest });
      if (marksIn(rest).length > 0) file.needsLook = true;
    } else if (line.startsWith("-")) {
      file.removed++;
      file.lines.push({ kind: "removed", text: rest });
    } else if (line.startsWith("\\")) {
      if (rest.includes("No newline")) continue;
      file.lines.push({ kind: "note", text: rest.trim() });
      file.needsLook = true; // lines that are cut off, or no text
    } else if (line !== "") file.lines.push({ kind: "same", text: rest });
  }
  return files;
}

// A line in pieces: every second one stands for a character that a screen does not show.
export const splitMarks = (text: string) => text.split(/(<U\+[0-9A-F]{4,6}>)/);

// Only lines that are shown are counted, so it says when there are more.
export function changedText({ added, removed, isNew, isGone, lines }: DiffFile): string {
  if (isGone) return "removed";
  const isPart = lines.some(({ kind, text }) => kind === "note" && text.endsWith("not shown)"));
  const size = isNew
    ? `new, ${added} ${added === 1 ? "line" : "lines"}`
    : `${added} added, ${removed} removed`;
  return isPart ? `${size}, and more that is not shown` : size;
}

// "approved" stays only when the approved work could not be added to the plan: a second yes tries again.
export const isForYou = (task: LiveTask) =>
  task.review === "waiting_for_approval" || task.review === "approved";

// What goes in, but was not made by these agents. The server's lists end at some length, so its numbers count
// too: `more` is how many are not named.
export function strangersIn(contents: FinalView["contents"]): { names: string[]; more: number } | null {
  if (contents === null) return null;
  const commits = contents.commits.filter(({ notFromPlan }) => notFromPlan).map(({ subject }) => subject);
  const files = contents.files.filter(({ notFromPlan }) => notFromPlan).map(({ path }) => path);
  const { commitsNotFromPlan = 0, filesNotFromPlan = 0 } = contents;
  const more =
    Math.max(0, commitsNotFromPlan - commits.length) + Math.max(0, filesNotFromPlan - files.length);
  return commits.length + files.length + more === 0 ? null : { names: [...commits, ...files], more };
}

// Is the user still looking at what the server would act on?
export const isCurrentStep = (task: LiveTask | undefined, difference: Difference) =>
  task !== undefined &&
  isForYou(task) &&
  (task.submittedCommit === null || task.submittedCommit === difference.commit);
export const isCurrentFinal = (now: FinalView | null | undefined, seen: FinalView) =>
  now?.state === seen.state && now.candidate === seen.candidate && now.planTip === seen.planTip;
