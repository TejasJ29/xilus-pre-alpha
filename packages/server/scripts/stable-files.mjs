/* eslint-disable security/detect-non-literal-fs-filename -- every path is built from the project folder and a name checked by VERSION_NAME */
// What lies in `.release/`: the versions, the switch file that names the current one, and the locks.
//
// The stable-*.mjs files, stable.mjs and rollback.mjs must work when everything else is broken. So
// they are plain JavaScript, use only Node's own modules and each other, and a copy of them is kept
// in `.release/tools/`. Never import anything from the app here.
//
//   .release/
//     current.json              the switch: which version is current, which was before it
//     rollback.mjs, stable.mjs  one line each: they load the newest copy in tools/
//     tools/<name>/             the scripts, taken from a version that passed all checks
//     versions/<name>/          a whole copy of the app; <name> is <number>-<6 random characters>
//     locks/                    empty files that only carry locks
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";

// The random part makes sure that a new try never uses the folder of one that was cut off, in which
// a leftover program may still be writing.
export const VERSION_NAME = /^([1-9]\d{0,5})-[0-9a-f]{6}$/;
export const VERSION_FILE = ".release-version.json";
const FILES_FILE = ".release-files.json";
export const MAIN_FILE = join("packages", "server", "src", "main.ts");
export const SCRIPTS_DIR = join("packages", "server", "scripts");
export const TOOL_FILES = [
  "stable.mjs",
  "rollback.mjs",
  "stable-files.mjs",
  "stable-database.mjs",
  "stable-back.mjs",
  "stable-run.mjs",
];
const SQLITE_BUSY = 5;
const RETRY_FOR_MS = 3000;

// A problem the user is told about in one line, without a stack trace.
export class StableError extends Error {}

export const messageOf = (err) => (err instanceof Error ? err.message : String(err));

export function pathsOf(root) {
  const release = join(root, ".release");
  return {
    root,
    release,
    versions: join(release, "versions"),
    locks: join(release, "locks"),
    tools: join(release, "tools"),
    switchFile: join(release, "current.json"),
  };
}

export function numberOf(name) {
  const match = VERSION_NAME.exec(name);
  if (match === null) throw new StableError(`not the name of a version: ${JSON.stringify(name)}`);
  return Number(match[1]);
}

export function versionDir(paths, name) {
  numberOf(name); // refuses anything that could leave the folder
  return join(paths.versions, name);
}

// ---- Folders and links ----

const look = (path) => lstatSync(path, { throwIfNoEntry: false });

// A link (on Windows also a junction) could send our writing or deleting somewhere else.
function mustBeRealDir(path) {
  if (look(path)?.isDirectory() !== true) {
    throw new StableError(`${path} must be a normal folder, not a link or a file`);
  }
}

// Throws if a folder that is there is not a real one. Nothing is made.
export function checkReleaseDirs(paths) {
  for (const dir of [paths.release, paths.versions, paths.locks, paths.tools]) {
    if (look(dir) !== undefined) mustBeRealDir(dir);
  }
}

export function makeReleaseDirs(paths) {
  for (const dir of [paths.release, paths.versions, paths.locks, paths.tools]) {
    if (look(dir) === undefined) mkdirSync(dir);
    mustBeRealDir(dir);
  }
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// On Windows a virus scanner can hold a file for a moment. Everything else fails at once.
function withRetry(work) {
  const end = Date.now() + RETRY_FOR_MS;
  for (;;) {
    try {
      return work();
    } catch (err) {
      const held = ["EBUSY", "EPERM", "EACCES", "ENOTEMPTY"].includes(err.code);
      if (process.platform !== "win32" || !held || Date.now() > end) throw err;
      sleepSync(100);
    }
  }
}

function removeFile(path) {
  try {
    unlinkSync(path);
  } catch (err) {
    if (err.code === "ENOENT") return;
    // Windows does not delete read-only files, and git makes its files read-only. Not for links:
    // chmod would change what the link points to.
    if (look(path)?.isFile()) chmodSync(path, 0o666);
    withRetry(() => unlinkSync(path));
  }
}

// Links are removed themselves; what they point to is never touched.
function removeAll(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) removeAll(path);
    else removeFile(path);
  }
  withRetry(() => rmdirSync(dir));
}

// Removes `parent/name` with everything in it. `parent` must be a real folder of ours. A link in that
// place is not ours: it stays, and this throws.
export function removeInside(parent, name) {
  if (!/^[\w.-]+$/.test(name) || /^\.+$/.test(name)) throw new StableError("not a plain name");
  mustBeRealDir(parent);
  const target = join(parent, name);
  if (look(target) === undefined) return;
  mustBeRealDir(target);
  removeAll(target);
}

export function removeVersion(paths, name) {
  checkReleaseDirs(paths);
  const dir = versionDir(paths, name);
  if (look(dir) === undefined) return;
  mustBeRealDir(dir);
  // First: without this file a half-removed version never counts as a version.
  removeFile(join(dir, VERSION_FILE));
  removeInside(paths.versions, name);
  removeInside(paths.tools, name);
}

// ---- Writing so that a crash or a power cut leaves the old or the new file, never half of one ----

function flushDir(dir) {
  if (process.platform === "win32") return; // Windows cannot do this for a folder
  const fd = openSync(dir, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export function flushFile(path) {
  const fd = openSync(path, "r+");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export function replaceFile(from, to) {
  withRetry(() => renameSync(from, to));
  flushDir(join(to, ".."));
}

export function writeWhole(path, text) {
  const fresh = `${path}.new`;
  removeFile(fresh); // left by a crash
  const fd = openSync(fresh, "wx"); // never through a link
  try {
    const data = Buffer.from(text, "utf8");
    let done = 0;
    while (done < data.length) done += writeSync(fd, data, done);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  replaceFile(fresh, path);
}

// ---- Locks ----

// A lock is an open transaction on a file of its own, as in core/src/storage/db.ts: the system ends
// it when the program dies, so there is never a stale one. Null if somebody else has it. Any number
// of programs can share a lock; one that is not shared goes to a single program.
export function takeLock(file, shared = false) {
  const lock = new DatabaseSync(file);
  try {
    lock.exec(shared ? "BEGIN" : "BEGIN EXCLUSIVE");
    // A plain transaction only locks once it reads.
    if (shared) lock.prepare("SELECT count(*) FROM sqlite_master").get();
  } catch (err) {
    lock.close();
    if (err.errcode === SQLITE_BUSY) return null;
    throw err;
  }
  return { release: () => lock.close() };
}

// Held by whoever changes `.release/`: one release or rollback at a time.
export const takeReleaseLock = (paths) => takeLock(join(paths.locks, "release.lock"));

// Shared by everyone who runs this version. Taken alone by whoever wants to delete it.
export function takeVersionLock(paths, name, shared) {
  numberOf(name); // refuses anything but the name of a version
  return takeLock(join(paths.locks, `${name}.lock`), shared);
}

// ---- The switch file ----

const isName = (value) => typeof value === "string" && VERSION_NAME.test(value);
const isPath = (value) => typeof value === "string" && isAbsolute(value);
export const BACKUP_NAME = /^before-release-([1-9]\d{0,5})-[0-9a-f]{6}\.db$/;
const ASIDE_NAME = /^app-set-aside-[\w-]+$/;

function stateProblem(state) {
  if (state === null || typeof state !== "object") return "it holds no settings";
  if (state.format !== 1) return "it has another format";
  if (!["release", "rollback"].includes(state.kind)) return "kind is wrong";
  if (!isName(state.current)) return "current is wrong";
  if (state.previous !== null && !isName(state.previous)) return "previous is wrong";
  if (!Number.isSafeInteger(state.last) || state.last < numberOf(state.current)) return "last is wrong";
  if (typeof state.confirmed !== "boolean") return "confirmed is wrong";
  if (!Array.isArray(state.leftBehind) || !state.leftBehind.every(isName)) return "leftBehind is wrong";
  if (!isPath(state.dataDir)) return "dataDir is wrong";
  const db = state.database;
  if (db === null) return null;
  const ok =
    typeof db === "object" &&
    isPath(db.dataDir) &&
    BACKUP_NAME.test(String(db.backup)) &&
    ASIDE_NAME.test(String(db.aside));
  return ok ? null : "database is wrong";
}

// What the file says:
//   kind        how `current` became current: by a release or by going back
//   previous    where a rollback goes
//   last        the highest number that ever was current
//   confirmed   `current` has answered at least once (false right after a release)
//   leftBehind  versions a rollback went away from; it never goes back to them
//   dataDir     the data folder the stable version uses
//   database    a database that still has to be put in place before anything may start, or null
export function readSwitch(paths) {
  checkReleaseDirs(paths);
  if (look(paths.switchFile) === undefined) return { ok: false, missing: true, reason: "it is not there" };
  try {
    const state = JSON.parse(readFileSync(paths.switchFile, "utf8"));
    const problem = stateProblem(state);
    if (problem === null) return { ok: true, state };
    return { ok: false, missing: false, reason: problem };
  } catch (err) {
    // Not the parser's own message: it can quote the file.
    const reason = err instanceof SyntaxError ? "it is not valid JSON" : messageOf(err);
    return { ok: false, missing: false, reason };
  }
}

export function writeSwitch(paths, state) {
  const problem = stateProblem(state);
  if (problem !== null) throw new StableError(`the switch file would be wrong: ${problem}`);
  writeWhole(paths.switchFile, `${JSON.stringify(state, null, 2)}\n`);
}

// ---- Versions ----

const byNumberDown = (a, b) => numberOf(b) - numberOf(a);

// Every folder with the name of a version, newest first. Links are left out.
export function listVersionDirs(paths) {
  if (look(paths.versions) === undefined) return [];
  return readdirSync(paths.versions, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && VERSION_NAME.test(entry.name))
    .map((entry) => entry.name)
    .sort(byNumberDown);
}

// Facts about a finished version, or why it is not one. Quick: does not look at the other files.
export function readVersion(paths, name) {
  const dir = versionDir(paths, name);
  if (look(dir)?.isDirectory() !== true) return { ok: false, reason: "its folder is missing" };
  let info;
  try {
    info = JSON.parse(readFileSync(join(dir, VERSION_FILE), "utf8"));
  } catch {
    return { ok: false, reason: `${VERSION_FILE} is missing or cannot be read` };
  }
  const ok =
    info?.format === 1 &&
    info.name === name &&
    /^[0-9a-f]{40,64}$/.test(info.commit) &&
    typeof info.madeAt === "string" &&
    Number.isFinite(Date.parse(info.madeAt)) &&
    Number.isSafeInteger(info.bytes) &&
    typeof info.filesHash === "string" &&
    Array.isArray(info.migrations) &&
    info.migrations.every((file) => typeof file === "string");
  return ok ? { ok: true, info } : { ok: false, reason: `${VERSION_FILE} is damaged` };
}

// Finished versions, newest first.
export const listVersions = (paths) => listVersionDirs(paths).filter((name) => readVersion(paths, name).ok);

const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const inPackages = (path) => path.startsWith("node_modules/");
// Written while a version runs (.tmp), or by us.
const NOT_LISTED = new Set([".tmp", VERSION_FILE, FILES_FILE]);

// Calls `each` for every file and link below `dir`, without following links.
function walk(dir, each, below = "") {
  for (const entry of readdirSync(join(dir, below), { withFileTypes: true })) {
    if (below === "" && NOT_LISTED.has(entry.name)) continue;
    const path = below + entry.name;
    if (entry.isDirectory()) walk(dir, each, `${path}/`);
    else each(path, entry.isSymbolicLink());
  }
}

// Size and content of the app's own files. For installed packages (thousands of files) only the size:
// enough to notice what is missing or cut off, and quick.
const factsOf = (dir, path) =>
  inPackages(path)
    ? [lstatSync(join(dir, path)).size]
    : [lstatSync(join(dir, path)).size, sha256(readFileSync(join(dir, path)))];

// Marks a folder as a finished version. From then on nothing in it may change.
export function finishVersion(paths, name, { commit, migrations }) {
  const dir = versionDir(paths, name);
  const files = new Map();
  let bytes = 0;
  walk(dir, (path, isLink) => {
    const facts = isLink ? "link" : factsOf(dir, path);
    files.set(path, facts);
    if (!isLink) bytes += facts[0];
  });
  const text = JSON.stringify(Object.fromEntries(files));
  writeWhole(join(dir, FILES_FILE), text);
  const info = { format: 1, name, commit, madeAt: new Date().toISOString(), migrations, bytes };
  // Last: only with this file the folder is a version.
  writeWhole(join(dir, VERSION_FILE), `${JSON.stringify({ ...info, filesHash: sha256(text) }, null, 2)}\n`);
}

// Looks at every file. Returns why the version should not be started, or null.
export function versionProblem(paths, name) {
  const version = readVersion(paths, name);
  if (!version.ok) return version.reason;
  const dir = versionDir(paths, name);
  let expected;
  try {
    const text = readFileSync(join(dir, FILES_FILE), "utf8");
    if (sha256(text) !== version.info.filesHash) return `${FILES_FILE} was changed`;
    expected = new Map(Object.entries(JSON.parse(text)));
  } catch {
    return `${FILES_FILE} is missing or cannot be read`;
  }
  let changed = null;
  walk(dir, (path, isLink) => {
    const facts = expected.get(path);
    if (facts === undefined) return; // an extra file, such as a cache
    expected.delete(path);
    const now = isLink ? "link" : factsOf(dir, path);
    if (changed === null && String(now) !== String(facts)) changed = `${path} was changed`;
  });
  if (changed !== null) return changed;
  if (expected.size > 0) {
    const more = expected.size > 1 ? ` (and ${expected.size - 1} more)` : "";
    return `${expected.keys().next().value} is missing${more}`;
  }
  return null;
}

// ---- The copies of these scripts ----

const LAUNCHERS = ["stable.mjs", "rollback.mjs"];

// Taken from a version that passed. Each launcher is replaced in one step and loads one whole set of
// scripts, so a crash in between never mixes old and new ones.
export function installTools(paths, name) {
  const from = join(versionDir(paths, name), SCRIPTS_DIR);
  const to = join(paths.tools, name);
  removeInside(paths.tools, name);
  mkdirSync(to);
  for (const file of TOOL_FILES) {
    copyFileSync(join(from, file), join(to, file));
    flushFile(join(to, file));
  }
  flushDir(to);
  for (const file of LAUNCHERS) {
    const note = `// Works without the rest of the project: node .release/${file}`;
    writeWhole(join(paths.release, file), `${note}\nimport "./tools/${name}/${file}";\n`);
  }
}

// Removes the sets no launcher loads any more. A script that is running has loaded all its files.
export function removeOldTools(paths, name) {
  for (const entry of readdirSync(paths.tools, { withFileTypes: true })) {
    if (entry.name !== name && entry.isDirectory() && VERSION_NAME.test(entry.name)) {
      removeInside(paths.tools, entry.name);
    }
  }
}

// ---- Small things ----

// ACR_DATA_DIR, as main.ts reads it. `usual` is used without it.
export function dataDirOf(root, usual = join(root, "data")) {
  const dir = process.env.ACR_DATA_DIR ?? usual;
  if (!isAbsolute(dir)) throw new StableError("ACR_DATA_DIR must be an absolute path.");
  return resolve(dir);
}

export function samePath(a, b) {
  const one = (path) => (process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path));
  return one(a) === one(b);
}

const two = (n) => String(n).padStart(2, "0");
const dayOf = (d) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;

// Local time, because the user compares it with their own day.
export function timeText(date) {
  return `${dayOf(date)} ${two(date.getHours())}:${two(date.getMinutes())}`;
}

export const fileStamp = (date) =>
  `${dayOf(date)}-${two(date.getHours())}${two(date.getMinutes())}${two(date.getSeconds())}`;

export function describeVersion(paths, name) {
  const version = readVersion(paths, name);
  if (!version.ok) return `release ${numberOf(name)} (${version.reason})`;
  const { commit, madeAt } = version.info;
  return `release ${numberOf(name)} (commit ${commit.slice(0, 7)}, made ${timeText(new Date(madeAt))})`;
}

export const fileTime = (path) => statSync(path).mtime;
export const isThere = (path) => existsSync(path);
