/* eslint-disable security/detect-non-literal-fs-filename -- paths are the data folder plus fixed or checked names */
// The app's database when versions change: backups, and putting one back.
// Plain JavaScript with only Node's own modules (see stable-files.mjs).
import { createHash } from "node:crypto";
import {
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import {
  BACKUP_NAME,
  fileTime,
  flushFile,
  messageOf,
  replaceFile,
  StableError,
  takeLock,
} from "./stable-files.mjs";

const databaseFile = (dataDir) => join(dataDir, "app.db");
const backupsDir = (dataDir) => join(dataDir, "backups");
export const backupName = (version) => `before-release-${version}.db`;
export const backupFile = (dataDir, version) => join(backupsDir(dataDir), backupName(version));

// The same lock as lockDataDir in core/src/storage/db.ts: whoever holds it is the only one that uses
// the data folder.
export function takeDataLock(dataDir) {
  mkdirSync(dataDir, { recursive: true });
  return takeLock(join(dataDir, "app.lock"));
}

function open(file) {
  const db = new DatabaseSync(file);
  db.exec("PRAGMA busy_timeout = 5000;");
  return db;
}

function migrationsIn(db) {
  const table = db.prepare("SELECT name FROM sqlite_master WHERE name = 'schema_migrations'").get();
  if (table === undefined) return [];
  return db
    .prepare("SELECT version FROM schema_migrations ORDER BY version")
    .all()
    .map((row) => String(row.version));
}

function readMigrations(file) {
  try {
    const db = open(file);
    try {
      return migrationsIn(db);
    } finally {
      db.close();
    }
  } catch (err) {
    throw new StableError(`the database ${file} cannot be read: ${messageOf(err)}`);
  }
}

// The migrations the app's database has had. Empty without a database.
export function appliedMigrations(dataDir) {
  const file = databaseFile(dataDir);
  return existsSync(file) ? readMigrations(file) : [];
}

export const hasDatabase = (dataDir) => existsSync(databaseFile(dataDir));

export const missingFrom = (known, applied) => applied.filter((file) => !known.includes(file));

// Saves the database as it is now, also while the app runs and writes. SQLite's own backup: copying
// the file would miss what is still in its write-ahead log (app.db-wal). Without a database the backup
// is an empty one, which stands for "there was nothing yet". Replaces an earlier backup for this
// version in one step.
export async function makeBackup(dataDir, version) {
  const target = backupFile(dataDir, version);
  const partial = `${target}.partial`;
  try {
    mkdirSync(backupsDir(dataDir), { recursive: true });
    removeWithSideFiles(partial);
    if (hasDatabase(dataDir)) {
      const source = open(databaseFile(dataDir));
      try {
        // All pages in one step, so that a busy app cannot make it start again and again.
        await backup(source, partial, { rate: 1_000_000_000 });
      } finally {
        source.close();
      }
    }
    const copy = open(partial);
    try {
      oneFile(copy);
      const { integrity_check: verdict } = copy.prepare("PRAGMA integrity_check").get();
      if (verdict !== "ok") throw new Error(`the copy is damaged (${verdict})`);
    } finally {
      copy.close();
    }
    flushFile(partial);
    replaceFile(partial, target);
  } catch (err) {
    if (existsSync(partial)) removeWithSideFiles(partial);
    throw new StableError(`the database could not be backed up: ${messageOf(err)}`);
  }
}

export function removeBackup(dataDir, version) {
  removeWithSideFiles(backupFile(dataDir, version));
}

// Deletes old backups: they hold everything the app knew then. The newest ones stay, and for every
// version that is still there the one that going back to it would use. `known`: the migrations of each of
// those versions. Returns the names of what was deleted.
export function removeOldBackups(dataDir, keep, known) {
  // Every file is read only once: another program may hold it for a moment, and a second look could then
  // give another answer.
  const files = listBackups(dataDir).map((file) => ({ file, applied: tryMigrations(dataDir, file) }));
  const needed = new Set();
  for (const migrations of known) {
    for (const { file, applied } of files) {
      const fits = applied !== null && missingFrom(migrations, applied).length === 0;
      // One that cannot be read now may be the right one.
      if (fits || applied === null) needed.add(file);
      if (fits) break;
    }
  }
  const old = files.slice(keep).flatMap(({ file }) => (needed.has(file) ? [] : [file]));
  for (const file of old) removeWithSideFiles(join(backupsDir(dataDir), file));
  return old;
}

function tryMigrations(dataDir, file) {
  try {
    return readMigrations(join(backupsDir(dataDir), file));
  } catch {
    return null;
  }
}

function removeWithSideFiles(file) {
  for (const end of ["", "-wal", "-shm", "-journal"]) rmSync(file + end, { force: true });
}

// Brings everything from the write-ahead log into the file, so that the file alone is complete.
function oneFile(db) {
  const { journal_mode: mode } = db.prepare("PRAGMA journal_mode = DELETE").get();
  if (mode !== "delete") throw new Error("another program uses the database");
}

const numberIn = (file) => Number(BACKUP_NAME.exec(file)[1]);

// Newest first.
function listBackups(dataDir) {
  const dir = backupsDir(dataDir);
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && BACKUP_NAME.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => numberIn(b) - numberIn(a) || fileTime(join(dir, b)) - fileTime(join(dir, a)));
}

// The newest backup that a version with these migrations can work with, or null.
export function findBackup(dataDir, knownMigrations) {
  for (const file of listBackups(dataDir)) {
    const applied = tryMigrations(dataDir, file);
    if (applied === null) continue; // a damaged backup is no backup
    if (missingFrom(knownMigrations, applied).length === 0) {
      return { file, number: numberIn(file), madeAt: fileTime(join(backupsDir(dataDir), file)) };
    }
  }
  return null;
}

const hashOf = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");

function copyWhole(from, to) {
  const partial = `${to}.partial`;
  rmSync(partial, { force: true });
  copyFileSync(from, partial, constants.COPYFILE_EXCL);
  flushFile(partial);
  replaceFile(partial, to);
}

// Keeps the present database under a name of its own, then puts the backup in its place. The caller
// holds the data folder's lock. Can be cut off anywhere and run again: the present database is only
// replaced once a whole copy of it exists, and by one rename, so there is always a whole app.db.
export function putBackupInPlace({ dataDir, backup: name, aside }, onStep = () => {}) {
  const present = databaseFile(dataDir);
  const saved = join(backupsDir(dataDir), name);
  if (!existsSync(saved)) throw new StableError(`the backup ${saved} is missing`);
  if (existsSync(present)) {
    if (!lstatSync(present).isFile()) throw new StableError(`${present} is a link; move it by hand`);
    const db = open(present);
    try {
      oneFile(db);
    } finally {
      db.close();
    }
    for (const end of ["-wal", "-shm"]) {
      // Left next to another database, this file would damage it.
      if (existsSync(present + end)) throw new StableError(`${present + end} is still in use`);
    }
    if (hashOf(present) === hashOf(saved)) return; // done before a crash
    keepAside(dataDir, present, aside);
    onStep("kept aside");
  }
  copyWhole(saved, present);
  onStep("replaced");
}

// Never overwrites one that is there, unless it is the same.
function keepAside(dataDir, present, aside) {
  for (let i = 1; ; i++) {
    const target = join(dataDir, i === 1 ? `${aside}.db` : `${aside}-${i}.db`);
    if (!existsSync(target)) return copyWhole(present, target);
    if (hashOf(target) === hashOf(present)) return; // kept before a crash
  }
}
