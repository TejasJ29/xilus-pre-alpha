// What a finished plan is compared with and merged into: the project's own main branch. Everything
// here only reads, except the one name that keeps a candidate from git's clean-up. Never a remote.
import { createHash, type Hash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Database } from "../storage/db.ts";
import { planMerges } from "../storage/tasks.ts";
import { addedCheck } from "./basic-check.ts";
import { filesBetween, mergeBases, planGit, readBranch, readRef, type PlanRepo } from "./plan-branch.ts";

export type Target = { ok: true; branch: "main" | "master"; tip: string } | { ok: false; reason: string };

export function readTarget(repo: PlanRepo): Target {
  for (const branch of ["main", "master"] as const) {
    const found = readBranch(repo, branch);
    if (found === null) continue;
    if (found.isLink) return { ok: false, reason: `the branch ${branch} is only a link to another branch` };
    return { ok: true, branch, tip: found.commit };
  }
  return {
    ok: false,
    reason: 'the project has no branch called "main" or "master", so there is nothing to bring the plan into',
  };
}

// Outside refs/heads, so it is no branch: it is not listed, not checked out and not pushed by default.
const keepRef = (planId: string) => `refs/agent-control-room/candidate/${planId}`;

export function keepCandidate(repo: PlanRepo, planId: string, candidate: string): void {
  planGit(repo, ["update-ref", "--no-deref", keepRef(planId), candidate]);
}
export function isCandidateKept(repo: PlanRepo, planId: string, candidate: string): boolean {
  const now = readRef(repo, keepRef(planId));
  return now !== null && !now.isLink && now.commit === candidate;
}
export function forgetCandidate(repo: PlanRepo, planId: string): void {
  if (readRef(repo, keepRef(planId)) !== null) {
    planGit(repo, ["update-ref", "--no-deref", "-d", keepRef(planId)]);
  }
}

// Settings that start no program and change nothing about merging or checking out. Several of them can
// hold passwords or change in daily use.
const HARMLESS_SETTING =
  /^(?:(?:branch|user|author|committer|http|url|color|gui)\.|remote\.[^\n]*\.(?:url|pushurl|fetch)$)/;

const gitFolder = (repo: PlanRepo) =>
  planGit(repo, ["rev-parse", "--path-format=absolute", "--git-common-dir"]).trim();

// A file's content, null if there is none. Only of a real file: reading a pipe would never end.
/* eslint-disable security/detect-non-literal-fs-filename -- names inside the project's git folder */
function contentOf(file: string): Buffer | null {
  const found = statSync(file, { throwIfNoEntry: false });
  return found?.isFile() ? readFileSync(file) : null;
}

// Each hook with its permissions: git only runs one that may be executed.
function hooksIn(folder: string): { name: string; mode: string; content: Buffer | string }[] {
  if (!statSync(folder, { throwIfNoEntry: false })?.isDirectory()) return [];
  return readdirSync(folder)
    .sort()
    .map((name) => {
      const file = join(folder, name);
      const mode = String(statSync(file, { throwIfNoEntry: false })?.mode);
      return { name, mode, content: contentOf(file) ?? "" };
    });
}
/* eslint-enable security/detect-non-literal-fs-filename */

// Marks (hashes, never a value) of everything that decides which programs git runs, for the app or for
// the user, and which content it sees. The checks are code an agent wrote, and they can reach the
// project's git folder. The names are short and safe to show: a full setting's name can hold a password.
export function settingsParts(repo: PlanRepo): Record<string, string> {
  const parts = new Map<string, Hash>();
  const add = (name: string, ...content: (Buffer | string)[]) => {
    const hash = parts.get(name) ?? createHash("sha256");
    for (const piece of content) hash.update(piece).update("\0");
    parts.set(name, hash);
  };
  const entries = planGit(repo, ["config", "--list", "--show-scope", "-z"]).split("\0");
  let scope = "";
  for (const [i, entry] of entries.entries()) {
    if (i % 2 === 0) {
      scope = entry; // git prints where a setting comes from, then the setting
      continue;
    }
    // "command": given to this one call by the app itself, such as its own empty core.hooksPath.
    if (scope === "command" || HARMLESS_SETTING.test(entry.split("\n")[0]!)) continue;
    add(entry.split(/[.\n]/)[0]!.slice(0, 20), entry);
  }
  const folder = gitFolder(repo);
  for (const name of ["info/attributes", "info/grafts", "shallow"]) {
    const content = contentOf(join(folder, name));
    if (content !== null) add(name, content);
  }
  for (const { name, mode, content } of hooksIn(join(folder, "hooks"))) add("hooks", name, mode, content);
  const replaced = planGit(repo, ["for-each-ref", "--format=%(refname) %(objectname)", "refs/replace/"]);
  if (replaced !== "") add("refs/replace", replaced);
  return Object.fromEntries([...parts].map(([name, hash]) => [name, hash.digest("hex")]));
}

// All of it in one short mark. If it changed since the checks began, nothing is brought into main.
export function settingsMark(repo: PlanRepo): string {
  const parts = Object.entries(settingsParts(repo)).sort(([a], [b]) => (a < b ? -1 : 1));
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

// The newest line of git's own diary of a branch, "" without one. It shows a branch that was moved and
// put back.
export function lastMove(repo: PlanRepo, branch: "main" | "master"): string {
  const lines = String(contentOf(join(gitFolder(repo), "logs", "refs", "heads", branch)) ?? "").trimEnd();
  return lines.slice(lines.lastIndexOf("\n") + 1);
}

// Every file a task of this plan changed.
export function ownFiles(db: Database, repo: PlanRepo, planId: string): string[] {
  const merges = planMerges(db, planId);
  const added = addedCheck(db, planId);
  // The check the app added is the plan's own change too.
  const basic = added !== null && merges.length > 0 ? ["package.json"] : [];
  const files = [...basic, ...merges.flatMap((m) => filesBetween(repo, m.baseCommit, m.commit))];
  return [...new Set(files)].sort();
}

// Files that were changed by commits no task of the plan made. A task starts at the project's current
// commit, so it brings along what was not in main yet, for example when another branch was open.
export function broughtAlong(db: Database, repo: PlanRepo, planId: string, mainTip: string): string[] {
  const merges = planMerges(db, planId);
  const own = new Set(merges.map((m) => m.mergeCommit));
  const added = addedCheck(db, planId);
  // A step that began at the app's own commit brought along what was before that commit.
  const startOf = (commit: string) => (commit === added?.commit ? added.base : commit);
  const starts = [...new Set(merges.map((m) => startOf(m.baseCommit)))].filter((commit) => !own.has(commit));
  const files = starts.flatMap((start) => {
    const [base] = mergeBases(repo, mainTip, start);
    return base === undefined || base === start ? [] : filesBetween(repo, base, start);
  });
  return [...new Set(files)].sort();
}
