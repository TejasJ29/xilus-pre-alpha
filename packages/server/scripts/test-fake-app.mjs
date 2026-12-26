/* eslint-disable security/detect-non-literal-fs-filename -- a test's own temporary folders */
// Stands in for packages/server/src/main.ts in the tests of the stable versions. It does what matters
// there: the lock on the data folder, the migrations of its own version, the start line with a token,
// the message channel, an orderly stop. `behaviour.json` next to it says how it misbehaves.
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import console from "node:console";
import { createServer } from "node:http";
import { join } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { setInterval, setTimeout } from "node:timers";
import { answerStarter, settingsExitCode } from "./starter-channel.ts";

const { label, mode } = JSON.parse(readFileSync(join(import.meta.dirname, "behaviour.json"), "utf8"));
const dataDir = process.env.ACR_DATA_DIR;
mkdirSync(dataDir, { recursive: true });
const note = (what) => appendFileSync(join(dataDir, "app.log"), `${what} ${label} ${process.pid}\n`);

if (mode === "dies") throw new Error("this version is broken");
const lock = new DatabaseSync(join(dataDir, "app.lock"));
try {
  lock.exec("BEGIN EXCLUSIVE");
} catch {
  console.error("Another copy of the app is already using this data folder.");
  process.exit(settingsExitCode());
}
if (mode === "setting") process.exit(settingsExitCode());

const db = new DatabaseSync(join(dataDir, "app.db"));
db.exec("PRAGMA journal_mode = WAL");
db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL)");
const applied = db.prepare("SELECT version FROM schema_migrations").all();
const migrations = join(import.meta.dirname, "..", "..", "core", "src", "storage", "migrations");
for (const file of readdirSync(migrations).sort()) {
  if (applied.some((row) => row.version === file)) continue;
  db.exec(readFileSync(join(migrations, file), "utf8"));
  db.prepare("INSERT INTO schema_migrations VALUES (?, 'now')").run(file);
}
db.prepare("INSERT INTO notes VALUES (?)").run(`started ${label}`);
note("start");
if (mode === "hangs") setInterval(() => {}, 1000);
else {
  const server = createServer((_, response) => response.end("ok"));
  server.listen(0, "127.0.0.1", () => {
    const { port } = server.address();
    console.log(`http://127.0.0.1:${port}/#token=SECRET-${label}-TOKEN`);
    console.log(`project ${process.env.ACR_PROJECT_DIR} model ${process.env.ACR_PLAN_MODEL}`);
    let stopping = false;
    const shutDown = () => {
      if (stopping) return;
      stopping = true;
      note("stop");
      db.close();
      lock.close();
      process.exit(0);
    };
    process.on("SIGINT", shutDown);
    process.on("SIGTERM", shutDown);
    // The test makes this file to say that an agent is running.
    const running = () => (existsSync(join(dataDir, "busy")) ? ["1 task"] : []);
    answerStarter({ running, shutDown }, port);
    if (mode === "dies later") setTimeout(() => process.exit(3), 300);
  });
}
