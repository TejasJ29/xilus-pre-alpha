// Only for tests: a pretend OpenCode, and a bench that runs one task with an adapter to its end.
import { mkdirSync, mkdtempSync, readdirSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { git } from "../gate/test-helpers.ts";
import type { BuildConfig } from "../run/build-task.ts";
import { createTaskRunner, type TaskRunner } from "../run/task-runner.ts";
import { openDatabase, type Database } from "../storage/db.ts";
import { listEvents } from "../storage/events.ts";
import { closeProposedPlan, createPlan, markPlanProposed } from "../storage/plans.ts";
import { getTask, insertTask, latestBlockedReason } from "../storage/tasks.ts";
import type { AgentAdapter } from "./adapter.ts";
import { readyRegistry } from "./test-helpers.ts";
import { removeFolder } from "../remove-folder.ts";

// What the pretend OpenCode does; see fixtures/fake-opencode.mjs. The steps are "paths", "config",
// "agent", "models" and "run".
export type FakeOpencode = {
  managed?: Record<string, unknown>; // settings that win over the app's, as a company or sign-in can set
  agent?: Record<string, unknown>; // changes what it says about the agent
  answers?: Record<string, string>; // printed instead of the real answer of a step
  exit?: Record<string, number>;
  hang?: string;
  models?: Record<string, object>; // "provider/model": what it says about it, such as its cost
  say?: string;
  sayAnswered?: string; // instead of `say`, once its prompt holds an answer to a question
  lines?: unknown[]; // the output of the run
  write?: Record<string, string>;
  recordFile?: string; // gets one JSON line for each time it ran to its end
};

export const fakeOpencodeArgs = (does: FakeOpencode = {}) => [
  fileURLToPath(new URL("./fixtures/fake-opencode.mjs", import.meta.url)),
  JSON.stringify(does),
];

export type TaskBench = {
  dir: string;
  repo: string; // a project with one commit on main
  db: Database;
  run: (adapter: AgentAdapter, config?: Partial<BuildConfig>) => Promise<BenchResult>;
  stop: () => Promise<void>; // stops whatever runs now
  close: () => Promise<void>;
};
export type BenchResult = {
  id: string;
  status: string;
  reason: string | null;
  committed: boolean;
  events: ReturnType<typeof listEvents>;
};

// Runs one task (it may only change src/a.txt) with the first agent of an adapter, to its end.
export function taskBench(): TaskBench {
  const dir = mkdtempSync(join(tmpdir(), "bench-"));
  const repo = join(dir, "repo");
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- temp path made here
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "commit", "-q", "--allow-empty", "-m", "first");
  const db = openDatabase(":memory:");
  const runners: TaskRunner[] = [];

  async function run(adapter: AgentAdapter, config: Partial<BuildConfig> = {}): Promise<BenchResult> {
    const plan = createPlan(db, { goal: "g", projectDir: repo, model: "opus" });
    markPlanProposed(db, plan.id, []);
    closeProposedPlan(db, plan.id, 1, "approved");
    const base = { goal: "Write a", allowedFiles: ["src/a.txt"], acceptanceTest: "npm test" };
    const assignedAgent = adapter.agents[0]!.id;
    const { id } = insertTask(db, { ...base, assignedAgent }, null, { planId: plan.id });
    const runner = createTaskRunner(db, {
      worktreesRoot: join(dir, "worktrees"),
      agents: await readyRegistry([adapter]),
      emptyHooksDir: join(dir, "no-hooks"),
      agentsAtOnce: { setting: 3 }, // never what this computer is big enough for
      ...config,
    });
    runners.push(runner);
    const started = runner.start(plan.id);
    if (!started.ok) throw new Error("the plan did not start");
    const isOver = () => ["blocked", "review"].includes(getTask(db, id)!.status);
    for (let waited = 0; !isOver(); waited += 20) {
      if (waited > 60_000) throw new Error("the task did not end");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const { status, branch } = getTask(db, id)!;
    const reason = status === "blocked" ? latestBlockedReason(db, id) : null;
    const committed = git(repo, "rev-parse", branch ?? "main") !== git(repo, "rev-parse", "main");
    return { id, status, reason, committed, events: listEvents(db, { taskId: id }) };
  }

  async function stop() {
    for (const runner of runners) await runner.stopRunning();
  }
  async function close() {
    await stop();
    db.close();
    removeFolder(dir);
  }
  return { dir, repo, db, run, stop, close };
}

// The adapter, but there is a link in the task's folder before anything of the tool starts. Put there by
// hand, because git on Windows may write a link of the project as a small text file.
export function withLink(
  bench: TaskBench,
  adapter: AgentAdapter,
  path: string,
  target: string,
): AgentAdapter {
  return {
    ...adapter,
    // The app asks for this once the folder is made, and looks through the folder after it.
    createReader() {
      const root = join(bench.dir, "worktrees");
      /* eslint-disable security/detect-non-literal-fs-filename -- temp paths made here */
      const [folder] = readdirSync(root);
      const link = join(root, folder!, path);
      mkdirSync(dirname(link), { recursive: true });
      symlinkSync(target, link, "junction"); // needs no special right on Windows; elsewhere a plain link
      /* eslint-enable security/detect-non-literal-fs-filename */
      return adapter.createReader();
    },
  };
}
