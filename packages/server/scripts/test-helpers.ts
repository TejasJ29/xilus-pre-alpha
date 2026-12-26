/* eslint-disable security/detect-non-literal-fs-filename -- temporary folders made by the tests */
// A throwaway project with a small fake app (test-fake-app.mjs) and its `.release/` folder.
import { spawn } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { git } from "../../core/src/gate/test-helpers.ts";
import { removeFolder } from "../../core/src/remove-folder.ts";
import { makeBackup } from "./stable-database.mjs";
import {
  finishVersion,
  installTools,
  makeReleaseDirs,
  numberOf,
  pathsOf,
  TOOL_FILES,
  versionDir,
  writeSwitch,
  type SwitchState,
} from "./stable-files.mjs";

const scripts = import.meta.dirname;
const serverSrc = join(scripts, "..", "src");
const importOf = (file: string) => JSON.stringify(pathToFileURL(join(scripts, file)).href);

// Killed from outside, or by itself (Windows then only reports exit code 1).
export const wasKilled = ({ code, signal }: Ended) =>
  signal === "SIGKILL" || (process.platform === "win32" && code === 1);

// Signal 0 only asks whether the process exists. A Linux zombie still does, but it runs nothing.
export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    if (process.platform !== "linux") return true;
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3) !== "Z";
  } catch {
    return false;
  }
}

export type AppMode = "ok" | "dies" | "hangs" | "dies later" | "setting";
export type AppSpec = { label: string; mode?: AppMode; migrations?: number };

export type Ended = { code: number | null; signal: string | null; output: string };
export type Program = {
  output: () => string;
  kill: (signal: NodeJS.Signals) => void;
  type: (text: string) => void; // and closes the input
  interrupt: () => void; // Ctrl+C, for the programs started by stable() and release()
  ended: Promise<Ended>;
};

// The first migration makes the table the fake app writes to; each further one adds a column to
// another table.
const migrationFile = (n: number) => `00${n}_step.sql`;
const migrationText = (n: number) =>
  n === 1 ? "CREATE TABLE notes (text TEXT);" : `CREATE TABLE extra${n} (x);`;

export class Project {
  readonly dir = mkdtempSync(join(tmpdir(), "acr-stable-"));
  readonly root = join(this.dir, "project");
  readonly data = join(this.root, "data");
  readonly paths = pathsOf(this.root);
  readonly links: string[] = []; // to something that must survive the clean-up
  readonly programs: { kill: () => void; ended: Promise<unknown> }[] = [];

  constructor() {
    mkdirSync(this.root);
  }

  async remove(): Promise<void> {
    for (const program of this.programs) program.kill();
    await Promise.all(this.programs.map((program) => program.ended));
    for (const link of this.links) unlinkSync(link);
    removeFolder(this.dir);
  }

  // Writes the app's files as they would be in a commit.
  writeApp(into: string, { label, mode = "ok", migrations = 1 }: AppSpec): void {
    const src = join(into, "packages", "server", "src");
    const to = join(into, "packages", "server", "scripts");
    const steps = join(into, "packages", "core", "src", "storage", "migrations");
    rmSync(steps, { recursive: true, force: true });
    for (const dir of [src, to, steps]) mkdirSync(dir, { recursive: true });
    copyFileSync(join(scripts, "test-fake-app.mjs"), join(src, "main.ts"));
    copyFileSync(join(serverSrc, "starter-channel.ts"), join(src, "starter-channel.ts"));
    writeFileSync(join(src, "behaviour.json"), JSON.stringify({ label, mode }));
    for (const file of TOOL_FILES) copyFileSync(join(scripts, file), join(to, file));
    for (let n = 1; n <= migrations; n++) writeFileSync(join(steps, migrationFile(n)), migrationText(n));
  }

  // A git repository whose `npm run` steps are quick fakes.
  makeRepository(app: AppSpec): void {
    git(this.root, "init", "-q", "-b", "main");
    const step = (name: string) => `node step.mjs ${name}`;
    const pack = {
      name: "fake",
      version: "0.0.0",
      type: "module",
      scripts: { "build:web": step("build"), check: step("check"), smoke: step("smoke") },
    };
    const lock = { name: "fake", version: "0.0.0", lockfileVersion: 3, packages: { "": pack } };
    writeFileSync(join(this.root, "package.json"), JSON.stringify(pack));
    writeFileSync(join(this.root, "package-lock.json"), JSON.stringify(lock));
    writeFileSync(join(this.root, ".gitignore"), "tools/\ndata/\n.release/\n.npm-cache/\n");
    // A step named in fail.txt fails. One named in the project's hold.txt says that it began, and waits.
    writeFileSync(
      join(this.root, "step.mjs"),
      `import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
      const step = process.argv[2];
      const has = (file) => existsSync(file) && readFileSync(file, "utf8").trim() === step;
      if (step === "build") { mkdirSync("web", { recursive: true }); writeFileSync("web/page.html", "page"); }
      if (step === "check" && !existsSync("tools/gitleaks.exe")) throw new Error("no scanner");
      if (has("fail.txt")) { console.error("step " + step + " went wrong"); process.exit(1); }
      if (has("../../../hold.txt")) { writeFileSync("../../../held.txt", String(process.pid)); setInterval(() => {}, 1000); }
      `,
    );
    mkdirSync(join(this.root, "tools"));
    writeFileSync(join(this.root, "tools", "gitleaks.exe"), "scanner");
    this.commit(app);
  }

  commit(app: AppSpec, files: Record<string, string> = {}): string {
    this.writeApp(this.root, app);
    for (const [name, text] of Object.entries(files)) writeFileSync(join(this.root, name), text);
    git(this.root, "add", "-A");
    git(this.root, "commit", "-q", "--allow-empty", "-m", `app ${app.label}`);
    return git(this.root, "rev-parse", "HEAD").trim();
  }

  // A finished version without going through a release.
  addVersion(number: number, app: Partial<AppSpec> = {}): string {
    makeReleaseDirs(this.paths);
    const name = `${number}-abc${String(number).padStart(3, "0")}`;
    const dir = versionDir(this.paths, name);
    const migrations = app.migrations ?? 1;
    this.writeApp(dir, { label: `v${number}`, ...app });
    const files = Array.from({ length: migrations }, (_, i) => migrationFile(i + 1));
    finishVersion(this.paths, name, { commit: String(number).repeat(40).slice(0, 40), migrations: files });
    return name;
  }

  // The end of a release: backup, scripts, switch.
  async makeCurrent(name: string, previous: string | null, change: Partial<SwitchState> = {}): Promise<void> {
    await makeBackup(this.data, name);
    installTools(this.paths, name);
    writeSwitch(this.paths, {
      format: 1,
      kind: "release",
      current: name,
      previous,
      last: numberOf(name),
      confirmed: false,
      leftBehind: [],
      dataDir: this.data,
      database: null,
      ...change,
    });
  }

  run(args: string[], env: NodeJS.ProcessEnv = {}): Program {
    const inherited = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !key.startsWith("ACR_")),
    );
    const child = spawn(process.execPath, args, {
      cwd: this.dir, // not the project: nothing may depend on where it is started
      env: { ...inherited, NODE_NO_WARNINGS: "1", ...env },
      shell: false,
    });
    let output = "";
    child.stdout.on("data", (chunk) => (output += String(chunk)));
    child.stderr.on("data", (chunk) => (output += String(chunk)));
    child.stdin.on("error", () => {}); // it may have ended already
    const ended = new Promise<Ended>((resolve) => {
      child.once("close", (code, signal) => resolve({ code, signal, output }));
    });
    this.programs.push({ kill: () => child.kill("SIGKILL"), ended });
    const type = (text: string) => child.stdin.end(text);
    const kill = (signal: NodeJS.Signals) => child.kill(signal);
    return { output: () => output, kill, type, interrupt: () => child.stdin.end(), ended };
  }

  // Windows cannot send Ctrl+C to one program, so there closing the input stands for it everywhere.
  private script(code: string, env?: NodeJS.ProcessEnv): Program {
    const ctrlC = `process.stdin.on("end", () => process.emit("SIGINT")).resume();`;
    return this.run(["--input-type=module", "-e", `${ctrlC}\n${code}`], env);
  }

  // The starter with short time limits.
  stable(limits: object = {}, env?: NodeJS.ProcessEnv): Program {
    // A busy Windows computer needs seconds to start a program. Only a test of this limit sets a short one.
    const all = JSON.stringify({ startMs: 30_000, settleMs: 700, stopMs: 5000, pollMs: 50, ...limits });
    const code = `import { runStable } from ${importOf("stable-run.mjs")};
      process.exit(await runStable(${JSON.stringify(this.root)}, ${all}));`;
    return this.script(code, env);
  }

  // `dieAt`: the program is killed as if the power went, right after this step.
  release(dieAt?: string, env?: NodeJS.ProcessEnv): Program {
    const code = `import { makeRelease } from ${importOf("release.ts")};
      const control = new AbortController();
      process.on("SIGINT", () => control.abort());
      const onStep = (step) => { if (step === ${JSON.stringify(dieAt ?? null)}) process.kill(process.pid, "SIGKILL"); };
      try { await makeRelease(${JSON.stringify(this.root)}, { onStep, signal: control.signal }); }
      catch (err) { console.error(err.message); process.exit(1); }
      process.exit(0);`;
    return this.script(code, env);
  }

  // The real script, from .release/, as the user would start it with a damaged project.
  rollback(...args: string[]): Program {
    return this.run([join(this.paths.release, "rollback.mjs"), ...args]);
  }

  rollbackDyingAt(step: string): Program {
    const code = `import { goBack, planBack } from ${importOf("stable-back.mjs")};
      import { pathsOf, takeReleaseLock } from ${importOf("stable-files.mjs")};
      const paths = pathsOf(${JSON.stringify(this.root)});
      const lock = takeReleaseLock(paths);
      const onStep = (step) => { if (step === ${JSON.stringify(step)}) process.kill(process.pid, "SIGKILL"); };
      await goBack(paths, planBack(paths), console.log, { onStep });
      process.exit(0);`;
    return this.script(code);
  }

  // What the fake app wrote down: "start v1", "stop v1", ...
  log(): string[] {
    const file = join(this.data, "app.log");
    try {
      return readFileSync(file, "utf8")
        .trim()
        .split("\n")
        .map((line) => line.replace(/ \d+$/, ""));
    } catch {
      return [];
    }
  }

  notes(file = join(this.data, "app.db")): string[] {
    const db = new DatabaseSync(file);
    try {
      return db
        .prepare("SELECT text FROM notes")
        .all()
        .map((row) => String(row.text));
    } finally {
      db.close();
    }
  }

  pidOf(label: string): number {
    const lines = readFileSync(join(this.data, "app.log"), "utf8").trim().split("\n");
    return Number(
      lines
        .findLast((line) => line.startsWith(`start ${label} `))
        ?.split(" ")
        .at(-1),
    );
  }

  // True once the app has stopped after its starter was killed. Windows can end the app together with
  // its starter before it writes "stop", so there a gone process is the proof.
  stoppedByItself(label: string): boolean {
    if (process.platform === "win32") return !isAlive(this.pidOf(label));
    return this.log().includes(`stop ${label}`);
  }

  addNote(text: string): void {
    const db = new DatabaseSync(join(this.data, "app.db"));
    db.exec("PRAGMA busy_timeout = 5000");
    db.prepare("INSERT INTO notes VALUES (?)").run(text);
    db.close();
  }

  // Brings the database to `migrations`, as if such a version had run.
  makeDatabase(migrations: number, notes: string[] = []): void {
    mkdirSync(this.data, { recursive: true });
    const db = new DatabaseSync(join(this.data, "app.db"));
    db.exec("PRAGMA journal_mode = WAL");
    db.exec(
      "CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL)",
    );
    for (let n = 1; n <= migrations; n++) {
      const file = migrationFile(n);
      if (db.prepare("SELECT 1 FROM schema_migrations WHERE version = ?").get(file)) continue;
      db.exec(migrationText(n));
      db.prepare("INSERT INTO schema_migrations VALUES (?, 'now')").run(file);
    }
    for (const note of notes) db.prepare("INSERT INTO notes VALUES (?)").run(note);
    db.close();
  }

  asides(): string[] {
    return readdirSync(this.data).filter((name) => name.startsWith("app-set-aside"));
  }
}
