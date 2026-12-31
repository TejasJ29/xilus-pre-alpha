// Opens the SQLite database and brings its schema up to date.
// The rest of the app never writes SQL itself; it calls the functions in
// events.ts and tasks.ts (SPEC section 12).
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type Database = DatabaseSync;

const MIGRATIONS_DIR = join(import.meta.dirname, "migrations");
const SQLITE_BUSY = 5;

// path: a file path, or ":memory:" for a throwaway database (used by tests).
export function openDatabase(path: string): Database {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA foreign_keys = ON;");
  if (path !== ":memory:") {
    // WAL lets the dashboard read while an agent's events are being written.
    db.exec("PRAGMA journal_mode = WAL;");
    // Every commit reaches the disk before it counts, so a power cut loses nothing that was saved.
    db.exec("PRAGMA synchronous = FULL;");
  }
  try {
    applyMigrations(db);
  } catch (err) {
    db.close();
    throw err;
  }
  return db;
}

// The database holds migrations this version of the app does not have: a newer version made them.
// Working on it anyway could lose or damage data. Versions from before 2026-12-23 do not look.
export class NewerDatabaseError extends Error {
  constructor(migrations: string[]) {
    super(
      `The database was changed by a newer version of the app (${migrations.join(", ")}), and this ` +
        "version cannot work with it. Start the newer version. Nothing was changed.",
    );
  }
}

// Makes sure only one copy of the app uses a data folder. The lock is an open transaction on a small
// file of its own, so the system releases it even if the app crashes: there is no stale lock to
// clean up. Returns null if another copy holds it. Keep the result; closing it gives the lock back.
export function lockDataDir(dataDir: string): { release: () => void } | null {
  const lock = new DatabaseSync(join(dataDir, "app.lock"));
  try {
    lock.exec("BEGIN EXCLUSIVE");
  } catch (err) {
    lock.close();
    if ((err as { errcode?: number }).errcode === SQLITE_BUSY) return null;
    throw err;
  }
  return { release: () => lock.close() };
}

// Migrations are numbered .sql files (001_init.sql, 002_...). Each runs once,
// in order, inside a transaction, and is recorded so it never runs again.
function applyMigrations(db: Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version    TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL
  );`);
  const applied = new Set(
    db
      .prepare("SELECT version FROM schema_migrations")
      .all()
      .map((row) => String(row.version)),
  );
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((name) => /^\d{3}_[\w-]+\.sql$/.test(name))
    .sort();
  const unknown = [...applied].filter((version) => !files.includes(version)).sort();
  if (unknown.length > 0) throw new NewerDatabaseError(unknown);

  for (const file of files) {
    if (applied.has(file)) continue;
    // The file name comes from our own folder listing and matched the pattern above.
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8");
    inTransaction(db, () => {
      db.exec(sql);
      db.prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)").run(
        file,
        new Date().toISOString(),
      );
    });
  }
}

// Runs fn so that either all of its writes happen or none do.
export function inTransaction<T>(db: Database, fn: () => T): T {
  db.exec("BEGIN");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}
