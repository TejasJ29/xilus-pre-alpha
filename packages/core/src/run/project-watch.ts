// Notices what happens to the project and to the app's database behind the app's back while checks run.
// The checks are code an agent wrote, and they run with the user's rights. Nothing here can tell them
// from the user, who may work in the project at the same time. So a change is no accusation: the work
// has not passed, the user reads what changed, and can check again.
//
// Left out on purpose: the open branch and its commits. Switching branches and committing next to a
// check is normal life, and whatever a new plan starts from is listed before its final OK.
import type { Database } from "../storage/db.ts";
import { dataVersion } from "../storage/foreign-writes.ts";
import { appMovedMain } from "../storage/plan-final.ts";
import type { PlanRepo } from "./plan-branch.ts";
import { lastMove, readTarget, settingsParts } from "./plan-target.ts";

export type ProjectMark = {
  // Null if the project has no usable main branch.
  main: { branch: string; tip: string; lastMove: string } | null;
  settings: Record<string, string>;
  foreignWrites: number;
};

export function markProject(db: Database, repo: PlanRepo): ProjectMark {
  const target = readTarget(repo);
  const main = target.ok
    ? { branch: target.branch, tip: target.tip, lastMove: lastMove(repo, target.branch) }
    : null;
  return { main, settings: settingsParts(repo), foreignWrites: dataVersion(db) };
}

const short = (commit: string) => commit.slice(0, 12);

function mainChange(db: Database, before: ProjectMark["main"], now: ProjectMark["main"]): string | null {
  if (before === null) return now === null ? null : `a branch ${now.branch} (it is new)`;
  const { branch, tip } = before;
  if (now?.branch !== branch) return `${branch} (it was at ${short(tip)}, now it is gone or only a link)`;
  if (now.tip !== tip) {
    // Another plan may go into main, after the user's OK, while this one is checked.
    if (appMovedMain(db, tip, now.tip)) return null;
    return `${branch} (it was at ${short(tip)}, now it is at ${short(now.tip)})`;
  }
  // An empty log says nothing: git clears old entries by itself.
  const isMoved = now.lastMove !== "" && now.lastMove !== before.lastMove;
  return isMoved ? `${branch} (it was moved and put back)` : null;
}

function settingsChange(before: Record<string, string>, now: Record<string, string>): string | null {
  const names = [...new Set([...Object.keys(before), ...Object.keys(now)])].filter(
    // eslint-disable-next-line security/detect-object-injection -- names from settingsParts, only compared
    (name) => before[name] !== now[name],
  );
  if (names.length === 0) return null;
  const more = names.length > 4 ? ", ..." : "";
  return `the project's git settings (${names.slice(0, 4).join(", ")}${more})`;
}

// What happened to main alone since `before`, in words, or null.
export const changeOfMain = (db: Database, repo: PlanRepo, before: ProjectMark): string | null =>
  mainChange(db, before.main, markProject(db, repo).main);

// What changed since `before`, as a reason for the user, or null. `exceptMain`: the caller looks at main
// itself (changeOfMain).
export function projectChange(
  db: Database,
  repo: PlanRepo,
  before: ProjectMark,
  { exceptMain = false } = {},
): string | null {
  const now = markProject(db, repo);
  const changes = [
    now.foreignWrites === before.foreignWrites ? null : "the app's own database (something else wrote to it)",
    exceptMain ? null : mainChange(db, before.main, now.main),
    settingsChange(before.settings, now.settings),
  ].filter((change) => change !== null);
  if (changes.length === 0) return null;
  return `something changed during the checks, by you or maybe by the checks themselves; look at it, then check again: ${changes.join("; ")}`;
}
