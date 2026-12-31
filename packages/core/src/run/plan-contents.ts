// What a plan would bring into main: for the user, a short list; for the reviewer, the whole difference.
import { replaceHidden } from "../hidden-chars.ts";
import { MAX_PLAN_DIFF_CHARS } from "../review/plan-prompt.ts";
import { clean } from "../runner/redact.ts";
import type { Database } from "../storage/db.ts";
import { mergedByApp } from "../storage/plan-final.ts";
import { planMerges } from "../storage/tasks.ts";
import { addedCheck } from "./basic-check.ts";
import { checkFilesOf } from "./check-scripts.ts";
import { readableDiff, readableDiffCut } from "./diff-lines.ts";
import { mark } from "./diff-marks.ts";
import { plainText } from "./findings.ts";
import { filesBetween, fullId, isAncestor, mergeBases, planGit, type PlanRepo } from "./plan-branch.ts";
import { broughtAlong, ownFiles } from "./plan-target.ts";

const MAX_COMMITS = 50;
const MAX_FILES = 100;

export type PlanContents = {
  // `notFromPlan` marks what no task of this plan made. Those come first, so the limit cannot hide them.
  commits: { commit: string; subject: string; notFromPlan: boolean }[];
  moreCommits: number; // not listed
  commitsNotFromPlan: number; // of all, listed or not
  files: { path: string; notFromPlan: boolean }[];
  moreFiles: number;
  filesNotFromPlan: number;
  checkFiles: string[]; // a warning: these decide what `npm run check` does
};

const oneLine = (text: string, max: number) => plainText(text, max).replace(/[\n\t]/g, "?");
const markedFirst = <T extends { notFromPlan: boolean }>(items: T[]) => [
  ...items.filter((item) => item.notFromPlan),
  ...items.filter((item) => !item.notFromPlan),
];

function commitsBetween(
  repo: PlanRepo,
  from: string,
  to: string,
  options: string[] = [],
): { commit: string; subject: string }[] {
  const range = [fullId(to), `^${fullId(from)}`, "--"];
  return planGit(repo, ["rev-list", ...options, "--no-commit-header", "--format=%H%x00%s", ...range])
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [commit = "", subject = ""] = line.split("\0");
      return { commit, subject };
    });
}

export function planContents(
  db: Database,
  repo: PlanRepo,
  planId: string,
  tips: { mainTip: string; planTip: string; candidate: string | null },
): PlanContents {
  const { mainTip, planTip, candidate } = tips;
  const merges = planMerges(db, planId);
  const added = addedCheck(db, planId);
  const ownCommits = new Set([
    ...(added === null ? [] : [added.commit]),
    ...merges.map((m) => m.mergeCommit),
    ...merges.flatMap((m) => commitsBetween(repo, m.baseCommit, m.commit).map(({ commit }) => commit)),
  ]);
  const commits = commitsBetween(repo, mainTip, planTip).map(({ commit, subject }) => ({
    commit,
    subject: oneLine(subject, 200),
    notFromPlan: !ownCommits.has(commit),
  }));

  const from = candidate === null ? mergeBases(repo, mainTip, planTip)[0] : mainTip;
  const changed = from === undefined ? [] : filesBetween(repo, from, candidate ?? planTip);
  const own = new Set(ownFiles(db, repo, planId));
  const others = new Set(broughtAlong(db, repo, planId, mainTip));
  const files = changed.map((file) => ({
    path: oneLine(file, 300),
    notFromPlan: others.has(file) || !own.has(file),
  }));
  return {
    commits: markedFirst(commits).slice(0, MAX_COMMITS),
    moreCommits: Math.max(0, commits.length - MAX_COMMITS),
    commitsNotFromPlan: commits.filter((c) => c.notFromPlan).length,
    files: markedFirst(files).slice(0, MAX_FILES),
    moreFiles: Math.max(0, files.length - MAX_FILES),
    filesNotFromPlan: files.filter((f) => f.notFromPlan).length,
    checkFiles: from === undefined ? [] : checkFilesOf(repo, from, changed),
  };
}

export type Difference = { ok: true; text: string } | { ok: false; reason: string };

const tooLarge = (size: string): Difference => ({
  ok: false,
  reason: `the plan changes too much for the reviewer to read at once (${size}; the limit is ${MAX_PLAN_DIFF_CHARS} characters)`,
});

// Everything git says about the difference, or null if that is more than the app can hold (64 MB).
function readDifference(repo: PlanRepo, from: string, to: string): string | null {
  // --text: a .gitattributes file could otherwise hide a changed file from the reviewer. The other
  // options: no program of the repository's choosing runs, and no setting changes the form.
  const safe = ["--text", "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames"];
  const form = ["-r", "-p", "--ignore-submodules=none", "--src-prefix=a/", "--dst-prefix=b/"];
  try {
    return planGit(repo, ["diff-tree", ...safe, ...form, fullId(from), fullId(to), "--"]);
  } catch (err) {
    if (err instanceof Error && err.message.includes("ENOBUFS")) return null;
    throw err;
  }
}

const NO_DIFFERENCE = "(no difference)";

// The whole difference as text, made safe for a prompt. Never cut: what does not fit is refused.
export function differenceText(repo: PlanRepo, from: string, to: string): Difference {
  const output = readDifference(repo, from, to);
  if (output === null) return tooLarge("more than 64 MB");
  const text = readableDiff(output, MAX_PLAN_DIFF_CHARS);
  if (typeof text !== "string") return tooLarge(`${text.tooLong} characters`);
  return { ok: true, text: text === "" ? NO_DIFFERENCE : text };
}

// `cutFiles`: how many files are not shown whole. `files`: the names of changed files, so that one that
// was cut out of a long text is still named; `moreFiles`: how many are not listed.
export type TaskDifference = { text: string; cutFiles: number; files: string[]; moreFiles: number };

const MAX_NAMED_FILES = 200;
// Marked as in the difference itself, so that a name cannot look like another one.
const shownName = (name: string) => clean(replaceHidden(name, "", mark), 300);

// The same text for the work of one task. A plan that is too large can be merged by hand, but a task
// has no other way on, so here a part that does not fit is left out, and it says so.
export function taskDifference(
  repo: PlanRepo,
  { baseCommit, commit }: { baseCommit: string; commit: string },
  max = MAX_PLAN_DIFF_CHARS,
): TaskDifference {
  const changed = filesBetween(repo, baseCommit, commit);
  const named = {
    files: changed.slice(0, MAX_NAMED_FILES).map(shownName),
    moreFiles: Math.max(0, changed.length - MAX_NAMED_FILES),
  };
  const output = readDifference(repo, baseCommit, commit);
  if (output === null) {
    const text = "(the difference is larger than 64 MB, so nothing of it is shown)";
    return { text, cutFiles: changed.length, ...named };
  }
  const whole = readableDiff(output, max);
  if (typeof whole !== "string") return { ...readableDiffCut(output, max), ...named };
  return { text: whole === "" ? NO_DIFFERENCE : whole, cutFiles: 0, ...named };
}

export type MainSince = {
  // On main now, but not when the plan began. Those the app did not bring there come first.
  // Of a merge only the merge itself.
  commits: { commit: string; subject: string; byApp: boolean }[];
  moreCommits: number; // not listed
  commitsNotByApp: number; // of all, listed or not
  isRewritten: boolean; // where main was then is not part of it any more
};

export function mainSince(db: Database, repo: PlanRepo, from: string, to: string): MainSince {
  const byApp = mergedByApp(db);
  const commits = commitsBetween(repo, from, to, ["--first-parent"]).map(({ commit, subject }) => ({
    commit,
    subject: oneLine(subject, 200),
    byApp: byApp.has(commit),
  }));
  const [own, other] = [commits.filter((c) => c.byApp), commits.filter((c) => !c.byApp)];
  return {
    commits: [...other, ...own].slice(0, MAX_COMMITS),
    moreCommits: Math.max(0, commits.length - MAX_COMMITS),
    commitsNotByApp: other.length,
    isRewritten: !isAncestor(repo, from, to),
  };
}
