/* eslint-disable security/detect-non-literal-fs-filename -- in the app's own scratch and worktree folders */
// A project without a "check" script could have no work checked, and no builder can repair that: the checks
// are read from the commit a step starts from. So the app adds a basic one itself, in a commit of its own
// on top of the project's newest commit. Every step of the plan starts there, so it reaches main only with
// the user's final OK, where it is shown. Nothing in the user's files or branches changes before that, and
// an existing package.json only gets this one line (SPEC section 4b).
import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { runGit } from "../gate/git.ts";
import type { Database } from "../storage/db.ts";
import { latestTaskEvent, saveEvent } from "../storage/events.ts";
import { latestSubmission, type Task } from "../storage/tasks.ts";
import { addDetachedWorktree, discardWorktree, findNestedGit, gitIn, gitLinkProblem } from "../worktree.ts";
import { hasCheckScript } from "./check-scripts.ts";
import { COMMIT_CONFIG } from "./commit-work.ts";
import { filesBetween, planGit, type PlanRepo } from "./plan-branch.ts";

export const ADDED_CHECK_NOTE = "Xilus added a basic check, because the project had none";
export const UNREADABLE_PACKAGE =
  "the project's package.json cannot be read as JSON, so no check can be added; fix that file in your project";
export const OTHER_CHECK =
  'the project\'s package.json has a "check" entry or "scripts" that are not usable; set a "check" script in it';
const PLACEHOLDER = /^echo\s+\\?["']Error: no test specified\\?["']\s*&&\s*exit 1$/;

// The script: the project's real tests if it has them, else node's test runner, which passes without tests.
function scriptFor(scripts: Record<string, unknown>): string {
  const test = scripts.test;
  const hasTests = typeof test === "string" && test.trim() !== "" && !PLACEHOLDER.test(test.trim());
  return hasTests ? "npm test" : "node --test";
}

// Where the value that starts with "{" at `open` has its first key of this name. JSON only, already parsed.
function valueOfKey(text: string, open: number, name: string): number {
  let depth = 0;
  let key: string | null = null;
  for (let i = open; i < text.length; i++) {
    const char = text[i]!;
    if (char === '"') {
      let end = i + 1;
      while (text[end] !== '"') end += text[end] === "\\" ? 2 : 1;
      const word = text.slice(i, end + 1);
      i = end;
      if (depth === 1 && /^\s*:/.test(text.slice(end + 1))) key = JSON.parse(word) as string;
    } else if (char === "{" || char === "[") {
      if (depth === 1 && key === name) return i;
      depth += 1;
    } else if (char === "}" || char === "]") {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  return -1;
}

// package.json with the line added, its formatting kept. Null: it has a check already. Throws when the file
// is not one the app may change.
export function withCheck(text: string | null): string | null {
  if (text === null)
    return `${JSON.stringify({ private: true, scripts: { check: "node --test" } }, null, 2)}\n`;
  const bom = text.startsWith("\uFEFF") ? "\uFEFF" : "";
  const body = text.slice(bom.length);
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new Error(UNREADABLE_PACKAGE);
  }
  const isObject = (v: unknown): v is Record<string, unknown> =>
    typeof v === "object" && v !== null && !Array.isArray(v);
  if (!isObject(parsed)) throw new Error(UNREADABLE_PACKAGE);
  const scripts = parsed.scripts ?? {};
  if (!isObject(scripts)) throw new Error(OTHER_CHECK);
  if (Object.hasOwn(scripts, "check")) {
    if (typeof scripts.check === "string" && scripts.check.trim() !== "") return null;
    throw new Error(OTHER_CHECK); // never written over
  }
  const script = scriptFor(scripts);
  const eol = body.includes("\r\n") ? "\r\n" : "\n";
  const indent = /\n([ \t]+)"/.exec(body)?.[1] ?? "  ";
  const isOneLine = !body.trim().includes("\n");
  const top = body.indexOf("{");
  const at = parsed.scripts === undefined ? top : valueOfKey(body, top, "scripts");
  const depth = parsed.scripts === undefined ? 1 : 2;
  const line = `"check": ${JSON.stringify(script)}`;
  const entry =
    parsed.scripts === undefined
      ? `"scripts": {${isOneLine ? ` ${line} ` : `${eol}${indent.repeat(2)}${line}${eol}${indent}`}}`
      : line;
  const rest = body.slice(at + 1);
  const isEmpty = /^\s*\}/.test(rest);
  const before = isOneLine ? " " : `${eol}${indent.repeat(depth)}`;
  const after = isEmpty ? (isOneLine ? " " : `${eol}${indent.repeat(depth - 1)}`) : ",";
  // An object written on one line stays on it.
  const isInline = !isEmpty && !/^[ \t]*\r?\n/.test(rest);
  const gap = rest.startsWith(" ") ? "" : " ";
  const made = isInline
    ? `${body.slice(0, at + 1)}${rest.startsWith(" ") ? " " : ""}${entry},${gap}${rest}`
    : `${body.slice(0, at + 1)}${before}${entry}${after}${isEmpty ? rest.trimStart() : rest}`;
  // The proof: exactly what was there, and the one line.
  const wanted = { ...parsed, scripts: { ...scripts, check: script } };
  if (!isDeepStrictEqual(JSON.parse(made), wanted)) throw new Error(OTHER_CHECK);
  return `${bom}${made}`;
}

export type AddedCheck = { commit: string; base: string };

// The commit the app made for this plan, or null.
export function addedCheck(db: Database, planId: string): AddedCheck | null {
  const payload = latestTaskEvent(db, `plan:${planId}`, "check_added")?.payload;
  const { commit, base } = payload ?? {};
  return typeof commit === "string" && typeof base === "string" ? { commit, base } : null;
}

// Outside refs/heads: it is no branch, and keeps git from clearing the commit away.
const keepRef = (planId: string) => `refs/agent-control-room/check/${planId}`;

// The content of package.json in a commit, null if there is none. A link or a folder of that name is refused.
function packageIn(repo: PlanRepo, commit: string): string | null {
  const listed = planGit(repo, ["ls-tree", "-z", commit, "--", "package.json"]);
  if (listed === "") return null;
  if (!/^100(644|755) blob /.test(listed)) throw new Error(UNREADABLE_PACKAGE);
  const shown = runGit(repo.projectDir, ["cat-file", "blob", `${commit}:package.json`], {
    hooksDir: repo.emptyHooksDir,
  });
  if (shown.status !== 0) throw new Error(UNREADABLE_PACKAGE);
  return shown.stdout;
}

// Makes the commit on top of `base` in a folder of the app's own. Null if `base` has a check already.
export function commitCheck(repo: PlanRepo, base: string, scratchDir: string): string | null {
  const content = withCheck(packageIn(repo, base));
  if (content === null) return null;
  mkdirSync(scratchDir, { recursive: true });
  const folder = join(scratchDir, `lead-${randomUUID()}`); // a name clean-up.ts knows
  const place = { worktreesRoot: scratchDir, emptyHooksDir: repo.emptyHooksDir };
  addDetachedWorktree(repo.projectDir, folder, base, place);
  try {
    const file = join(folder, "package.json");
    if (lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(UNREADABLE_PACKAGE);
    writeFileSync(file, content);
    const git = (args: string[]) => gitIn(folder, ["-c", "core.autocrlf=false", ...args], repo.emptyHooksDir);
    git(["add", "--force", "--", "package.json"]);
    const message = `${ADDED_CHECK_NOTE}\n\nIt is in your project only after your final OK.`;
    git([...COMMIT_CONFIG, "commit", "--quiet", "--no-verify", "--no-gpg-sign", "-m", message]);
    if (readFileSync(file, "utf8") !== content) throw new Error(OTHER_CHECK);
    return git(["rev-parse", "HEAD"]).trim();
  } finally {
    discardWorktree(repo.projectDir, folder, place);
  }
}

export function saveAddedCheck(db: Database, repo: PlanRepo, planId: string, added: AddedCheck): void {
  planGit(repo, ["update-ref", "--no-deref", keepRef(planId), added.commit]);
  saveEvent(db, { type: "check_added", taskId: `plan:${planId}`, payload: { planId, ...added } });
}

// A step that was built and then stopped only because its project had no check: the finished work is put on
// top of the app's own check, so that nothing is built again. Only when the work did not touch package.json
// and nothing can be running in its folder. False: it cannot be done that way.
export function moveOntoCheck(db: Database, task: Task, repo: PlanRepo, scratchDir: string): boolean {
  const work = latestSubmission(db, task.id);
  const started = latestTaskEvent(db, task.id, "task_started");
  const { worktreePath, planId } = task;
  if (work === null || started === null || worktreePath === null || planId === null) return false;
  if (work.mayStillRun || hasCheckScript(repo, work.baseCommit)) return false;
  if (filesBetween(repo, work.baseCommit, work.commit).includes("package.json")) return false;
  if (gitLinkProblem(worktreePath, work.gitLink) !== null || findNestedGit(worktreePath) !== null)
    return false;
  const git = (args: string[]) =>
    gitIn(worktreePath, ["-c", "core.autocrlf=false", ...args], repo.emptyHooksDir);
  if (git(["rev-parse", "HEAD"]).trim() !== work.commit) return false;
  const earlier = addedCheck(db, planId);
  const base =
    earlier?.base === work.baseCommit ? earlier.commit : commitCheck(repo, work.baseCommit, scratchDir);
  if (base === null) return false;
  if (earlier === null) saveAddedCheck(db, repo, planId, { commit: base, base: work.baseCommit });
  git(["reset", "--quiet", "--soft", base]);
  const file = join(worktreePath, "package.json");
  if (lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) return false;
  writeFileSync(file, packageIn(repo, base)!);
  git(["add", "--force", "--", "package.json"]);
  const message = `Task ${task.id}\n\nThe same work, on top of the check the app added.`;
  git([...COMMIT_CONFIG, "commit", "--quiet", "--no-verify", "--no-gpg-sign", "-m", message]);
  const commit = git(["rev-parse", "HEAD"]).trim();
  const facts = { baseCommit: base, commit, resumable: true };
  saveEvent(db, { type: "task_started", taskId: task.id, payload: { ...started.payload, baseCommit: base } });
  saveEvent(db, { type: "task_submitted", taskId: task.id, payload: facts });
  return true;
}
