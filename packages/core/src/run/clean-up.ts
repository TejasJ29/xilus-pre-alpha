// Removes folders that earlier runs of the app left behind: copies for the lead, checks and reviews,
// settings of agents, and folders of tasks that are over. They stayed because the app died, or because a program might still have used them.
import { existsSync, readdirSync, statSync } from "node:fs";
import { uptime } from "node:os";
import { join } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { agentSettingsRoot } from "./build-task.ts";
import { shortReason } from "./findings.ts";
import { removeTaskFolders } from "./remove-work.ts";
import type { Database } from "../storage/db.ts";
import { getPlan, listProjectDirs } from "../storage/plans.ts";
import { countRetries, listTasksOverBefore } from "../storage/tasks.ts";
import { removeFolder } from "../remove-folder.ts";
import { discardWorktree, listWorktrees } from "../worktree.ts";

// The clock of the computer may have been corrected since it started, also by a whole time zone.
const MARGIN_MS = 24 * 60 * 60_000;
// The app cannot do anything else while a folder is being removed.
const TIME_LIMIT_MS = 30_000;

// Nobody can say if a program of an earlier run is still alive, but none outlives a restart of the
// computer. So only what is older than that is removed; the rest waits for a later start.
export const computerStart = () => new Date(Date.now() - uptime() * 1000 - MARGIN_MS);

const UUID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const CHECK_FOLDER = new RegExp(`^(?:review-|lead-)?${UUID}$`); // see hard-gate.ts, check-steps.ts and run-planning.ts

const SETTINGS_FOLDER = new RegExp(`^${UUID}(?:-\\d+)?$`); // the names of task folders, see folderName

export type CleanUpPlaces = { scratchDir: string; worktreesRoot: string; emptyHooksDir?: string };
export type CleanUpExtras = {
  isStopped?: () => boolean; // the app is closing
  // Only tests change these.
  startedAt?: Date;
  timeLimitMs?: number;
};

// Call once after the start, when the app is ready: it can take long. One folder at a time, so that the
// app answers in between; what is left after the time limit waits for the next start. Never rejects.
// Resolves with how many copies and tasks were cleaned up.
export async function removeOldFolders(
  db: Database,
  places: CleanUpPlaces,
  extras: CleanUpExtras = {},
): Promise<number> {
  const { isStopped = () => false, startedAt = computerStart(), timeLimitMs = TIME_LIMIT_MS } = extras;
  const end = performance.now() + timeLimitMs;
  let count = 0;
  for (const listJobs of [settingsFolderJobs, checkFolderJobs, taskFolderJobs]) {
    let jobs: Job[] = [];
    attempt("old folders", () => {
      jobs = listJobs(db, places, startedAt);
      return true;
    });
    for (const { what, remove } of jobs) {
      await nextTurn();
      if (isStopped() || performance.now() >= end) return count;
      if (attempt(what, remove)) count++;
    }
  }
  return count;
}

type Job = { what: string; remove: () => boolean };

function attempt(what: string, work: () => boolean): boolean {
  try {
    if (work()) return true;
    console.error(`could not remove ${what}`);
  } catch (err) {
    console.error(`could not remove ${what}: ${shortReason(err)}`);
  }
  return false;
}

function oldFolders(parent: string, names: RegExp, startedAt: Date): string[] {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the app's own data folder
  if (!statSync(parent, { throwIfNoEntry: false })?.isDirectory()) return [];
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- same folder
  return readdirSync(parent, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && names.test(entry.name))
    .map((entry) => entry.name)
    .filter((name) => {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- listed just now
      const info = statSync(join(parent, name), { throwIfNoEntry: false });
      return info !== undefined && Math.max(info.birthtimeMs, info.ctimeMs) < startedAt.getTime();
    });
}

// A run removes its own folder. After a hard end it stays, with the agent's whole conversation in it, in
// which no secrets are hidden.
function settingsFolderJobs(_db: Database, { worktreesRoot }: CleanUpPlaces, startedAt: Date): Job[] {
  const root = agentSettingsRoot(worktreesRoot);
  return oldFolders(root, SETTINGS_FOLDER, startedAt).map((name) => ({
    what: `the settings folder ${name}`,
    remove() {
      removeFolder(join(root, name), 5); // never goes through a link
      return true;
    },
  }));
}

function checkFolderJobs(db: Database, places: CleanUpPlaces, startedAt: Date): Job[] {
  const { scratchDir, emptyHooksDir } = places;
  const names = oldFolders(scratchDir, CHECK_FOLDER, startedAt);
  if (names.length === 0) return [];
  // Git has to forget the folder too, so the project it belongs to is needed. The folder itself could say
  // that, but the checks may have changed it.
  let isUnsure = false;
  const projects = listProjectDirs(db).flatMap((projectDir) => {
    try {
      return [{ projectDir, known: listWorktrees(projectDir, emptyHooksDir) }];
    } catch {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- a project the user chose
      if (existsSync(projectDir)) isUnsure = true; // else it was moved or deleted since
      return [];
    }
  });
  return names.flatMap((name) => {
    const owner =
      projects.find(({ known }) => known.includes(name)) ?? (isUnsure ? undefined : projects.at(0));
    if (owner === undefined) return [];
    const place = { worktreesRoot: scratchDir, emptyHooksDir };
    const remove = () => discardWorktree(owner.projectDir, join(scratchDir, name), place);
    return [{ what: `the old folder ${name}`, remove }];
  });
}

function taskFolderJobs(db: Database, places: CleanUpPlaces, startedAt: Date): Job[] {
  const { worktreesRoot, emptyHooksDir } = places;
  return listTasksOverBefore(db, startedAt).flatMap(({ id, planId }) => {
    const projectDir = planId === null ? undefined : getPlan(db, planId)?.projectDir;
    if (projectDir === undefined) return [];
    const tries = 1 + countRetries(db, id);
    const folders = { projectDir, worktreesRoot, emptyHooksDir, taskId: id, tries };
    if (removeTaskFolders({ ...folders, keep: true })) return []; // nothing is there: the usual case
    const remove = () => removeTaskFolders({ ...folders, keep: false });
    return [{ what: `the folders of task ${id}`, remove }];
  });
}
