/* eslint-disable security/detect-non-literal-fs-filename -- paths are the project folder plus fixed names */
// Makes the current commit of `main` the stable version: npm run release (SPEC section 15a).
//
// Everything is tried in a fresh copy below `.release/` first. Only when all of it passed, the
// database is backed up, the commit gets a tag, and one small file is replaced: that is the switch.
// What lies where: stable-files.mjs. Only the user starts this; the app has no route for it.
import { randomBytes } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  statfsSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { npmCommand, runChecks } from "../../core/src/gate/run-checks.ts";
import { clean } from "../../core/src/runner/redact.ts";
import { COMMIT_CONFIG } from "../../core/src/run/commit-work.ts";
import { gitAnswer, gitIn } from "../../core/src/worktree.ts";
import { planBack } from "./stable-back.mjs";
import {
  appliedMigrations,
  hasDatabase,
  makeBackup,
  missingFrom,
  removeBackup,
  removeOldBackups,
} from "./stable-database.mjs";
import {
  dataDirOf,
  finishVersion,
  installTools,
  listVersionDirs,
  listVersions,
  MAIN_FILE,
  makeReleaseDirs,
  messageOf,
  numberOf,
  pathsOf,
  readSwitch,
  readVersion,
  removeInside,
  removeOldTools,
  removeVersion,
  samePath,
  SCRIPTS_DIR,
  StableError,
  takeReleaseLock,
  takeVersionLock,
  TOOL_FILES,
  versionDir,
  versionProblem,
  writeSwitch,
  type Paths,
  type SwitchState,
} from "./stable-files.mjs";

const KEEP = 3;
const KEEP_BACKUPS = 3; // the user's choice
const MAX_NEW = 40; // commits listed before the question
const STEP_LIMIT_MS = 45 * 60 * 1000;
const USUAL_BYTES = 200 * 1024 * 1024; // before there is a version to measure
const SCANNER = join("tools", "gitleaks.exe");
const MIGRATIONS_DIR = join("packages", "core", "src", "storage", "migrations");
const MAIN = "refs/heads/main";
const TAG = /^release-([1-9]\d{0,5})$/;
// Real objects only: refs/replace could show other content under the same commit id.
const REAL = ["-c", "core.useReplaceRefs=false"];

export type ReleaseOptions = {
  log?: (line: string) => void;
  signal?: AbortSignal; // Ctrl+C
  // Asked before anything is made. Without it nobody is asked.
  confirm?: () => Promise<boolean>;
  // Tests use this to end the program at an exact point.
  onStep?: (step: string) => void;
};

const megabytes = (bytes: number) => `${Math.round(bytes / 1024 / 1024)} MB`;

// The project's main folder, not a worktree of it: each worktree would get its own `.release/`, and an
// agent's worktree must never become the place the app runs from.
function checkPlace(root: string): void {
  const [top, own, shared] = gitIn(root, [
    "rev-parse",
    "--path-format=absolute",
    "--show-toplevel",
    "--git-dir",
    "--git-common-dir",
  ])
    .trim()
    .split(/\r?\n/);
  const real = (path: string | undefined) => realpathSync.native(path ?? "");
  if (!samePath(real(top), real(root)) || !samePath(real(own), real(shared))) {
    throw new StableError("run this in the project's main folder, not in a worktree or a copy inside it");
  }
}

function mainCommit(root: string): string {
  const found = gitAnswer(root, [...REAL, "rev-parse", "--verify", "--quiet", `${MAIN}^{commit}`]);
  if (!found.yes) throw new StableError("this repository has no local branch main");
  return found.output.trim();
}

function tagNumbers(root: string): number[] {
  return gitIn(root, ["for-each-ref", "--format=%(refname:lstrip=2)", "refs/tags/release-*"])
    .split(/\r?\n/)
    .map((tag) => Number(TAG.exec(tag)?.[1] ?? 0));
}

// The secret scan of `npm run check` starts tools\gitleaks.exe, which is not in git. The copy gets the
// project's own one. Missing means no release, never a skipped scan.
function checkScanner(root: string): void {
  if (lstatSync(join(root, SCANNER), { throwIfNoEntry: false })?.isFile()) return;
  throw new StableError(
    `the secret scanner is missing: ${SCANNER} must be a file in the project folder. ` +
      "Without it the checks cannot pass. CLAUDE.md (Commands) says where to get it",
  );
}

function sayWhatItCosts(paths: Paths, dataDir: string, log: (line: string) => void): void {
  const newest = listVersions(paths)[0];
  const version = newest === undefined ? undefined : readVersion(paths, newest);
  const bytes = version?.ok ? version.info.bytes : USUAL_BYTES;
  const { bavail, bsize } = statfsSync(paths.root);
  const free = bavail * bsize;
  log(`Disk space: about ${megabytes(bytes)} in .release/ for this version (free: ${megabytes(free)}).`);
  log(`The newest ${KEEP} versions are kept, and the one before the current one.`);
  log(`The newest ${KEEP_BACKUPS} database backups are kept, and those that a kept version needs.`);
  log("Nothing is written outside the project folder, except temporary files of the tests.");
  if (!samePath(dirname(dataDir), paths.root)) log(`The database backup goes to ACR_DATA_DIR: ${dataDir}`);
  if (process.platform !== "win32") {
    log("Note: the secret scan in npm run check is set up for Windows, so the checks may fail here.");
  }
  if (free < bytes * 1.5) throw new StableError("there is not enough free disk space");
}

// Something else on this computer could have moved main. The user sees every commit that is new.
function sayWhatIsNew(root: string, from: string | null, to: string, log: (line: string) => void): void {
  const known =
    from !== null && gitAnswer(root, [...REAL, "rev-parse", "--verify", "--quiet", `${from}^{commit}`]).yes;
  if (!known) return log("There is no earlier stable version to compare with, so all of main is new.");
  const range = ["--no-show-signature", "--format=%h %an: %s", `${from}..${to}`];
  const lines = gitIn(root, [...REAL, "log", ...range])
    .split(/\r?\n/)
    .filter(Boolean);
  if (!gitAnswer(root, [...REAL, "merge-base", "--is-ancestor", from, to]).yes) {
    log("ATTENTION: main no longer contains the commit of the stable version. Its history was changed.");
  }
  log(`New since the stable version: ${lines.length} commit(s)`);
  for (const line of lines.slice(0, MAX_NEW)) log(`  ${clean(line, 100)}`);
  if (lines.length > MAX_NEW) log(`  ... and ${lines.length - MAX_NEW} more`);
}

// Left by a release that was cut off, so it never became current. A damaged version that was current
// once is not touched before the new one has passed: it may be running, and the scripts of
// .release/rollback.mjs may be its own.
function removeLeftovers(paths: Paths, last: number, log: (line: string) => void): void {
  for (const name of listVersionDirs(paths)) {
    if (numberOf(name) <= last) continue;
    const lock = takeVersionLock(paths, name, false);
    if (lock === null) continue;
    try {
      removeVersion(paths, name);
      log(`Removed what an unfinished release left behind (${name}).`);
    } catch (err) {
      log(`Could not remove the unfinished folder ${name} now: ${messageOf(err)}`);
    } finally {
      lock.release();
    }
  }
}

function removeOldVersions(paths: Paths, state: SwitchState, log: (line: string) => void): void {
  const keep = new Set([...listVersions(paths).slice(0, KEEP), state.current, state.previous]);
  for (const name of listVersionDirs(paths)) {
    if (keep.has(name)) continue;
    // Whoever runs this version holds a share of its lock.
    const lock = takeVersionLock(paths, name, false);
    if (lock === null) {
      log(`Release ${numberOf(name)} is still running, so it is kept for now.`);
      continue;
    }
    try {
      removeVersion(paths, name);
      log(`Removed the old release ${numberOf(name)}; its tag stays.`);
    } catch (err) {
      log(`Could not remove the old release ${numberOf(name)}: ${messageOf(err)}`);
    } finally {
      lock.release();
    }
  }
}

function tidyBackups(paths: Paths, dataDir: string, log: (line: string) => void): void {
  const known: string[][] = [];
  for (const name of listVersionDirs(paths)) {
    const version = readVersion(paths, name);
    // Nobody knows which backup it needs.
    if (!version.ok) return log(`Old database backups were not looked at: ${name} cannot be read`);
    known.push(version.info.migrations);
  }
  const removed = removeOldBackups(dataDir, KEEP_BACKUPS, known);
  if (removed.length > 0) log(`Deleted old database backups: ${removed.join(", ")}`);
}

// A repository of its own with only the history of main: the secret scan needs the history, and
// nothing done in here can touch the project's branches. It is removed again after the checks.
function copyCommit(root: string, dir: string, commit: string): void {
  const long = ["-c", "core.longpaths=true"]; // Windows: paths of more than 260 characters
  const only = ["--single-branch", "--branch", "main", "--no-tags"];
  const how = ["--quiet", "--no-checkout", "--no-hardlinks", "--template=", ...only];
  gitIn(root, [...REAL, ...long, "clone", ...how, "--", root, dir]);
  gitIn(dir, [...REAL, ...long, "checkout", "--quiet", "--detach", commit]);
  if (gitIn(dir, [...REAL, "rev-parse", "HEAD"]).trim() !== commit) throw new Error("got another commit");
  for (const file of [MAIN_FILE, ...TOOL_FILES.map((name) => join(SCRIPTS_DIR, name))]) {
    if (!existsSync(join(dir, file))) throw new StableError(`main has no ${file}, so it cannot be started`);
  }
}

const migrationsOf = (dir: string) =>
  readdirSync(join(dir, MIGRATIONS_DIR))
    .filter((name) => /^\d{3}_[\w-]+\.sql$/.test(name))
    .sort();

// The steps that run the new version's own code, each in a cleaned environment without a shell.
// --ignore-scripts: no package may run code of its own while it is installed. The bundler and the
// style compiler of the page come as ready-made packages, so nothing here needs such a script (the
// lockfile has one package with a script, fsevents, which only exists on macOS).
function npmSteps(root: string): { id: string; title: string; args: string[] }[] {
  const cache = ["--cache", join(root, ".npm-cache")];
  const install = ["ci", "--ignore-scripts", "--prefer-offline", "--no-audit", "--no-fund", ...cache];
  return [
    { id: "install", title: "Installing the packages from the lockfile", args: install },
    { id: "build", title: "Building the web page", args: ["run", "build:web"] },
    { id: "check", title: "All checks (npm run check); this takes some minutes", args: ["run", "check"] },
    { id: "smoke", title: "Smoke test: does the app start and answer", args: ["run", "smoke"] },
  ];
}

export async function makeRelease(root: string, options: ReleaseOptions = {}): Promise<number> {
  const { log = console.log, signal, confirm, onStep = () => {} } = options;
  const goOn = () => {
    if (signal?.aborted) throw new StableError("stopped by Ctrl+C");
  };
  checkPlace(root);
  const commit = mainCommit(root);
  checkScanner(root);
  const dataDir = dataDirOf(root);
  const paths = pathsOf(root);
  makeReleaseDirs(paths);
  const lock = takeReleaseLock(paths);
  if (lock === null) throw new StableError("another release or a rollback is running");
  try {
    return await releaseLocked();
  } finally {
    lock.release();
  }

  async function releaseLocked(): Promise<number> {
    const now = readSwitch(paths);
    if (!now.ok && (!now.missing || listVersions(paths).length > 0)) {
      const how = "Run npm run rollback first: it puts the newest whole version in place";
      throw new StableError(`the switch file .release/current.json cannot be used (${now.reason}). ${how}`);
    }
    const old = now.ok ? now.state : null;
    // If the rollback cannot be finished (its backup is gone), a new release is the way out.
    if (old !== null && old.database !== null && planBack(paths).ok) {
      throw new StableError("a rollback was cut off. Run npm run rollback first: it finishes that");
    }
    const current = old === null ? null : readVersion(paths, old.current);
    if (old !== null && current?.ok && current.info.commit === commit) {
      if (versionProblem(paths, old.current) === null) {
        log(`main (${commit.slice(0, 7)}) is the stable version already: release ${numberOf(old.current)}.`);
        return numberOf(old.current);
      }
    }
    removeLeftovers(paths, old?.last ?? 0, log);

    const numbers = [old?.last ?? 0, ...tagNumbers(root), ...listVersionDirs(paths).map(numberOf)];
    const number = Math.max(...numbers) + 1;
    const name = `${number}-${randomBytes(3).toString("hex")}`;
    const dir = versionDir(paths, name);
    const subject = clean(gitIn(root, [...REAL, "log", "-1", "--format=%s", commit]).trim(), 80);
    log(`Making release ${number} from main: ${commit.slice(0, 7)} "${subject}"`);
    log("Only what is committed on main goes in. The version that runs now is not touched until the end.");
    sayWhatIsNew(root, current?.ok ? current.info.commit : null, commit, log);
    sayWhatItCosts(paths, dataDir, log);
    if (confirm && !(await confirm())) throw new StableError("you did not type yes");
    goOn();
    log("");

    const steps = npmSteps(root);
    const total = steps.length + 2;
    let step = 0;
    const timed = async <T>(title: string, work: () => T | Promise<T>): Promise<T> => {
      goOn();
      log(`[${++step}/${total}] ${title} ...`);
      const start = Date.now();
      const result = await work();
      goOn();
      log(`      done (${((Date.now() - start) / 1000).toFixed(1)} s)`);
      return result;
    };

    const tag = `release-${number}`;
    let tagObject: string | null = null;
    let switched = false;
    try {
      const migrations = await timed("Copying the commit", () => {
        copyCommit(root, dir, commit);
        mkdirSync(join(dir, "tools"), { recursive: true });
        copyFileSync(join(root, SCANNER), join(dir, SCANNER));
        return migrationsOf(dir);
      });
      const applied = appliedMigrations(dataDir);
      const strange = missingFrom(migrations, applied);
      if (strange.length > 0) {
        throw new StableError(`the database holds a change that main does not know: ${strange.join(", ")}`);
      }
      onStep("copied");
      for (const { id, title, args } of steps) {
        await timed(title, () => runStep(dir, args, signal));
        onStep(id);
      }

      await timed("Saving the database and switching over", async () => {
        removeCheckFiles(paths, name);
        finishVersion(paths, name, { commit, migrations });
        onStep("finished");
        await makeBackup(dataDir, name);
        onStep("backed up");
        goOn();
        gitIn(root, [
          ...COMMIT_CONFIG,
          ...["-c", "tag.gpgSign=false", "-c", "tag.forceSignAnnotated=false"],
          ...["tag", "--annotate", "--no-sign", "-m", `Stable version ${number}\n\nAll checks passed.`],
          ...["--", tag, commit],
        ]);
        tagObject = gitIn(root, ["rev-parse", "--verify", `refs/tags/${tag}`]).trim();
        onStep("tagged");
        writeSwitch(paths, nextState());
        switched = true;
        onStep("switched");
      });

      const added = missingFrom(applied, migrations);
      if (hasDatabase(dataDir) && added.length > 0) {
        log(`This version changes the database when it first starts (${added.join(", ")}).`);
      }
    } catch (err) {
      if (!switched) undo(tagObject);
      throw err;
    }

    function nextState(): SwitchState {
      // A version that never answered is no good place to go back to.
      const before = old === null ? null : old.confirmed ? old.current : (old.previous ?? old.current);
      const there = new Set(listVersionDirs(paths));
      return {
        format: 1,
        kind: "release",
        current: name,
        previous: before,
        last: number,
        confirmed: false,
        leftBehind: (old?.leftBehind ?? []).filter((left) => there.has(left)),
        dataDir,
        database: null,
      };
    }

    // Everything as it was before. What cannot be undone is said, and never hides the first problem.
    function undo(madeTag: string | null): void {
      const attempts: [string, () => void][] = [
        // Only the tag made here: the last argument is what it must still point at.
        ["tag", () => madeTag && gitIn(root, ["update-ref", "-d", `refs/tags/${tag}`, madeTag])],
        ["database backup", () => removeBackup(dataDir, name)],
        ["unfinished folder", () => removeVersion(paths, name)],
      ];
      for (const [what, attempt] of attempts) {
        try {
          attempt();
        } catch (err) {
          log(`Could not remove the ${what} of the failed release: ${messageOf(err)}`);
        }
      }
    }

    // The switch is made. Whatever goes wrong now does not change that. The scripts come after it, so
    // that they always belong to a version that was released; until then the old ones go on working.
    try {
      installTools(paths, name);
      onStep("tools");
      const after = readSwitch(paths);
      if (after.ok) removeOldVersions(paths, after.state, log);
      removeOldTools(paths, name);
      tidyBackups(paths, dataDir, log);
    } catch (err) {
      log(`The version is in place, but tidying up failed: ${messageOf(err)}`);
    }
    log("");
    log(`Release ${number} is the stable version now (tag ${tag}).`);
    log("If the app is running with npm run stable, it changes over once nothing is running.");
    log("If not, start it with: npm run stable. To go back: npm run rollback");
    return number;
  }
}

async function runStep(dir: string, args: string[], signal?: AbortSignal): Promise<void> {
  const { command, args: all } = npmCommand(args);
  const result = await runChecks(dir, { command, args: all, timeoutMs: STEP_LIMIT_MS, signal });
  if (signal?.aborted) throw new StableError("stopped by Ctrl+C");
  if (result.passed && !result.mayStillRun) return;
  const why = result.timedOut
    ? "took too long"
    : result.passed
      ? "left a program running"
      : `failed (exit code ${result.exitCode})`;
  throw new StableError(
    `npm ${args.slice(0, 2).join(" ")} ${why}. The end of its output:\n${result.outputTail}`,
  );
}

// What only the checks needed. Without .git, nothing in the version can be taken for a repository.
function removeCheckFiles(paths: Paths, name: string): void {
  for (const part of [".git", "tools"]) removeInside(versionDir(paths, name), part);
}

// Ctrl+C and a closed input mean no.
async function ask(signal: AbortSignal): Promise<boolean> {
  const input = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((done) => {
    input.once("close", () => done(false));
    input.once("SIGINT", () => input.close());
    signal.addEventListener("abort", () => input.close());
    input.question("\nMake this the stable version? Type yes to go on: ", (answer) => {
      done(/^(y|yes)$/i.test(answer.trim()));
      input.close();
    });
  });
}

// Only run when this file is the one Node was asked to run, not when a test imports it.
const isDirectRun =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isDirectRun) {
  const control = new AbortController();
  for (const name of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(name, () => control.abort());
  try {
    const { signal } = control;
    const root = resolve(import.meta.dirname, "..", "..", "..");
    await makeRelease(
      root,
      process.argv.includes("--yes") ? { signal } : { signal, confirm: () => ask(signal) },
    );
  } catch (err) {
    console.error(`\nNo release was made: ${messageOf(err)}`);
    console.error("The stable version, its tags and the database are as they were.");
    process.exitCode = 1;
  }
}
