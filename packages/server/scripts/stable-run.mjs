// Runs the current stable version and changes over when the switch file names another one.
// Plain JavaScript with only Node's own modules (see stable-files.mjs).
//
// The app writes straight to the user's terminal (stdio "inherit"): its start line holds the token,
// which must never pass through here, let alone reach a file. What the two have to tell each other
// goes over a message channel (packages/server/src/starter-channel.ts), because Windows has no signal
// that would let a program stop in an orderly way.
import { spawn, spawnSync } from "node:child_process";
import console from "node:console";
import { get } from "node:http";
import { join, win32 } from "node:path";
import process from "node:process";
import { clearInterval, clearTimeout, setInterval, setTimeout } from "node:timers";
import { setTimeout as sleep } from "node:timers/promises";
import { describeBack, goBack, planBackByItself } from "./stable-back.mjs";
import { appliedMigrations, hasDatabase, makeBackup, missingFrom, takeDataLock } from "./stable-database.mjs";
import {
  dataDirOf,
  isThere,
  MAIN_FILE,
  makeReleaseDirs,
  messageOf,
  numberOf,
  pathsOf,
  readSwitch,
  readVersion,
  samePath,
  StableError,
  takeReleaseLock,
  takeVersionLock,
  versionDir,
  writeSwitch,
  versionProblem,
} from "./stable-files.mjs";

const LIMITS = {
  startMs: 90_000, // from the start of the app until it must answer
  settleMs: 10_000, // a new version that ends this soon after its start counts as broken
  stopMs: 60_000, // for an orderly stop; after that it is ended by force
  pollMs: 1000, // how often the switch file is read
};
// The app says with this exit code: a setting is wrong or something else is in the way (the port,
// another copy). An older version would fail the same way, so going back would not help.
export const NOT_THE_VERSION = 78;
const MAX_TEXT = 200;

const log = (line) => console.log(`[stable] ${line}`);

// When the window is closed, writing to it fails. That must not end this program before the app has
// stopped its agents.
function ignoreClosedTerminal() {
  for (const out of [process.stdout, process.stderr]) out.on("error", () => {});
}

// Any answer at all shows that the server is up; without the token it is not a good one.
function answers(port) {
  return new Promise((resolve) => {
    const request = get({ host: "127.0.0.1", port, path: "/", timeout: 2000, agent: false }, (response) => {
      response.resume();
      resolve(true);
    });
    request.on("timeout", () => request.destroy());
    request.on("error", () => resolve(false));
  });
}

function endByForce(child) {
  if (process.platform !== "win32") return child.kill("SIGKILL");
  // On Windows also what the app started. The full path, so that no planted taskkill.exe runs.
  const windows = /^[A-Za-z]:\\[^"<>|?*]*$/.test(process.env.SystemRoot ?? "")
    ? process.env.SystemRoot
    : "C:\\Windows";
  const taskkill = win32.join(windows, "System32", "taskkill.exe");
  spawnSync(taskkill, ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
}

// One running copy of the app.
function startApp(paths, name, dataDir) {
  const projectDir = process.env.ACR_PROJECT_DIR ?? join(paths.root, "sandbox", "hello-repo");
  const child = spawn(process.execPath, [join(versionDir(paths, name), MAIN_FILE)], {
    cwd: paths.root,
    // The version lies in .release/, but the data and the default project are the main folder's.
    env: { ...process.env, ACR_DATA_DIR: dataDir, ACR_PROJECT_DIR: projectDir },
    shell: false,
    stdio: ["ignore", "inherit", "inherit", "ipc"],
  });
  const app = { child, ended: false, code: null, port: null, stopping: null, asked: false, busyWith: null };
  app.exited = new Promise((resolve) => {
    const finish = (code) => {
      if (app.ended) return;
      app.ended = true;
      app.code = code;
      resolve();
    };
    child.once("exit", (code, signal) => finish(code ?? signal));
    child.once("error", (err) => finish(messageOf(err)));
  });
  child.on("message", (message) => {
    if (message?.type === "ready" && Number.isInteger(message.port)) app.port = message.port;
    if (message?.type === "waiting" && typeof message.for === "string") {
      app.busyWith = message.for.replace(/[^\w ,]/g, "").slice(0, MAX_TEXT);
    }
  });
  return app;
}

function send(app, message) {
  if (app.ended || !app.child.connected) return;
  app.child.send(message, () => {}); // if it is ending already, its exit says so
}

export async function runStable(root, changes = {}) {
  const limits = { ...LIMITS, ...changes };
  const paths = pathsOf(root);
  let ending = false; // Ctrl+C was pressed
  let app = null;

  // On Ctrl+C the terminal tells the app too; being told twice does no harm. This program must
  // stay until the app has stopped its agents.
  const end = () => {
    if (ending) return log("Still stopping; agents get a moment to end.");
    ending = true;
    if (app !== null) stopNow(app);
  };
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
  if (process.platform === "win32") signals.push("SIGBREAK");
  for (const signal of signals) process.on(signal, end);
  ignoreClosedTerminal();

  function stopNow(running) {
    if (running.stopping === "now") return;
    running.stopping = "now";
    // Before it answers nothing can run in it, and it may not listen to messages yet.
    if (running.port === null) return endByForce(running.child);
    send(running, { type: "stop", when: "now" });
    const timer = setTimeout(() => {
      log("The app does not stop. It is ended by force; agents it started may still run.");
      endByForce(running.child);
    }, limits.stopMs);
    void running.exited.then(() => clearTimeout(timer));
  }

  // Waits for a rollback to finish the database. If the rollback died, only the user can say whether the
  // backup may still take the place of the database, which may have been used since.
  async function databaseReady() {
    let said = false;
    while (!ending) {
      const now = readSwitch(paths);
      if (!now.ok || now.state.database === null) return;
      const lock = takeReleaseLock(paths);
      if (lock !== null) {
        try {
          const { state } = readSwitch(paths); // it may have finished just now
          if (state === undefined || state.database === null) return;
          const version = readVersion(paths, state.current);
          const applied = appliedMigrations(state.database.dataDir);
          if (!version.ok || missingFrom(version.info.migrations, applied).length > 0) {
            const what = "A rollback was cut off before it put the older copy of the database in place";
            const how = "npm run rollback (or: node .release/rollback.mjs)";
            throw new StableError(`${what}. Nothing was changed now. To go on; it asks you first: ${how}`);
          }
          writeSwitch(paths, { ...state, database: null }); // all done but this note
        } finally {
          lock.release();
        }
        return;
      }
      if (!said) log("Waiting for the rollback to put the database in place.");
      said = true;
      await sleep(200);
    }
  }

  // A backup was made with the release, but the old version may have run for hours since then. Before
  // the new version changes the database for the first time, a newer one takes its place. Returns true
  // if it made one.
  async function freshBackup(state, info, dataDir) {
    if (state.confirmed || state.previous === null || !hasDatabase(dataDir)) return false;
    const before = readVersion(paths, state.previous);
    const applied = appliedMigrations(dataDir);
    if (!before.ok || missingFrom(applied, info.migrations).length === 0) return false;
    if (missingFrom(before.info.migrations, applied).length > 0) return false; // changed already
    const lock = takeDataLock(dataDir);
    if (lock === null) return false; // another copy uses it; the app will say so
    try {
      await makeBackup(dataDir, state.current);
      return true;
    } finally {
      lock.release();
    }
  }

  // The version works: from now on its failures are reported, and it is not left by itself any more.
  // Not possible while a release is being made; then the next round tries again.
  function confirm(name, dataDir) {
    const lock = takeReleaseLock(paths);
    if (lock === null) return false;
    try {
      const now = readSwitch(paths);
      if (!now.ok || now.state.current !== name || now.state.database !== null) return false;
      const { state } = now;
      if (!state.confirmed || !samePath(state.dataDir, dataDir)) {
        writeSwitch(paths, { ...state, confirmed: true, dataDir });
      }
      return true;
    } finally {
      lock.release();
    }
  }

  // Follows one running app until it has ended. `problem`: why that is not good, or null.
  // `worked`: it ran long enough not to count as broken from the start.
  async function follow(name, dataDir) {
    const started = Date.now();
    let readyAt = null;
    let worked = false;
    let confirmed = false;
    let saidWaiting = false;
    let saidBroken = false;
    let checking = false;

    const look = async () => {
      if (checking || app.ended) return;
      checking = true;
      try {
        if (readyAt === null && app.port !== null && (await answers(app.port))) readyAt = Date.now();
        if (ending) return;
        const now = readSwitch(paths);
        if (!now.ok) {
          if (!saidBroken) log(`The switch file cannot be read (${now.reason}); the app keeps running.`);
          saidBroken = true;
          return;
        }
        const { state } = now;
        if (state.current !== name || state.database !== null) {
          if (state.kind === "rollback") {
            if (app.stopping !== "now")
              log(`Rollback to release ${numberOf(state.current)}: stopping the app.`);
            stopNow(app);
          } else if (app.stopping === null && readyAt !== null) {
            app.stopping = "idle";
            app.asked = true;
            log(`Release ${numberOf(state.current)} is ready. The app changes over once nothing is running.`);
            send(app, { type: "stop", when: "idle" });
          } else if (app.stopping === "idle" && app.busyWith !== null && !saidWaiting) {
            saidWaiting = true;
            log(`Waiting: ${app.busyWith} still running. Stop it on the page if you do not want to wait.`);
          }
        } else if (app.stopping === "idle") {
          app.stopping = null; // the release was taken back before the app stopped
          saidWaiting = false;
          app.busyWith = null;
          send(app, { type: "stay" });
          log(`Release ${numberOf(name)} is current again; the app keeps running.`);
        }
        if (readyAt === null && app.stopping === null && Date.now() - started > limits.startMs) {
          app.tooSlow = true;
          stopNow(app);
        }
        if (readyAt !== null && Date.now() - readyAt >= limits.settleMs) worked = true;
        if (worked && !confirmed) confirmed = confirm(name, dataDir);
      } catch (err) {
        log(`Problem while watching the app: ${messageOf(err)}`);
      } finally {
        checking = false;
      }
    };
    const timer = setInterval(() => void look(), limits.pollMs);
    await app.exited;
    clearInterval(timer);

    const because = (problem) => ({ problem, worked });
    if (app.tooSlow) return because(`it did not answer within ${Math.round(limits.startMs / 1000)} seconds`);
    if (app.stopping !== null || ending) return because(null);
    // Told to stop and then to stay, but the stop was quicker: it just starts again.
    if (app.asked && app.code === 0) return because(null);
    if (readyAt === null) return because(`it ended before it answered (${app.code})`);
    return because(`it ended by itself (${app.code})`);
  }

  // Runs what the switch file names. Returns the exit code when it is over, or null to look again.
  async function oneRound() {
    await databaseReady();
    if (ending) return 0;
    const now = readSwitch(paths);
    if (!now.ok) {
      const what = now.missing ? "There is no switch file" : `The switch file is damaged: ${now.reason}`;
      throw new StableError(
        `${what} (${paths.switchFile}). To put the newest whole version in place: npm run rollback`,
      );
    }
    const { state } = now;
    const name = state.current;
    const dataDir = dataDirOf(root);
    let problem;
    let worked = false;
    let savedJustNow = false;
    let code = 1;
    const lock = takeVersionLock(paths, name, true);
    if (lock === null) throw new StableError(`release ${numberOf(name)} is being removed`);
    try {
      // Not only readVersion: a version whose files were changed since its release must not run. With a
      // real node_modules this takes well under a second.
      const changed = versionProblem(paths, name);
      const version = readVersion(paths, name);
      if (changed !== null) problem = `${changed}. A new release also helps: npm run release`;
      else if (!version.ok) problem = version.reason;
      else {
        const unknown = missingFrom(version.info.migrations, appliedMigrations(dataDir));
        if (unknown.length > 0) {
          if (!samePath(state.dataDir, dataDir)) {
            log(`Release ${numberOf(name)} cannot start: the database in ${dataDir} is of a newer version.`);
            log(`The stable version last used another data folder: ${state.dataDir}`);
            log("To use that one, set ACR_DATA_DIR to it and start again. Nothing was changed.");
            return 1;
          }
          // Not this version's fault, and an older one would not help either.
          log(`Release ${numberOf(name)} cannot start: the database was changed by a newer version`);
          log(`(${unknown.join(", ")}), and this one cannot work with that. Nothing was changed.`);
          log("To keep everything, make a release of the newer version: npm run release");
          log("Or use an older copy of the database; it asks you first: npm run rollback");
          return 1;
        } else {
          savedJustNow = await freshBackup(state, version.info, dataDir);
          if (ending) return 0;
          // Read again right before the start: a rollback may be changing the database by now.
          const still = readSwitch(paths).state;
          if (still?.current !== name || still.database !== null) return null;
          log(`Starting release ${numberOf(name)}. Ctrl+C ends it.`);
          app = startApp(paths, name, dataDir);
          ({ problem, worked } = await follow(name, dataDir));
          if (app.code === NOT_THE_VERSION) return ending ? 0 : 1; // it has said why
          if (typeof app.code === "number" && app.code !== 0) code = app.code;
          app = null;
        }
      }
    } finally {
      app = null;
      lock.release();
    }
    if (ending) return 0;
    if (problem === null) return null; // it stopped because it was asked to

    const after = readSwitch(paths);
    if (after.ok && after.state.current !== name) return null; // somebody was quicker
    log(`Release ${numberOf(name)} is not running: ${problem}.`);
    if (!after.ok || after.state.confirmed || worked) {
      log("To go back to the previous version: npm run rollback (or: node .release/rollback.mjs)");
      return code;
    }
    return (await backByItself(name, dataDir, savedJustNow)) ? null : code;
  }

  // A version that never worked is left without a question.
  async function backByItself(name, dataDir, savedJustNow) {
    log("It is new and never worked, so the app goes back to the previous version by itself.");
    let lock = takeReleaseLock(paths);
    for (let i = 0; lock === null && i < 50 && !ending; i++) {
      await sleep(100);
      lock = takeReleaseLock(paths);
    }
    if (lock === null) {
      log("Not possible now: a release or a rollback is running. Start again when it is over.");
      return false;
    }
    try {
      const { state } = readSwitch(paths);
      if (state?.current !== name) return true;
      const plan = planBackByItself(paths, dataDir, savedJustNow);
      if (!plan.ok) {
        log(`Not possible: ${plan.reason}`);
        return false;
      }
      for (const line of describeBack(paths, plan)) log(line);
      await goBack(paths, plan, log);
      log(
        `WENT BACK: release ${numberOf(name)} did not work, release ${numberOf(plan.to)} is the stable version again.`,
      );
      return true;
    } finally {
      lock.release();
    }
  }

  try {
    if (!isThere(paths.versions))
      throw new StableError("There is no stable version yet. Make one: npm run release");
    makeReleaseDirs(paths);
    for (;;) {
      const code = await oneRound();
      if (code !== null) return code;
    }
  } catch (err) {
    log(messageOf(err));
    return 1;
  } finally {
    for (const signal of signals) process.off(signal, end);
  }
}
