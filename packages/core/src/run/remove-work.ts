// Removes the worktree folders of a cancelled task. Branches and events are kept (SPEC section 4).
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { clean } from "../runner/redact.ts";
import { discardWorktree } from "../worktree.ts";
import { folderName } from "./build-task.ts";

export type TaskFolders = {
  projectDir: string;
  worktreesRoot: string;
  emptyHooksDir?: string;
  taskId: string;
  tries: number; // every try had its own folder
  keep: boolean; // remove nothing, only say whether something is there
};

// The names come from the task id and try number, not from a stored path, so only this task's own
// folders can ever be removed. Returns false if any folder is still there.
export function removeTaskFolders(folders: TaskFolders): boolean {
  const { projectDir, worktreesRoot, emptyHooksDir, taskId, tries, keep } = folders;
  let allGone = true;
  for (let attempt = 1; attempt <= tries; attempt++) {
    const path = join(worktreesRoot, folderName(taskId, attempt));
    try {
      const gone = keep
        ? // eslint-disable-next-line security/detect-non-literal-fs-filename -- our own worktrees folder
          lstatSync(path, { throwIfNoEntry: false }) === undefined
        : discardWorktree(projectDir, path, { worktreesRoot, emptyHooksDir });
      if (!gone) allGone = false;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`could not remove a worktree of task ${taskId}: ${clean(message, 200)}`);
      allGone = false;
    }
  }
  return allGone;
}
