/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by this test */
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { lockDataDir, openDatabase, type Database } from "../../core/src/storage/db.ts";
import { listEvents, saveEvent } from "../../core/src/storage/events.ts";
import { closeProposedPlan, createPlan, getPlan, markPlanProposed } from "../../core/src/storage/plans.ts";
import { planEnd, recordPlanMergeStarted } from "../../core/src/storage/plan-final.ts";
import {
  changeTaskStatus,
  createTask,
  getTask,
  insertTask,
  latestBlockedReason,
  latestSubmission,
  planCollected,
  recordApproval,
  recordMerged,
  setTaskWorkspace,
} from "../../core/src/storage/tasks.ts";
import { removeFolder } from "../../core/src/remove-folder.ts";

let dir: string;
let dataDir: string;
let db: Database;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "acr-main-"));
  dataDir = join(dir, "data");
  mkdirSync(dataDir);
  db = openDatabase(join(dataDir, "app.db"));
});
afterEach(() => {
  db.close();
  removeFolder(dir);
});

// What the first copy of the app is busy with.
function runningWork() {
  const plan = createPlan(db, { goal: "g", projectDir: dir, model: "opus" });
  const task = createTask(db, { goal: "g", allowedFiles: ["a.ts"], acceptanceTest: "t" });
  changeTaskStatus(db, task.id, "claimed");
  changeTaskStatus(db, task.id, "working");
  return () => [getPlan(db, plan.id)?.status, getTask(db, task.id)?.status];
}

// Starts the real app as a second copy and waits until it gives up.
async function secondCopy(port: number, extra = {}): Promise<{ code: unknown; stderr: string }> {
  const env = {
    ...process.env,
    ...extra,
    ACR_PORT: String(port),
    ACR_PROJECT_DIR: dir,
    ACR_DATA_DIR: dataDir,
  };
  const child = spawn(process.execPath, [join(import.meta.dirname, "main.ts")], { env, shell: false });
  const timer = setTimeout(() => child.kill("SIGKILL"), 15_000); // only if it wrongly keeps running
  let stderr = "";
  child.stderr.on("data", (chunk) => (stderr += String(chunk)));
  const code = await new Promise((done) => child.once("close", done));
  clearTimeout(timer);
  return { code, stderr };
}

async function takePort() {
  const holder = createServer();
  await new Promise<void>((done) => holder.listen(0, "127.0.0.1", done));
  return { port: (holder.address() as AddressInfo).port, free: () => new Promise((d) => holder.close(d)) };
}

describe("a second copy of the app leaves the first copy's work alone", () => {
  it("when the port is taken", async () => {
    const states = runningWork();
    const { port, free } = await takePort();
    const { code, stderr } = await secondCopy(port);
    await free();
    expect(stderr).toMatch(/already in use/);
    expect(code).toBe(1);
    expect(states()).toEqual(["planning", "working"]);
  }, 30_000);

  it("when it uses another port but the same data folder", async () => {
    const states = runningWork();
    const lock = lockDataDir(dataDir); // held by the first copy
    const { port, free } = await takePort();
    await free(); // now a port that is certainly free
    const { code, stderr } = await secondCopy(port);
    expect(stderr).toMatch(/already using this data folder/);
    expect(code).toBe(1);
    expect(states()).toEqual(["planning", "working"]);

    expect(lockDataDir(dataDir)).toBeNull();
    lock!.release();
    const again = lockDataDir(dataDir);
    expect(again).not.toBeNull();
    again!.release();
  }, 30_000);
});

it("the running app holds the lock on its data folder, and gives it back when it ends", async () => {
  const { port, free } = await takePort();
  await free();
  const env = { ...process.env, ACR_PORT: String(port), ACR_PROJECT_DIR: dir, ACR_DATA_DIR: dataDir };
  const app = spawn(process.execPath, [join(import.meta.dirname, "main.ts")], { env, shell: false });
  const closed = new Promise((done) => app.once("close", done));
  try {
    let stdout = "";
    app.stdout.on("data", (chunk) => (stdout += String(chunk)));
    await expect.poll(() => stdout.includes("/#token="), { timeout: 20_000 }).toBe(true);
    expect(lockDataDir(dataDir)).toBeNull();
  } finally {
    app.kill("SIGKILL"); // a crash, not a clean stop
    await closed;
  }
  const lock = lockDataDir(dataDir);
  expect(lock).not.toBeNull();
  lock!.release();
}, 30_000);

it("the real app has its checks switched on, and leaves a task in review alone until it is asked", async () => {
  // A project without a "check" script, so nothing is run and no real reviewer can be started.
  const git = (...args: string[]) => {
    const who = ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false"];
    const { status, stdout } = spawnSync("git", ["-C", dir, ...who, ...args], { encoding: "utf8" });
    expect(status).toBe(0);
    return stdout.trim();
  };
  git("init", "-q", "-b", "main");
  git("commit", "-q", "--allow-empty", "-m", "first");
  const commit = git("rev-parse", "HEAD");
  const plan = createPlan(db, { goal: "g", projectDir: dir, model: "opus" });
  markPlanProposed(db, plan.id, []);
  closeProposedPlan(db, plan.id, 1, "approved");
  const input = { goal: "g", allowedFiles: ["a.ts"], acceptanceTest: "t" };
  const { id } = insertTask(db, input, null, { planId: plan.id });
  changeTaskStatus(db, id, "claimed");
  setTaskWorkspace(db, id, { branch: "main", worktreePath: dir });
  changeTaskStatus(db, id, "working", { details: { baseCommit: commit, gitLink: "x" } });
  changeTaskStatus(db, id, "review", { details: { commit } });
  // One that was being built when the app died.
  const building = insertTask(db, input, null, { planId: plan.id }).id;
  for (const to of ["claimed", "working"] as const) changeTaskStatus(db, building, to);

  const { port, free } = await takePort();
  await free();
  const env = { ...process.env, ACR_PORT: String(port), ACR_PROJECT_DIR: dir, ACR_DATA_DIR: dataDir };
  const app = spawn(process.execPath, [join(import.meta.dirname, "main.ts")], { env, shell: false });
  const closed = new Promise((done) => app.once("close", done));
  try {
    let stdout = "";
    app.stdout.on("data", (chunk) => (stdout += String(chunk)));
    await expect.poll(() => /#token=\S+\s/.test(stdout), { timeout: 20_000 }).toBe(true);
    expect(getTask(db, id)?.status).toBe("review");
    // One link for each of the two pages, with the same token, and only after the "#".
    await expect.poll(() => /studio\.html#token=\S+\s/.test(stdout)).toBe(true);
    const links = [...stdout.matchAll(/^ {2}(\w+) +(http:\S+)$/gm)].map(([, name, link]) => {
      const { pathname, search, hash } = new URL(link!);
      return { name, pathname, search, hash };
    });
    const { hash } = links[0]!;
    expect(hash).toMatch(/^#token=[\w-]{43}$/);
    expect(links).toEqual([
      { name: "Tessera", pathname: "/", search: "", hash },
      { name: "Studio", pathname: "/studio.html", search: "", hash },
    ]);
    // Its checks may have been cut off, and the start of the app must say so in the log.
    const marks = listEvents(db, { taskId: id }).filter((e) => e.type === "error");
    expect(marks.map((e) => e.payload.kind)).toEqual(["checks_interrupted"]);
    expect(getTask(db, building)?.status).toBe("blocked");
    const token = /#token=(\S+)\s/.exec(stdout)![1]!;
    const url = `http://127.0.0.1:${port}/api/tasks/${id}/check`;
    const answer = await fetch(url, { method: "POST", headers: { authorization: `Bearer ${token}` } });
    expect(answer.status).toBe(202);
    await expect.poll(() => getTask(db, id)?.status, { timeout: 10_000 }).toBe("blocked");
    expect(latestBlockedReason(db, id)).toMatch(/no "check" script/);
  } finally {
    app.kill("SIGKILL");
    await closed;
  }
}, 40_000);

it("the real app records a merge that the last run made just before it died", async () => {
  const git = (...args: string[]) => {
    const who = ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false"];
    const { status, stdout } = spawnSync("git", ["-C", dir, ...who, ...args], { encoding: "utf8" });
    expect(status).toBe(0);
    return stdout.trim();
  };
  git("init", "-q", "-b", "main");
  git("commit", "-q", "--allow-empty", "-m", "first");
  const base = git("rev-parse", "HEAD");
  const plan = createPlan(db, { goal: "g", projectDir: dir, model: "opus" });
  markPlanProposed(db, plan.id, []);
  closeProposedPlan(db, plan.id, 1, "approved");
  const input = { goal: "g", allowedFiles: ["a.ts"], acceptanceTest: "t" };
  const { id } = insertTask(db, input, null, { planId: plan.id });
  git("switch", "-q", "-c", `task/${id}`);
  writeFileSync(join(dir, "a.ts"), "1\n");
  git("add", "a.ts");
  git("commit", "-q", "-m", "work");
  const commit = git("rev-parse", "HEAD");
  git("switch", "-q", "main");
  changeTaskStatus(db, id, "claimed");
  setTaskWorkspace(db, id, { branch: `task/${id}`, worktreePath: join(dataDir, "worktrees", id) });
  changeTaskStatus(db, id, "working", { details: { baseCommit: base, gitLink: "x" } });
  changeTaskStatus(db, id, "review", { details: { commit } });
  const passed = { passed: true, verdict: "pass", commit };
  saveEvent(db, { type: "gate_result", taskId: id, payload: passed });
  saveEvent(db, { type: "review_result", taskId: id, payload: passed });
  recordApproval(db, id, latestSubmission(db, id)!);
  const merge = git("commit-tree", `${commit}^{tree}`, "-p", base, "-p", commit, "-m", "merge");
  git("update-ref", `refs/heads/plan/${plan.id}`, merge);

  const { port, free } = await takePort();
  await free();
  const env = { ...process.env, ACR_PORT: String(port), ACR_PROJECT_DIR: dir, ACR_DATA_DIR: dataDir };
  const app = spawn(process.execPath, [join(import.meta.dirname, "main.ts")], { env, shell: false });
  const closed = new Promise((done) => app.once("close", done));
  try {
    await expect.poll(() => getTask(db, id)?.status, { timeout: 20_000 }).toBe("done");
    expect(planCollected(db, plan.id)).toMatchObject({ commit: merge, tasks: [id] });
  } finally {
    app.kill("SIGKILL");
    await closed;
  }
}, 40_000);

it("the real app records a plan that went into main just before it died, and shows it", async () => {
  const git = (...args: string[]) => {
    const who = ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false"];
    const { status, stdout } = spawnSync("git", ["-C", dir, ...who, ...args], { encoding: "utf8" });
    expect(status).toBe(0);
    return stdout.trim();
  };
  git("init", "-q", "-b", "main");
  writeFileSync(join(dir, ".gitignore"), "data/\n");
  git("add", ".gitignore");
  git("commit", "-q", "-m", "first");
  const mainBefore = git("rev-parse", "HEAD");
  const plan = createPlan(db, { goal: "g", projectDir: dir, model: "opus" });
  markPlanProposed(db, plan.id, []);
  closeProposedPlan(db, plan.id, 1, "approved");
  const input = { goal: "g", allowedFiles: ["a.ts"], acceptanceTest: "t" };
  const { id } = insertTask(db, input, null, { planId: plan.id });
  for (const to of ["claimed", "working", "review"] as const) changeTaskStatus(db, id, to);
  git("switch", "-q", "-c", `plan/${plan.id}`);
  writeFileSync(join(dir, "a.ts"), "1\n");
  git("add", "a.ts");
  git("commit", "-q", "-m", "work");
  const planTip = git("rev-parse", "HEAD");
  recordMerged(db, id, {
    commit: planTip,
    mergeCommit: planTip,
    into: `plan/${plan.id}`,
    baseCommit: mainBefore,
  });
  git("switch", "-q", "main");
  git("merge", "-q", "--no-ff", "-m", "plan", `plan/${plan.id}`);
  const facts = { candidate: git("rev-parse", "HEAD"), mainBefore, planTip, branch: "main" };
  recordPlanMergeStarted(db, plan.id, { ...facts, inProject: true });

  const { port, free } = await takePort();
  await free();
  const env = { ...process.env, ACR_PORT: String(port), ACR_PROJECT_DIR: dir, ACR_DATA_DIR: dataDir };
  const app = spawn(process.execPath, [join(import.meta.dirname, "main.ts")], { env, shell: false });
  const closed = new Promise((done) => app.once("close", done));
  try {
    let stdout = "";
    app.stdout.on("data", (chunk) => (stdout += String(chunk)));
    await expect.poll(() => /#token=\S+\s/.test(stdout), { timeout: 20_000 }).toBe(true);
    expect(stdout).toContain("Recorded 1 plan(s) that went into the main branch");
    expect(planEnd(db, plan.id)).toMatchObject({ kind: "merged", merge: facts });
    const authorization = `Bearer ${/#token=(\S+)\s/.exec(stdout)![1]!}`;
    const answer = await fetch(`http://127.0.0.1:${port}/api/plans/${plan.id}`, {
      headers: { authorization },
    });
    expect(await answer.json()).toMatchObject({ final: { state: "merged", ...facts } });
  } finally {
    app.kill("SIGKILL");
    await closed;
  }
}, 40_000);

it("refuses to start on a database that a newer version changed, with a clear reason", async () => {
  db.exec("INSERT INTO schema_migrations VALUES ('999_later.sql', 'then')");
  const { port, free } = await takePort();
  await free();
  const { code, stderr } = await secondCopy(port);
  expect(stderr).toMatch(/changed by a newer version of the app \(999_later\.sql\)/);
  expect(stderr).not.toMatch(/ {4}at /); // no stack trace
  expect(code).toBe(1);
}, 30_000);

it("refuses to start when ACR_AGENTS_OFF names an agent it does not know", async () => {
  const { port, free } = await takePort();
  await free();
  const { code, stderr } = await secondCopy(port, { ACR_AGENTS_OFF: "claude-opus, claud" });
  expect(stderr).toMatch(/ACR_AGENTS_OFF is wrong: unknown agent "claud"; choose from: claude,/);
  expect(code).toBe(1);
}, 30_000);
