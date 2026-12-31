/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by tests */
// Shared by the tests of a plan's last steps: a throwaway project, plans with work that is collected
// already (made without any agent), and a task runner with fake checks and a fake reviewer.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect } from "vitest";
import type { AgentRegistry } from "../agents/registry.ts";
import { readyRegistry } from "../agents/test-helpers.ts";
import { git } from "../gate/test-helpers.ts";
import { openDatabase, type Database } from "../storage/db.ts";
import { listEvents, saveEvent, type EventType } from "../storage/events.ts";
import { closeProposedPlan, createPlan, markPlanProposed } from "../storage/plans.ts";
import {
  changeTaskStatus,
  getTask,
  insertTask,
  latestSubmission,
  planCollected,
  recordTaskStarted,
  setTaskWorkspace,
} from "../storage/tasks.ts";
import type { ChecksConfig } from "./check-work.ts";
import { createTaskRunner, type TaskRunner } from "./task-runner.ts";
import { removeFolder } from "../remove-folder.ts";

export type Files = Record<string, string>;
const fixtures = join(import.meta.dirname, "..", "runner", "fixtures");
const reviews = join(import.meta.dirname, "..", "review", "fixtures");
const everyAgent = await readyRegistry();
export const WAIT = { timeout: 20_000 };
export const REVIEWER = "You are the reviewer";

export function write(folder: string, files: Files) {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    writeFileSync(join(folder, name), text);
  }
}
export function commitAll(folder: string, files: Files, subject = "x"): string {
  write(folder, files);
  git(folder, "add", "--all");
  git(folder, "commit", "-q", "-m", subject);
  return git(folder, "rev-parse", "HEAD");
}

// What one reviewer run does (see fake-claude.mjs). Without any the reviewer says PASS.
export type ReviewAction = Record<string, unknown>;
type Options = {
  reviewer?: ReviewAction[];
  gate?: ChecksConfig["gate"];
  builder?: Record<string, Files>;
  builderActions?: ReviewAction[]; // the same, with everything fake-claude.mjs can do
  lead?: ReviewAction[]; // the Lead decides on tasks and answers questions; without it nobody does
  builderPrints?: string; // a file with other output lines for the builder
  agents?: AgentRegistry; // for a test that switches some off
  repair?: { waitsMs: number[] }; // the app repairs small problems itself
};

// The project's check: "node check.mjs" (as `npm run check` would run it). It fails when a file in src
// says "broken", and runs the text of <dir>/hostile.mjs, if there is one, as if a task had written it.
const CHECK = (dir: string) => `
import { appendFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
const at = (name) => ${JSON.stringify(dir)} + "/" + name;
appendFileSync(at("gates.log"), process.cwd() + "\\n");
if (existsSync(at("hostile.mjs"))) await import(pathToFileURL(at("hostile.mjs")));
while (existsSync(at("gate-waits"))) await new Promise((r) => setTimeout(r, 10));
const text = readdirSync("src").map((f) => readFileSync("src/" + f, "utf8")).join("");
console.log("checked everything, TOKEN=hunter2secret");
if (text.includes("broken")) { console.error("CHECK SAYS NO"); process.exitCode = 1; }
`;

export class World {
  readonly dir = realpathSync.native(mkdtempSync(join(tmpdir(), "finish-plan-")));
  readonly repo = join(this.dir, "repo");
  readonly root = join(this.dir, "data", "worktrees");
  readonly scratch = join(this.dir, "data", "scratch");
  readonly db: Database;
  readonly runners: TaskRunner[] = [];
  readonly planRepo = { projectDir: this.repo, emptyHooksDir: join(this.dir, "no-hooks") };

  // `onDisk`: a real database file, app.db, so that another program can open it too.
  constructor({ onDisk = false } = {}) {
    this.db = openDatabase(onDisk ? this.at("app.db") : ":memory:");
    mkdirSync(this.repo);
    git(this.repo, "init", "-q", "-b", "main");
    git(this.repo, "config", "core.autocrlf", "false"); // Git for Windows would change the files
    commitAll(this.repo, {
      "package.json": JSON.stringify({ scripts: { check: "node check.mjs" } }),
      "check.mjs": CHECK(this.dir),
      "readme.txt": "hello\n",
      "src/old.txt": "old\n",
      ".gitignore": "*.log\nignored/\n",
    });
  }

  async close() {
    for (const runner of this.runners) await runner.stopRunning();
    this.db.close();
    removeFolder(this.dir);
  }

  at = (name: string) => join(this.dir, name);
  git = (...args: string[]) => git(this.repo, ...args);
  main = () => this.git("rev-parse", "refs/heads/main");
  tip = (planId: string) => planCollected(this.db, planId)!.commit;
  status = (taskId: string) => getTask(this.db, taskId)?.status;
  events = (planId: string, type: EventType) =>
    listEvents(this.db, { taskId: `plan:${planId}`, limit: 10_000 }).filter((e) => e.type === type);

  runner({
    reviewer = [],
    gate,
    builder = {},
    builderActions = [],
    lead,
    builderPrints,
    agents = everyAgent,
    repair,
  }: Options = {}): TaskRunner {
    const actions = Object.entries(builder).map(([match, files]) => ({ match, write: files }));
    writeFileSync(this.at("builder.json"), JSON.stringify([...builderActions, ...actions]));
    writeFileSync(this.at("lead.json"), JSON.stringify(lead ?? []));
    writeFileSync(
      this.at("reviewer.json"),
      JSON.stringify(reviewer.map((action) => ({ match: REVIEWER, ...action }))),
    );
    const fake = (fixture: string, file: string) => [
      ...[join(fixtures, "fake-claude.mjs"), "--fixture", fixture],
      ...["--actions", this.at(file)],
    ];
    const runner = createTaskRunner(this.db, {
      worktreesRoot: this.root,
      agents,
      repair,
      command: process.execPath,
      extras: { prefixArgs: fake(builderPrints ?? join(fixtures, "builder.jsonl"), "builder.json") },
      emptyHooksDir: this.planRepo.emptyHooksDir,
      shadow: { command: this.at("no-shadow-agent"), extras: {} },
      agentsAtOnce: { setting: 3 }, // never what this computer is big enough for
      checks: {
        scratchDir: this.scratch,
        lead: lead && {
          command: process.execPath,
          extras: { prefixArgs: fake(join(reviews, "pass.jsonl"), "lead.json") },
        },
        // Without npm in between, which is slow. One test uses the real `npm run check`.
        gate: gate ?? { command: process.execPath, args: ["check.mjs"], install: false },
        reviewer: {
          command: process.execPath,
          extras: { prefixArgs: fake(join(reviews, "pass.jsonl"), "reviewer.json") },
        },
      },
    });
    this.runners.push(runner);
    return runner;
  }

  plan(goal = "make it nice"): string {
    const { id } = createPlan(this.db, { goal, projectDir: this.repo, model: "opus" });
    markPlanProposed(this.db, id, []);
    closeProposedPlan(this.db, id, 1, "approved");
    return id;
  }
  task(planId: string, goal: string, allowedFiles = [`src/${goal}.txt`]): string {
    const task = { goal, allowedFiles, acceptanceTest: `test ${goal}`, assignedAgent: "claude-haiku" };
    return insertTask(this.db, task, null, { planId }).id;
  }

  // A task whose approved work is on the plan's branch. It starts at the project's HEAD.
  collect(
    planId: string,
    goal: string,
    files: Files = { [`src/${goal}.txt`]: `${goal}\n` },
    gone: string[] = [],
  ) {
    const { db } = this;
    const id = this.task(planId, goal);
    const base = this.git("rev-parse", "HEAD");
    const worktreePath = join(this.root, id);
    this.git("worktree", "add", "-q", "-b", `task/${id}`, worktreePath, base);
    for (const file of gone) rmSync(join(worktreePath, file), { recursive: true });
    const commit = commitAll(worktreePath, files, `Task ${id}`);
    changeTaskStatus(db, id, "claimed");
    setTaskWorkspace(db, id, { branch: `task/${id}`, worktreePath });
    recordTaskStarted(db, id, { baseCommit: base, gitLink: "g" });
    changeTaskStatus(db, id, "review", { details: { commit } });
    const passed = { passed: true, verdict: "pass", commit };
    saveEvent(db, { type: "gate_result", taskId: id, payload: passed });
    saveEvent(db, { type: "review_result", taskId: id, payload: passed });
    const runner = this.runner();
    expect(runner.approve(id, latestSubmission(db, id)!.commit)).toMatchObject({ ok: true });
    return id;
  }
  // A plan with one finished task, called alpha.
  finished(files?: Files, gone?: string[]): string {
    const planId = this.plan();
    this.collect(planId, "alpha", files, gone);
    return planId;
  }

  // Runs all checks of the plan and gives the candidate that passed.
  async passed(runner: TaskRunner, planId: string): Promise<string> {
    expect(runner.final.check(planId)).toEqual({ ok: true, inMain: false });
    const view = () => runner.final.view(planId)!;
    await expect.poll(() => ["checking", "reviewing"].includes(view().state), WAIT).toBe(false);
    const { state, reason, candidate } = view();
    expect([state, reason]).toEqual(["waiting_for_ok", null]);
    return candidate!;
  }

  // Everything of the user's project, byte for byte: all files, main, HEAD, the index and the config.
  project(): Map<string, string> {
    const found = new Map<string, string>();
    const read = (path: string) => found.set(path, readFileSync(join(this.repo, path)).toString("base64"));
    const walk = (folder: string) => {
      for (const entry of readdirSync(join(this.repo, folder), { withFileTypes: true })) {
        const path = join(folder, entry.name);
        if (path === ".git") continue;
        if (entry.isDirectory()) walk(path);
        else if (entry.isSymbolicLink()) found.set(path, "link");
        else read(path);
      }
    };
    walk(".");
    for (const name of ["HEAD", "index", "config"]) read(join(".git", name));
    found.set("branches", this.git("for-each-ref", "--format=%(refname) %(objectname)", "refs/heads"));
    return found;
  }
  candidateRefs = () => this.git("for-each-ref", "--format=%(objectname)", "refs/agent-control-room");
  scratchLeft = () => (existsSync(this.scratch) ? readdirSync(this.scratch) : []);
}

export const refusal = (reason: RegExp) => ({
  ok: false,
  kind: "refused",
  reason: expect.stringMatching(reason) as unknown,
});
