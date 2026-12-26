/* eslint-disable security/detect-non-literal-fs-filename -- only the switch file, whose path is fixed */
// Going back to an older stable version: used by rollback.mjs, and by stable-run.mjs when a new
// version does not start. Plain JavaScript with only Node's own modules (see stable-files.mjs).
//
// The rule: going back never returns to a version that was already left behind. Going back twice goes
// two versions back, so a second press can never flip to the broken version. To go forward again,
// make a new release.
import { existsSync, renameSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  appliedMigrations,
  backupName,
  findBackup,
  missingFrom,
  putBackupInPlace,
  takeDataLock,
} from "./stable-database.mjs";
import {
  dataDirOf,
  describeVersion,
  fileStamp,
  listVersionDirs,
  listVersions,
  numberOf,
  readSwitch,
  readVersion,
  StableError,
  takeVersionLock,
  timeText,
  versionProblem,
  writeSwitch,
} from "./stable-files.mjs";

const DATA_WAIT_MS = 90_000; // the app may need a moment to stop its agents

// What a version cannot work with in the database, and the backup that would help.
function databasePlan(dataDir, target, info) {
  const unknown = missingFrom(info.migrations, appliedMigrations(dataDir));
  if (unknown.length === 0) return { ok: true, database: null };
  const found = findBackup(dataDir, info.migrations);
  if (found === null) {
    const what = `the database was changed by a newer version (${unknown.join(", ")})`;
    const reason = `${what}, release ${numberOf(target)} cannot work with that, and there is no backup from before it`;
    const forward = "To keep everything, make a release of the newer version: npm run release";
    return { ok: false, reason: `${reason}. Nothing was changed. ${forward}` };
  }
  const aside = `app-set-aside-${fileStamp(new Date())}`;
  return { ok: true, database: { unknown, found, pending: { dataDir, backup: found.file, aside } } };
}

// Works out where to go back to. Changes nothing. The caller holds the release lock.
// `dataDir` is only given by the starter, which knows the folder it uses.
export function planBack(paths, dataDir) {
  const now = readSwitch(paths);
  // A rollback that was cut off before the database was in place. It is planned anew, with a new
  // question: the yes was for the database as it was then, and it may have been used since.
  const cutOff = now.ok ? now.state.database : null;
  const state = now.ok ? { ...now.state, database: null } : null;
  const folder = dataDir ?? dataDirOf(paths.root, state?.dataDir);
  const skipped = [];
  const intact = (name) => {
    const problem = versionProblem(paths, name);
    if (problem !== null) skipped.push(`release ${numberOf(name)} is left out: ${problem}`);
    return problem === null;
  };

  // The current version may only be stopped by a database that a newer one changed. Then that is what
  // has to be put right, not the version.
  if (state !== null && (dataDir === undefined || cutOff !== null)) {
    const current = readVersion(paths, state.current);
    const stopped = () => missingFrom(current.info.migrations, appliedMigrations(folder)).length > 0;
    if (current.ok && (cutOff !== null || stopped())) {
      if (intact(state.current)) {
        const db = databasePlan(folder, state.current, current.info);
        if (!db.ok) return db;
        // The same name, so that a copy that was already kept aside is not made twice.
        if (db.database !== null && cutOff !== null) db.database.pending.aside = cutOff.aside;
        const pending = db.database?.pending ?? null;
        const next = { ...state, kind: "rollback", dataDir: folder, database: pending };
        return {
          ok: true,
          repair: true,
          cutOff: cutOff !== null,
          from: null,
          to: state.current,
          skipped,
          next,
          ...db,
        };
      }
    }
  }

  const left = state === null ? [] : [...new Set([...state.leftBehind, state.current])];
  const older = listVersions(paths).filter(
    (name) => !left.includes(name) && (state === null || numberOf(name) < numberOf(state.current)),
  );
  // `previous` first; it is the newest of the older ones except after a release that never started.
  if (older.includes(state?.previous)) older.sort((a, b) => (b === state.previous) - (a === state.previous));
  const to = older.find(intact);
  if (to === undefined) {
    const why = skipped.length > 0 ? ` (${skipped.join("; ")})` : "";
    const forward = "To go forward, make a new release: npm run release";
    return { ok: false, reason: `there is no older stable version to go back to${why}. ${forward}` };
  }
  const { info } = readVersion(paths, to);
  const db = databasePlan(folder, to, info);
  if (!db.ok) return db;
  const next = {
    format: 1,
    kind: "rollback",
    current: to,
    previous: older.find((name) => numberOf(name) < numberOf(to)) ?? null,
    last: state?.last ?? Math.max(...listVersionDirs(paths).map(numberOf)),
    confirmed: true, // so that a failure is reported and does not go back further by itself
    leftBehind: left,
    dataDir: folder,
    database: db.database?.pending ?? null,
  };
  return { ok: true, from: state?.current ?? null, to, skipped, next, ...db };
}

// The plan in words, before anything is done.
export function describeBack(paths, plan) {
  const { to, database } = plan;
  const lines = [...plan.skipped];
  if (plan.cutOff)
    lines.push(`An earlier rollback to release ${numberOf(to)} was cut off. This finishes it.`);
  if (plan.from !== null) lines.push(`Current now:   ${describeVersion(paths, plan.from)}`);
  lines.push(`${plan.from === null ? "Current:      " : "Goes back to: "} ${describeVersion(paths, to)}`);
  if (plan.repair) lines.push("The version stays the same this time; only the database is put right.");
  else if (plan.from === null) {
    lines.push("The switch file is missing or damaged, so the newest whole version is made the current one.");
  }
  if (database === null) {
    lines.push("Database:      stays as it is; that version knows everything in it.");
    return lines;
  }
  const { unknown, found, pending } = database;
  const made = timeText(found.madeAt);
  const aside = join(pending.dataDir, `${pending.aside}.db`);
  const orNext = existsSync(aside) ? " (with -2 or higher if that one is older)" : "";
  lines.push(
    "",
    `ATTENTION, the database: a newer version changed it (${unknown.join(", ")}), and`,
    `release ${numberOf(to)} cannot work with that. So the backup of ${made}, from before release ${found.number}, is used.`,
    `  - What happened after ${made} will NOT be visible: plans, tasks, chats, log.`,
    `  - It is not deleted. The present database is kept as ${aside}${orNext}`,
  );
  return lines;
}

// True if some version was started by stable.mjs and still runs.
function starterRuns(paths) {
  return listVersionDirs(paths).some((name) => {
    const lock = takeVersionLock(paths, name, false);
    lock?.release();
    return lock === null;
  });
}

// Puts the database in place that the switch file asks for, then allows the start. The caller holds
// the release lock.
export async function finishDatabase(paths, log, options = {}) {
  const { waitMs = DATA_WAIT_MS, stopped = () => false, onStep = () => {} } = options;
  const { state } = readSwitch(paths);
  if (state === undefined || state.database === null) return;
  const end = Date.now() + waitMs;
  let lock = takeDataLock(state.database.dataDir);
  if (lock === null) log("Waiting until the running app has stopped, to put the database in place.");
  while (lock === null) {
    if (Date.now() > end || stopped()) {
      const how = "Close it, then run the rollback again: it goes on where it stopped";
      throw new StableError(
        `a copy of the app still uses the data folder ${state.database.dataDir}. ${how}.`,
      );
    }
    await sleep(100);
    lock = takeDataLock(state.database.dataDir);
  }
  try {
    putBackupInPlace(state.database, onStep);
    writeSwitch(paths, { ...state, database: null });
  } finally {
    lock.release();
  }
  log("The database from the backup is in place.");
}

// Does what planBack worked out. A crash at any point leaves either everything as it was, or a switch
// file that says what is still to be done. Then nothing starts until rollback.mjs has asked again.
// `options`: see finishDatabase; tests use onStep to end the program at an exact point.
export async function goBack(paths, plan, log, options = {}) {
  if (plan.next.database !== null) {
    const lock = takeDataLock(plan.next.dataDir);
    lock?.release();
    if (lock === null && !starterRuns(paths)) {
      const how = "and it was not started with npm run stable. Close it first; nothing was changed";
      throw new StableError(`a copy of the app uses the data folder, ${how}.`);
    }
  }
  // Kept for a look later: nobody knows any more what it said.
  if (plan.from === null && existsSync(paths.switchFile) && !readSwitch(paths).ok) {
    renameSync(paths.switchFile, `${paths.switchFile}.broken-${fileStamp(new Date())}`);
  }
  writeSwitch(paths, plan.next);
  options.onStep?.("switched");
  await finishDatabase(paths, log, options);
}

// For the starter: goes back without a question. It may only put a backup in place that it made itself
// right before the failed version began (`savedJustNow`). The one made with the release can be days
// older than the work in the database, so that needs the user's OK.
export function planBackByItself(paths, dataDir, savedJustNow) {
  const plan = planBack(paths, dataDir);
  if (!plan.ok || plan.database === null) return plan;
  if (savedJustNow && plan.database.found.file === backupName(plan.from)) return plan;
  const reason = "the older version needs an older copy of your database, and that needs your OK";
  return { ok: false, reason: `${reason}. Run: npm run rollback` };
}
