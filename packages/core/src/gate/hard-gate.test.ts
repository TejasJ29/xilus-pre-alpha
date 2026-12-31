/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by this test */
import { afterEach, describe, expect, test, vi } from "vitest";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { killTree } from "../process-tree.ts";
import { openDatabase } from "../storage/db.ts";
import { listEvents } from "../storage/events.ts";
import { createTask, getTask } from "../storage/tasks.ts";
import { runHardGate, capFiles, type HardGateOptions } from "./hard-gate.ts";
import { endLeftover, fixture, git, makeTaskRepo, makeTempDir } from "./test-helpers.ts";

// The real one, except in tests that need a kill which cannot be confirmed.
vi.mock("../process-tree.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../process-tree.ts")>();
  return { ...real, killTree: vi.fn(real.killTree) };
});
// Really kills, so the test leaves nothing behind, but says that it could not.
async function failOneKill() {
  const real = await vi.importActual<typeof import("../process-tree.ts")>("../process-tree.ts");
  vi.mocked(killTree).mockImplementationOnce((pid) => {
    real.killTree(pid);
    return { status: 1, output: "access denied" };
  });
}

const cleanups: string[] = [];
const pidFiles: string[] = [];
afterEach(() => {
  // Not every platform uses up failOneKill in every test; what is left must not hit the next one.
  vi.mocked(killTree).mockReset(); // back to the real one
  while (pidFiles.length) endLeftover(pidFiles.pop()!);
  while (cleanups.length) rmSync(cleanups.pop()!, { recursive: true, force: true });
});

type Setup = {
  repo: string;
  scratch: string;
  run: (mode: string, extra?: Partial<HardGateOptions>) => ReturnType<typeof runHardGate>;
};

// Builds a task whose worktree is `repo`; `run` records one gate and checks the common rules.
function setup(allowedFiles: string[], opts: { repo?: string; branch?: string | null } = {}): Setup {
  const repo = opts.repo ?? makeTaskRepo();
  const scratch = makeTempDir("scratch-");
  cleanups.push(repo, scratch);
  const db = openDatabase(":memory:");
  const task = createTask(db, { goal: "g", allowedFiles, acceptanceTest: "t" });
  const branch = opts.branch === undefined ? "task" : opts.branch;
  db.prepare("UPDATE tasks SET worktree_path = ?, branch = ? WHERE id = ?").run(repo, branch, task.id);
  const run = async (mode: string, extra: Partial<HardGateOptions> = {}) => {
    const worktrees = existsSync(join(repo, ".git")) && git(repo, "worktree", "list");
    const result = await runHardGate(
      db,
      { taskId: task.id, baseRef: "main" },
      {
        scratchDir: scratch,
        command: process.execPath,
        args: [fixture, mode],
        timeoutMs: 20_000,
        install: false,
        ...extra,
      },
    );
    const events = listEvents(db, { taskId: task.id }).filter((e) => e.type === "gate_result");
    expect(events).toHaveLength(1);
    expect(events[0]!.payload).toEqual({ ...result });
    expect(getTask(db, task.id)?.status).toBe("todo"); // status untouched
    expect(readdirSync(scratch)).toEqual([]); // the fresh checkout is always removed
    expect(existsSync(join(repo, ".git")) && git(repo, "worktree", "list")).toBe(worktrees);
    return result;
  };
  return { repo, scratch, run };
}

describe("runHardGate", () => {
  test("passes when files are allowed and checks pass", async () => {
    expect(await setup(["src/"]).run("pass")).toMatchObject({
      passed: true,
      stage: "hard",
      filesOk: true,
      checksPassed: true,
      exitCode: 0,
    });
  });

  test("leaves the user's own worktree alone while its folder is away", async () => {
    const { repo, run } = setup(["src/"]);
    const own = join(makeTempDir("own-"), "own");
    cleanups.push(join(own, ".."));
    git(repo, "worktree", "add", "-q", "-b", "own", own);
    rmSync(own, { recursive: true }); // as if its drive was unplugged
    await run("pass"); // checks that git still lists the same worktrees
    expect(git(repo, "worktree", "list")).toContain("[own]");
  });

  test("a file outside allowed_files fails and skips the checks", async () => {
    const r = await setup(["docs/"]).run("pass");
    expect(r).toMatchObject({ passed: false, filesOk: false, checksPassed: false, exitCode: null });
    expect(r.outsideFiles).toEqual(["src/ok.ts"]);
    expect(r.outputTail).toContain("checks skipped");
  });

  test("failing checks fail the gate", async () => {
    expect(await setup(["src/"]).run("fail")).toMatchObject({ passed: false, filesOk: true, exitCode: 1 });
  });

  test("a timeout is reported and the fresh checkout is still removed", async () => {
    const r = await setup(["src/"]).run("hang", { timeoutMs: 1500 });
    expect(r).toMatchObject({ passed: false, timedOut: true });
  });

  test("a failing install stops the gate before the checks", async () => {
    const r = await setup(["src/"]).run("pass", {
      install: { command: process.execPath, args: [fixture, "fail"] },
    });
    expect(r).toMatchObject({ passed: false, filesOk: true, checksPassed: false, exitCode: 1 });
    expect(r.outputTail).toContain("install failed");
  });

  test("the branch is tested, not HEAD", async () => {
    const s = setup(["src/"]);
    // Commit a disallowed file on a detached HEAD: the task branch itself does not have it.
    git(s.repo, "switch", "--detach");
    writeFileSync(join(s.repo, "evil.txt"), "x\n");
    git(s.repo, "add", ".");
    git(s.repo, "commit", "-m", "evil");
    expect(await s.run("pass")).toMatchObject({ passed: true });
  });

  test("uncommitted and untracked files fail the gate", async () => {
    const s = setup(["src/"]);
    writeFileSync(join(s.repo, "src", "ok.ts"), "edited\n");
    writeFileSync(join(s.repo, "loose.txt"), "x\n");
    const r = await s.run("pass");
    expect(r).toMatchObject({ passed: false, filesOk: false });
    expect(r.outputTail).toContain("uncommitted changes in worktree");
    expect(r.outsideFiles.sort()).toEqual(["loose.txt", "src/ok.ts"]);
  });

  test("a key that a later commit took out again still fails the gate, before the checks", async () => {
    const s = setup(["src/"]);
    const key = `ghp${"_"}q8Zr2Lw9Tn4Vb7Ks3Hd6Jf1Mx5Pc0GyRtUe`;
    for (const text of [key, "clean"]) {
      writeFileSync(join(s.repo, "src", "ok.ts"), `${text}\n`);
      git(s.repo, "commit", "-qam", "more");
    }
    const r = await s.run("pass");
    expect(r).toMatchObject({ passed: false, filesOk: false, checksPassed: false, exitCode: null });
    expect(r.outputTail).toContain("a real key or password in src/ok.ts line 1");
    expect(r.outputTail).not.toContain(key);
  });

  test("a committed symlink fails the gate", async () => {
    const s = setup(["src/", "link"]);
    git(
      s.repo,
      "update-index",
      "--add",
      "--cacheinfo",
      `120000,${git(s.repo, "rev-parse", "HEAD:base.txt")},link`,
    );
    git(s.repo, "commit", "-m", "link");
    git(s.repo, "reset", "--hard"); // put a file on disk so the worktree is clean
    const r = await s.run("pass");
    expect(r).toMatchObject({ passed: false });
    expect(r.outputTail).toContain("symlink or submodule");
    expect(r.outsideFiles).toEqual(["link"]);
  });

  test("the checks run in a fresh checkout: ignored files are absent and poison stays out", async () => {
    const s = setup(["src/"]);
    mkdirSync(join(s.repo, "node_modules"));
    writeFileSync(join(s.repo, "node_modules", "local.txt"), "x");
    expect(await s.run("isolated")).toMatchObject({ passed: true });
    expect(existsSync(join(s.repo, "node_modules", "poison.txt"))).toBe(false);
  });

  test("a task without a branch fails", async () => {
    const r = await setup(["src/"], { branch: null }).run("pass");
    expect(r).toMatchObject({ passed: false });
    expect(r.outputTail).toContain("no branch");
  });

  test("a bad branch name is recorded as a failed gate, not a crash", async () => {
    const r = await setup(["src/"], { branch: "--output=x" }).run("pass");
    expect(r.passed).toBe(false);
    expect(r.outputTail).toContain("unsafe ref");
  });

  test("many odd file names are capped and cleaned", async () => {
    const s = setup(["docs/"]);
    mkdirSync(join(s.repo, "other"));
    for (let i = 0; i < 60; i++) writeFileSync(join(s.repo, "other", `f${i}.txt`), "x");
    writeFileSync(join(s.repo, "other", "token=abcd1234secretvalue.txt"), "x");
    git(s.repo, "add", ".");
    git(s.repo, "commit", "-m", "many");
    const r = await s.run("pass");
    expect(r.outsideFiles).toHaveLength(50);
    expect(r.moreFiles).toBe(62 - 50); // 60 + secret-named + src/ok.ts = 62
    expect(JSON.stringify(r)).not.toContain("abcd1234secretvalue");
  });

  test("reports the commit it tested, also when the checks fail, and none when it tested nothing", async () => {
    const s = setup(["src/"]);
    expect((await s.run("pass")).commit).toBe(git(s.repo, "rev-parse", "task"));
    const f = setup(["src/"]);
    expect((await f.run("fail")).commit).toBe(git(f.repo, "rev-parse", "task"));
    expect((await setup(["docs/"]).run("pass")).commit).toBeNull();
  });

  test("a stopped gate fails, runs nothing more and removes its checkout", async () => {
    const stopper = new AbortController();
    const running = setup(["src/"]).run("hang", { signal: stopper.signal });
    setTimeout(() => stopper.abort(), 300);
    expect(await running).toMatchObject({ passed: false, timedOut: false });
    // Stopped during the install: the checks (which would pass) are not started.
    const again = new AbortController();
    const installing = setup(["src/"]).run("pass", {
      signal: again.signal,
      install: { command: process.execPath, args: [fixture, "hang"] },
    });
    setTimeout(() => again.abort(), 300);
    expect(await installing).toMatchObject({ passed: false, checksPassed: false });
  });
});

describe("capFiles", () => {
  test("shortens long paths and redacts secrets", () => {
    const { outsideFiles } = capFiles(["a/".repeat(300), "token=abcd1234secretvalue"]);
    expect(outsideFiles[0]!.length).toBeLessThan(260);
    expect(outsideFiles[1]).not.toContain("abcd1234secretvalue");
  });
});

test("a missing scratch folder is a failed gate", async () => {
  const repo = makeTaskRepo();
  cleanups.push(repo);
  const db = openDatabase(":memory:");
  const task = createTask(db, { goal: "g", allowedFiles: ["src/"], acceptanceTest: "t" });
  db.prepare("UPDATE tasks SET worktree_path = ?, branch = 'task' WHERE id = ?").run(repo, task.id);
  const r = await runHardGate(db, { taskId: task.id, baseRef: "main" }, { scratchDir: join(repo, "nope") });
  expect(r.passed).toBe(false);
});

// Windows looks for what is left through PowerShell, which can take many seconds: hence the long limits.
describe("something that may still run", { timeout: 90_000 }, () => {
  function gateFor() {
    const repo = makeTaskRepo();
    const scratch = makeTempDir("scratch-");
    cleanups.push(repo, scratch);
    const db = openDatabase(":memory:");
    const task = createTask(db, { goal: "g", allowedFiles: ["src/"], acceptanceTest: "t" });
    db.prepare("UPDATE tasks SET worktree_path = ?, branch = 'task' WHERE id = ?").run(repo, task.id);
    const pids = makeTempDir("pid-");
    cleanups.push(pids);
    const pidFile = join(pids, "leftover");
    pidFiles.push(pidFile);
    const node = (mode: string) => ({ command: process.execPath, args: [fixture, mode, pidFile] });
    const run = (install: string, checks: string, extra: Partial<HardGateOptions> = {}) =>
      runHardGate(
        db,
        { taskId: task.id, baseRef: "main" },
        { scratchDir: scratch, install: node(install), ...node(checks), timeoutMs: 60_000, ...extra },
      );
    return { db, scratch, run };
  }

  test("a stopped install that may live on keeps its checkout", async () => {
    const { scratch, run } = gateFor();
    await failOneKill();
    const stopper = new AbortController();
    setTimeout(() => stopper.abort(), 300);
    const result = await run("hang", "pass", { signal: stopper.signal });
    expect(result).toMatchObject({ passed: false, mayStillRun: true });
    expect(readdirSync(scratch)).toHaveLength(1);
  });

  test("checks that ran out of time and could not be ended: the log says so", async () => {
    const { db, run } = gateFor();
    await failOneKill();
    const result = await run("hang", "pass", { timeoutMs: 1000 });
    expect(result).toMatchObject({ passed: false, timedOut: true, mayStillRun: true });
    const saved = listEvents(db, {}).find(({ type }) => type === "gate_result");
    expect(saved?.payload).toMatchObject({ timedOut: true, mayStillRun: true });
  });

  test("what an install left behind is still known after checks that went well", async () => {
    const { scratch, run } = gateFor();
    await failOneKill();
    expect(await run("leftover", "pass")).toMatchObject({ passed: true, mayStillRun: true });
    expect(readdirSync(scratch)).toHaveLength(1);
  });

  test("and also when the checks cannot be started at all", async () => {
    const { scratch, run } = gateFor();
    await failOneKill();
    // A NUL in an argument makes spawn throw at once.
    const result = await run("leftover", "pass", { args: ["\0"] });
    expect(result).toMatchObject({ passed: false, mayStillRun: true });
    expect(readdirSync(scratch)).toHaveLength(1);
  });

  test("a result that cannot be saved is no pass, and still says what may live on", async () => {
    const { db, run } = gateFor();
    vi.spyOn(console, "error").mockImplementation(() => {});
    db.exec(`CREATE TRIGGER full BEFORE INSERT ON events WHEN NEW.type = 'gate_result'
             BEGIN SELECT RAISE(ABORT, 'disk full'); END`);
    // No exit code: the work itself did not fail, so this must not become a fix round.
    expect(await run("pass", "pass")).toMatchObject({ passed: false, exitCode: null, mayStillRun: false });
    await failOneKill();
    expect(await run("leftover", "pass")).toMatchObject({ passed: false, mayStillRun: true });
  });
});
