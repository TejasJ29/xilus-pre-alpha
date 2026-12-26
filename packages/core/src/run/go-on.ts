// Unfinished business in a task's folder. A paused task goes on: a new run of its agent in the same folder, with the unfinished files. The app
// keeps no conversations of Claude Code, so the agent gets its last words from the event log instead.
import type { Database } from "../storage/db.ts";
import { commitToFix, startedFrom, type FolderWork } from "../storage/pauses.ts";
import type { AllowedWork } from "../storage/secrets.ts";
import type { Task } from "../storage/tasks.ts";
import {
  buildAgain,
  SecretsFound,
  settle,
  stopText,
  submitWork,
  type AgainJob,
  type BuildConfig,
  type BuildControl,
} from "./build-task.ts";
import { BRANCH_MOVED, branchCommit, checkFolder } from "./check-work.ts";
import { shortReason } from "./findings.ts";

// Throws with a readable reason when the agent must not work in the folder again.
function readJob(
  db: Database,
  task: Task,
  goOnWith: FolderWork,
  projectDir: string,
  config: BuildConfig,
): AgainJob {
  const from = startedFrom(db, task.id);
  const { branch, worktreePath } = task;
  const previousCommit = goOnWith.kind === "fix" ? commitToFix(db, task.id) : undefined;
  if (from === null || branch === null || worktreePath === null) {
    throw new Error("the log does not say where its folder is");
  }
  if (goOnWith.kind === "fix" && previousCommit === undefined) {
    throw new Error("the log does not say which work to correct");
  }
  const folder = { ...from, branch, worktreePath };
  checkFolder(folder);
  const tip = branchCommit(projectDir, branch, config.emptyHooksDir);
  if (tip !== (previousCommit ?? from.baseCommit)) throw new Error(BRANCH_MOVED);
  if (goOnWith.kind === "build") return { folder, wasPaused: true };
  const { round, from: who, findings } = goOnWith;
  return { folder, previousCommit, fix: { round, from: who, findings }, wasPaused: true };
}

// Why the task cannot go on in its folder, or null.
export function folderProblem(...job: Parameters<typeof readJob>): string | null {
  try {
    readJob(...job);
    return null;
  } catch (err) {
    return shortReason(err);
  }
}

// `task` has just been moved from 'blocked' back to where it was. True if work was handed in.
export function goOnInFolder(
  db: Database,
  task: Task,
  goOnWith: FolderWork,
  projectDir: string,
  config: BuildConfig,
  control: BuildControl,
): Promise<boolean> {
  return settle(db, task, control, async () => {
    // Read again: the job begins a little later than the first look.
    const job = readJob(db, task, goOnWith, projectDir, config);
    if (control.stopped) throw new Error(stopText(control));
    await buildAgain(db, task, config, control, job);
  });
}

// Hands in what the agent left, without another run: the user said that what stopped it is not secret.
// Everything is looked at again, because the files may have changed since.
export function submitAsItIs(
  db: Database,
  task: Task,
  { goOnWith, payload }: AllowedWork,
  projectDir: string,
  config: BuildConfig,
  control: BuildControl,
): Promise<boolean> {
  return settle(db, task, control, async () => {
    try {
      const job = readJob(db, task, goOnWith, projectDir, config);
      if (control.stopped) throw new Error(stopText(control));
      submitWork(db, config, control, task, job, goOnWith);
    } catch (err) {
      if (err instanceof SecretsFound) throw err;
      // For example a virus scanner held a file for a moment. The user can say it again, so that the
      // finished work is not lost.
      throw new SecretsFound(shortReason(err), payload);
    }
  });
}
