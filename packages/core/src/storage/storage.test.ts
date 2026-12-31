import { beforeEach, describe, expect, test } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { NewerDatabaseError, openDatabase, type Database } from "./db.ts";
import { listEvents, listLatestEvents, MAX_PAYLOAD_BYTES, saveEvent } from "./events.ts";
import { createPlan, getPlan } from "./plans.ts";
import {
  approvedCommit,
  blockTasksLeftRunning,
  changeTaskStatus,
  checksPassed,
  countRetries,
  createTask,
  getTask,
  insertTask,
  endPass,
  latestBlockedReason,
  latestFailure,
  latestSubmission,
  latestWorkBlock,
  listLockingTasks,
  listPlanTasks,
  recordApproval,
  recordTaskStarted,
  sendTaskBack,
  setTaskWorkspace,
  submittedCheckFiles,
  submittedCommit,
  tryReport,
  type NewTask,
} from "./tasks.ts";
import { checkTransition, MAX_FIX_ROUNDS, TASK_STATUSES, type TaskStatus } from "./task-states.ts";

const sampleTask: NewTask = {
  goal: "Add a login form",
  allowedFiles: ["packages/web/src/LoginForm.tsx"],
  acceptanceTest: "npm test -- LoginForm",
};

let db: Database;
beforeEach(() => {
  db = openDatabase(":memory:");
});

describe("database", () => {
  test("an old database gains the template column and keeps its plans", () => {
    const tmpRoot = join(import.meta.dirname, "..", "..", "..", "..", ".tmp");
    mkdirSync(tmpRoot, { recursive: true });
    const dir = mkdtempSync(join(tmpRoot, "db-old-"));
    try {
      const path = join(dir, "old.db");
      // Build the database the way it looked before migration 003.
      const old = new DatabaseSync(path);
      old.exec("CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL)");
      for (const file of ["001_init.sql", "002_plans.sql"]) {
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed names in this folder
        old.exec(readFileSync(join(import.meta.dirname, "migrations", file), "utf8"));
        old.prepare("INSERT INTO schema_migrations VALUES (?, 'then')").run(file);
      }
      old.exec(
        "INSERT INTO plans (id, goal, project_dir, model, created_at, updated_at) VALUES ('p1', 'Old goal', '/p', 'opus', 'then', 'then')",
      );
      old.close();

      const upgraded = openDatabase(path);
      expect(getPlan(upgraded, "p1")).toMatchObject({ goal: "Old goal", template: null, team: null });
      upgraded.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("an old database gains revision and plan_id, keeping its plans and tasks", () => {
    const tmpRoot = join(import.meta.dirname, "..", "..", "..", "..", ".tmp");
    mkdirSync(tmpRoot, { recursive: true });
    const dir = mkdtempSync(join(tmpRoot, "db-old-"));
    try {
      const path = join(dir, "old.db");
      // Build the database the way it looked before migration 004.
      const old = new DatabaseSync(path);
      old.exec("CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL)");
      for (const file of ["001_init.sql", "002_plans.sql", "003_plan_template.sql"]) {
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed names in this folder
        old.exec(readFileSync(join(import.meta.dirname, "migrations", file), "utf8"));
        old.prepare("INSERT INTO schema_migrations VALUES (?, 'then')").run(file);
      }
      old.exec(
        "INSERT INTO plans (id, goal, project_dir, model, status, tasks, created_at, updated_at) VALUES ('p1', 'Old goal', '/p', 'opus', 'proposed', '[]', 'then', 'then')",
      );
      old.exec(
        "INSERT INTO tasks (id, goal, allowed_files, acceptance_test, created_at, updated_at) VALUES ('k1', 'Old task', '[\"a\"]', 't', 'then', 'then')",
      );
      old.close();

      const upgraded = openDatabase(path);
      expect(getPlan(upgraded, "p1")).toMatchObject({ goal: "Old goal", status: "proposed", revision: 1 });
      expect(getTask(upgraded, "k1")).toMatchObject({ goal: "Old task", planId: null });
      upgraded.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("an old database gains the task role, keeping its tasks", () => {
    const tmpRoot = join(import.meta.dirname, "..", "..", "..", "..", ".tmp");
    mkdirSync(tmpRoot, { recursive: true });
    const dir = mkdtempSync(join(tmpRoot, "db-old-"));
    try {
      const path = join(dir, "old.db");
      // Build the database the way it looked before migration 005.
      const old = new DatabaseSync(path);
      old.exec("CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL)");
      for (const file of [
        "001_init.sql",
        "002_plans.sql",
        "003_plan_template.sql",
        "004_plan_approval.sql",
      ]) {
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed names in this folder
        old.exec(readFileSync(join(import.meta.dirname, "migrations", file), "utf8"));
        old.prepare("INSERT INTO schema_migrations VALUES (?, 'then')").run(file);
      }
      old.exec(
        "INSERT INTO tasks (id, goal, allowed_files, acceptance_test, status, created_at, updated_at) VALUES ('k1', 'Old task', '[\"a\"]', 't', 'review', 'then', 'then')",
      );
      old.close();

      const upgraded = openDatabase(path);
      expect(getTask(upgraded, "k1")).toMatchObject({ goal: "Old task", status: "review", role: null });
      expect(createTask(upgraded, { ...sampleTask, role: "app" }).role).toBe("app");
      upgraded.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("refuses a database that a newer version changed, and leaves it alone", () => {
    const tmpRoot = join(import.meta.dirname, "..", "..", "..", "..", ".tmp");
    mkdirSync(tmpRoot, { recursive: true });
    const dir = mkdtempSync(join(tmpRoot, "db-newer-"));
    try {
      const path = join(dir, "newer.db");
      const newer = openDatabase(path);
      newer.exec("DELETE FROM schema_migrations WHERE version = '005_task_role.sql'");
      newer.exec("INSERT INTO schema_migrations VALUES ('999_later.sql', 'then')");
      newer.close();
      expect(() => openDatabase(path)).toThrow(NewerDatabaseError);
      expect(() => openDatabase(path)).toThrow(/changed by a newer version of the app \(999_later\.sql\)/);
      const now = new DatabaseSync(path);
      const versions = now.prepare("SELECT version FROM schema_migrations").all();
      now.close();
      expect(versions.map((v) => v.version)).not.toContain("005_task_role.sql"); // no migration ran
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("migrations run once, even when the database is opened again", () => {
    // .tmp is git-ignored, so a fresh checkout (like the merge gate's worktrees) does not have it yet.
    const tmpRoot = join(import.meta.dirname, "..", "..", "..", "..", ".tmp");
    mkdirSync(tmpRoot, { recursive: true });
    const dir = mkdtempSync(join(tmpRoot, "db-"));
    try {
      const path = join(dir, "test.db");
      const first = openDatabase(path);
      saveEvent(first, { type: "error", payload: { n: 1 } });
      first.close();
      const second = openDatabase(path);
      const versions = second.prepare("SELECT version FROM schema_migrations").all();
      expect(versions.map((v) => v.version)).toEqual([
        "001_init.sql",
        "002_plans.sql",
        "003_plan_template.sql",
        "004_plan_approval.sql",
        "005_task_role.sql",
        "006_allowance_index.sql",
        "007_plan_team.sql",
        "008_approval_index.sql",
        "009_decision_index.sql",
        "010_type_index.sql",
      ]);
      expect(listEvents(second)).toHaveLength(1); // data survived, nothing re-created
      second.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("events", () => {
  test("come back oldest first with their payload", () => {
    saveEvent(db, { type: "task_created", taskId: "t1", payload: { n: 1 } });
    saveEvent(db, { type: "tool_called", agentId: "a1", taskId: "t1", payload: { n: 2 } });
    saveEvent(db, { type: "error", payload: { n: 3 } });
    const events = listEvents(db);
    expect(events.map((e) => e.payload.n)).toEqual([1, 2, 3]);
    expect(events[1]).toMatchObject({ agentId: "a1", taskId: "t1", type: "tool_called" });
  });

  test("can be filtered by task and fetched after a given id", () => {
    const first = saveEvent(db, { type: "task_created", taskId: "t1" });
    saveEvent(db, { type: "task_created", taskId: "t2" });
    saveEvent(db, { type: "task_claimed", taskId: "t1" });
    expect(listEvents(db, { taskId: "t1" }).map((e) => e.type)).toEqual(["task_created", "task_claimed"]);
    expect(listEvents(db, { afterId: first.id })).toHaveLength(2);
  });

  test("cannot be edited or deleted, even with raw SQL", () => {
    saveEvent(db, { type: "error", payload: { secret: false } });
    expect(() => db.exec("UPDATE events SET type = 'merged'")).toThrow(/append-only/);
    expect(() => db.exec("DELETE FROM events")).toThrow(/append-only/);
    expect(listEvents(db)).toHaveLength(1);
  });

  test("store a payload over 64 KB as a short note with a 4 KB preview", () => {
    const big = { text: "x".repeat(70 * 1024) };
    const saved = saveEvent(db, { type: "agent_message", payload: big });
    const stored = listEvents(db)[0]?.payload;
    expect(stored).toEqual(saved.payload);
    expect(stored).toMatchObject({ truncated: true, bytes: JSON.stringify(big).length });
    expect(String(stored?.preview)).toHaveLength(4096);
    expect(String(stored?.preview).startsWith('{"text":"xxx')).toBe(true);
    // Exactly at the limit is still stored as it is.
    const edge = { t: "y".repeat(MAX_PAYLOAD_BYTES - '{"t":""}'.length) };
    expect(JSON.stringify(edge).length).toBe(MAX_PAYLOAD_BYTES);
    expect(saveEvent(db, { type: "agent_message", payload: edge }).payload).toEqual(edge);
  });

  test("count payload size in bytes, not characters", () => {
    const wide = { text: "\u00e9".repeat(40 * 1024) }; // 2 bytes each in UTF-8: about 80 KB
    expect(saveEvent(db, { type: "agent_message", payload: wide }).payload).toMatchObject({
      truncated: true,
    });
  });

  test("reject unknown event types", () => {
    // @ts-expect-error: simulating untrusted input
    expect(() => saveEvent(db, { type: "rm -rf" })).toThrow(/unknown event type/);
  });
});

describe("tasks", () => {
  test("are created as todo with every template field, and logged", () => {
    const task = createTask(db, { ...sampleTask, dependencies: ["other"], role: "frontend" });
    expect(getTask(db, task.id)).toEqual(task);
    expect(task).toMatchObject({
      status: "todo",
      allowedFiles: sampleTask.allowedFiles,
      dependencies: ["other"],
      role: "frontend",
      planId: null,
      failedReviews: 0,
    });
    expect(listEvents(db, { taskId: task.id }).map((e) => e.type)).toEqual(["task_created"]);
  });

  test("have no role when none is given", () => {
    expect(createTask(db, sampleTask).role).toBeNull();
  });

  test("need a goal, allowed files and an acceptance test", () => {
    expect(() => createTask(db, { ...sampleTask, goal: "  " })).toThrow(/goal/);
    expect(() => createTask(db, { ...sampleTask, acceptanceTest: "" })).toThrow(/acceptance test/);
    expect(() => createTask(db, { ...sampleTask, allowedFiles: [] })).toThrow(/allowed file/);
    expect(listEvents(db)).toHaveLength(0); // nothing half-written
  });

  test("reject control characters, but allow tabs and line breaks in goals and acceptance tests", () => {
    // NUL, ESC, BEL, DEL, a C1 control (U+0085), a bidi override (U+202E), a bidi isolate (U+2066)
    const bads = [
      "a\u0000b",
      "a\u001bb",
      "a\u0007b",
      "a\u007fb",
      "a\u0085b",
      `a${String.fromCharCode(0x202e)}b`,
      `a${String.fromCharCode(0x2066)}b`,
      // invisible: zero-width space, BOM, line separator, a Unicode tag character
      `a${String.fromCodePoint(0x200b)}b`,
      `a${String.fromCodePoint(0xfeff)}b`,
      `a${String.fromCodePoint(0x2028)}b`,
      `a${String.fromCodePoint(0xe0041)}b`,
    ];
    for (const bad of bads) {
      expect(() => createTask(db, { ...sampleTask, goal: bad }), JSON.stringify(bad)).toThrow(
        /goal.*control/,
      );
      expect(() => createTask(db, { ...sampleTask, acceptanceTest: bad })).toThrow(
        /acceptance test.*control/,
      );
      expect(() => createTask(db, { ...sampleTask, allowedFiles: [bad] })).toThrow(/allowed files.*control/);
    }
    // File names get no line breaks or tabs at all.
    for (const bad of ["a\nb", "a\rb", "a\tb"]) {
      expect(() => createTask(db, { ...sampleTask, allowedFiles: [bad] })).toThrow(/allowed files.*control/);
    }
    expect(listEvents(db)).toHaveLength(0);
    const text = "Line one\n\tLine two\r\nLine three";
    const ok = createTask(db, { ...sampleTask, goal: text, acceptanceTest: "a\nb" });
    expect(ok.goal).toBe(text);
  });

  test("follow the normal path todo -> claimed -> working -> review -> done", () => {
    const { id } = createTask(db, sampleTask);
    for (const status of ["claimed", "working", "review", "done"] as const) {
      expect(changeTaskStatus(db, id, status).status).toBe(status);
    }
    expect(listEvents(db, { taskId: id }).map((e) => e.type)).toEqual([
      "task_created",
      "task_claimed",
      "task_started",
      "task_submitted",
      "merged",
    ]);
  });

  test("refuse moves that skip or reverse the path", () => {
    const { id } = createTask(db, sampleTask);
    expect(() => changeTaskStatus(db, id, "working")).toThrow(/todo -> working is not allowed/);
    expect(() => changeTaskStatus(db, id, "done")).toThrow(/not allowed/);
    expect(getTask(db, id)?.status).toBe("todo");
  });

  test("a done task cannot change, not even to cancelled", () => {
    const { id } = createTask(db, sampleTask);
    for (const status of ["claimed", "working", "review", "done"] as const) changeTaskStatus(db, id, status);
    expect(() => changeTaskStatus(db, id, "working")).toThrow(/done/);
    expect(() => changeTaskStatus(db, id, "cancelled")).toThrow(/done/);
  });

  test("cancelled is final and can be reached from any active state", () => {
    for (const steps of [
      [],
      ["claimed"],
      ["claimed", "working"],
      ["claimed", "working", "review"],
    ] as const) {
      const { id } = createTask(db, sampleTask);
      for (const status of steps) changeTaskStatus(db, id, status);
      expect(changeTaskStatus(db, id, "cancelled", { reason: "user stopped it" }).status).toBe("cancelled");
      expect(() => changeTaskStatus(db, id, "todo")).toThrow(/final/);
    }
  });

  test("blocked returns only to the state it came from", () => {
    const { id } = createTask(db, sampleTask);
    changeTaskStatus(db, id, "claimed");
    changeTaskStatus(db, id, "working");
    const blocked = changeTaskStatus(db, id, "blocked", { reason: "agent crashed" });
    expect(blocked).toMatchObject({ status: "blocked", statusBeforeBlock: "working" });
    expect(() => changeTaskStatus(db, id, "review")).toThrow(/only return to working/);
    const back = changeTaskStatus(db, id, "working");
    expect(back).toMatchObject({ status: "working", statusBeforeBlock: null });
    expect(
      listEvents(db, { taskId: id })
        .map((e) => e.type)
        .slice(-2),
    ).toEqual(["task_blocked", "task_unblocked"]);
  });

  test("a failed review goes back to working, and the next failure after the limit blocks it", () => {
    const { id } = createTask(db, { ...sampleTask, assignedAgent: "frontend" });
    changeTaskStatus(db, id, "claimed");
    changeTaskStatus(db, id, "working");

    for (let round = 1; round <= MAX_FIX_ROUNDS; round++) {
      changeTaskStatus(db, id, "review");
      const back = changeTaskStatus(db, id, "working", { reason: `tests failed (${round})` });
      expect(back).toMatchObject({ status: "working", failedReviews: round, assignedAgent: "frontend" });
    }

    changeTaskStatus(db, id, "review");
    const escalated = changeTaskStatus(db, id, "working", { reason: "still failing" });
    expect(escalated).toMatchObject({ status: "blocked", statusBeforeBlock: "review", failedReviews: 4 });

    const reviews = listEvents(db, { taskId: id }).filter((e) => e.type === "review_result");
    expect(reviews.map((e) => e.payload.round)).toEqual([1, 2, 3, 4]);
    expect(reviews.every((e) => e.agentId === "frontend" && e.payload.passed === false)).toBe(true);
  });

  test("a failed change leaves no trace: no status change and no event", () => {
    const { id } = createTask(db, sampleTask);
    const before = listEvents(db).length;
    expect(() => changeTaskStatus(db, id, "review")).toThrow();
    expect(listEvents(db)).toHaveLength(before);
  });

  test("unknown tasks and statuses are rejected", () => {
    expect(() => changeTaskStatus(db, "missing", "claimed")).toThrow(/no task/);
    const { id } = createTask(db, sampleTask);
    // @ts-expect-error: simulating untrusted input
    expect(() => changeTaskStatus(db, id, "finished")).toThrow(/unknown task status/);
  });
});

describe("checkTransition", () => {
  test("leaving blocked: back where it was, or anew as claimed after checks, and nothing else", () => {
    for (const before of ["todo", "claimed", "working", "review"] as const) {
      const moves = TASK_STATUSES.filter((to) => checkTransition("blocked", to, before).ok);
      const newTry = before === "review" ? ["claimed"] : [];
      expect(moves).toEqual(TASK_STATUSES.filter((s) => [before, ...newTry, "cancelled"].includes(s)));
    }
  });

  test("cannot block a task that is already blocked", () => {
    expect(checkTransition("blocked", "blocked", "working").ok).toBe(false);
  });
});

describe("listLatestEvents", () => {
  test("returns the newest N events, oldest first, optionally for one task", () => {
    const db = openDatabase(":memory:");
    for (let i = 1; i <= 5; i++)
      saveEvent(db, { type: "agent_message", taskId: i % 2 ? "a" : "b", payload: { i } });
    expect(listLatestEvents(db, 3).map((e) => e.payload.i)).toEqual([3, 4, 5]);
    expect(listLatestEvents(db, 2, "a").map((e) => e.payload.i)).toEqual([3, 5]);
    expect(listLatestEvents(db, 50)).toHaveLength(5); // fewer than asked: all of them
    db.close();
  });
});

describe("tasks of a running plan", () => {
  test("listPlanTasks returns only that plan's tasks, in creation order", () => {
    const plan = () => createPlan(db, { goal: "g", projectDir: "/p", model: "opus" }).id;
    const [mine, other] = [plan(), plan()];
    const ids = ["c", "a", "b"].map((id) => insertTask(db, sampleTask, null, { id, planId: mine }).id);
    insertTask(db, sampleTask, null, { planId: other });
    createTask(db, sampleTask);
    expect(listPlanTasks(db, mine).map((t) => t.id)).toEqual(ids);
  });

  test("setTaskWorkspace stores both values; details go into the event but cannot fake the states", () => {
    const { id } = createTask(db, sampleTask);
    changeTaskStatus(db, id, "claimed");
    const workspace = { branch: "task/x", worktreePath: "/w/x" };
    expect(setTaskWorkspace(db, id, workspace)).toMatchObject({ ...workspace, status: "claimed" });
    changeTaskStatus(db, id, "working", { details: { baseCommit: "abc", to: "done" } });
    expect(listEvents(db, { taskId: id }).at(-1)).toMatchObject({
      type: "task_started",
      payload: { baseCommit: "abc", from: "claimed", to: "working" },
    });
  });

  test("blockTasksLeftRunning blocks claimed and working tasks only", () => {
    const at = (...path: ("claimed" | "working" | "review")[]) => {
      const { id } = createTask(db, sampleTask);
      for (const status of path) changeTaskStatus(db, id, status);
      return id;
    };
    const [todo, claimed, working, review] = [
      at(),
      at("claimed"),
      at("claimed", "working"),
      at("claimed", "working", "review"),
    ];
    expect(blockTasksLeftRunning(db, "restarted")).toEqual([claimed, working]);
    expect([todo, claimed, working, review].map((id) => getTask(db, id!)?.status)).toEqual([
      "todo",
      "blocked",
      "blocked",
      "review",
    ]);
    expect(latestBlockedReason(db, working!)).toBe("restarted");
    expect(latestBlockedReason(db, todo!)).toBeNull();
    expect(blockTasksLeftRunning(db, "restarted")).toEqual([]);
  });

  test("listLockingTasks: running and reviewed tasks of the same project, and done ones for other plans", () => {
    const planIn = (projectDir: string) => createPlan(db, { goal: "g", projectDir, model: "opus" }).id;
    const at = (planId: string, ...path: TaskStatus[]) => {
      const { id } = insertTask(db, sampleTask, null, { planId });
      for (const status of path) changeTaskStatus(db, id, status);
      return id;
    };
    const here = planIn("/here");
    at(here);
    const claimed = at(here, "claimed");
    const working = at(here, "claimed", "working");
    const review = at(here, "claimed", "working", "review");
    const done = at(here, "claimed", "working", "review", "done");
    at(here, "claimed", "blocked");
    at(here, "claimed", "cancelled");
    at(planIn("/elsewhere"), "claimed");
    const lockingFor = (planId: string | null) => listLockingTasks(db, "/here", planId).map((t) => t.id);
    expect(lockingFor(here).sort()).toEqual([claimed, working, review].sort());
    // Done is not in main yet: other plans still have to wait for it.
    for (const other of [planIn("/here"), null]) {
      expect(lockingFor(other).sort()).toEqual([claimed, working, review, done].sort());
    }
  });
});

describe("starting and retrying", () => {
  test("recordTaskStarted writes task_started, also when the task is already working again", () => {
    const { id } = createTask(db, sampleTask);
    changeTaskStatus(db, id, "claimed");
    recordTaskStarted(db, id, { try: 1 });
    expect(getTask(db, id)?.status).toBe("working");
    changeTaskStatus(db, id, "blocked");
    changeTaskStatus(db, id, "working"); // a retry
    recordTaskStarted(db, id, { try: 2 });

    expect(getTask(db, id)?.status).toBe("working");
    const started = listEvents(db, { taskId: id }).filter((e) => e.type === "task_started");
    expect(started.map((e) => e.payload.try)).toEqual([1, 2]);
    expect(countRetries(db, id)).toBe(1);
    expect(countRetries(db, "other")).toBe(0);
  });
});

describe("handed-in work and its checks", () => {
  // A task handed in as commit c1, with a function to save results for it.
  function handedIn(started: Record<string, unknown> = { baseCommit: "b1", gitLink: "gitdir: x" }) {
    const { id } = createTask(db, sampleTask);
    changeTaskStatus(db, id, "claimed");
    recordTaskStarted(db, id, started);
    changeTaskStatus(db, id, "review", { details: { commit: "c1" } });
    const gate = (commit: string | null, passed = true) =>
      saveEvent(db, { type: "gate_result", taskId: id, payload: { passed, commit } });
    const review = (commit: string | null, verdict = "pass") =>
      saveEvent(db, {
        type: "review_result",
        taskId: id,
        payload: { passed: verdict === "pass", verdict, commit },
      });
    return { id, gate, review };
  }

  test("latestSubmission: the newest commit with the first base, null when the log does not say", () => {
    const { id } = handedIn();
    const work = { baseCommit: "b1", gitLink: "gitdir: x", mayStillRun: false };
    expect(latestSubmission(db, id)).toEqual({ ...work, commit: "c1" });
    changeTaskStatus(db, id, "working"); // a fix round
    changeTaskStatus(db, id, "review", { details: { commit: "c2", mayStillRun: true } });
    expect(latestSubmission(db, id)).toEqual({ ...work, commit: "c2", mayStillRun: true });
    changeTaskStatus(db, id, "working");
    recordTaskStarted(db, id, { baseCommit: "b2", gitLink: "gitdir: y" }); // nothing handed in since
    expect(latestSubmission(db, id)).toBeNull();
    expect(latestSubmission(db, handedIn({ baseCommit: "b1" }).id)).toBeNull();
    expect(latestSubmission(db, createTask(db, sampleTask).id)).toBeNull();
  });

  test("checksPassed needs a passed gate and then a passed review for the newest commit", () => {
    const good = handedIn();
    expect(checksPassed(db, good.id)).toBe(false);
    good.gate("c1");
    expect(checksPassed(db, good.id)).toBe(false);
    good.review("c1");
    expect(checksPassed(db, good.id)).toBe(true);
    good.gate("c1"); // checked again, and the review has not come yet
    expect(checksPassed(db, good.id)).toBe(false);
    good.review("c1");
    changeTaskStatus(db, good.id, "working");
    changeTaskStatus(db, good.id, "review", { details: { commit: "c2" } });
    expect(checksPassed(db, good.id)).toBe(false); // passes of the old commit
    good.gate("c2");
    good.review("c2");
    expect(checksPassed(db, good.id)).toBe(true);

    const bad: ((work: ReturnType<typeof handedIn>) => void)[] = [
      ({ gate, review }) => (gate("c1", false), review("c1")),
      ({ gate, review }) => (gate("c1"), review("c1", "fail")),
      ({ gate, review }) => (gate("c1"), review("c1", "unclear")),
      ({ gate, review }) => (gate("other"), review("c1")),
      ({ gate, review }) => (gate("c1"), review("other")),
      ({ gate, review }) => (gate(null), review(null)),
      ({ gate, review }) => (review("c1"), gate("c1")),
      ({ review }) => review("c1"),
    ];
    for (const save of bad) {
      const work = handedIn();
      save(work);
      expect(checksPassed(db, work.id)).toBe(false);
    }
  });
});

describe("the user's decision on finished work", () => {
  const NOTE = { commit: "c1", note: "wish" };
  function passedTask() {
    const { id } = createTask(db, sampleTask);
    changeTaskStatus(db, id, "claimed");
    recordTaskStarted(db, id, { baseCommit: "b1", gitLink: "g" });
    changeTaskStatus(db, id, "review", { details: { commit: "c1" } });
    saveEvent(db, { type: "gate_result", taskId: id, payload: { passed: true, commit: "c1" } });
    const payload = { passed: true, verdict: "pass", commit: "c1" };
    saveEvent(db, { type: "review_result", taskId: id, payload });
    return id;
  }
  function approvedTask() {
    const id = passedTask();
    recordApproval(db, id, latestSubmission(db, id)!);
    expect(approvedCommit(db, id)).toBe("c1");
    return id;
  }

  test("anything that happens to the task ends the approval, and it never comes back", () => {
    const pass = { passed: true, verdict: "pass", commit: "c1" };
    const changes: ((id: string) => void)[] = [
      (id) => saveEvent(db, { type: "gate_result", taskId: id, payload: pass }),
      (id) => saveEvent(db, { type: "review_result", taskId: id, payload: pass }),
      (id) => saveEvent(db, { type: "task_submitted", taskId: id, payload: { commit: "c1" } }),
      (id) => changeTaskStatus(db, id, "blocked"),
      (id) => (changeTaskStatus(db, id, "blocked"), changeTaskStatus(db, id, "review")),
      (id) => changeTaskStatus(db, id, "cancelled"),
      (id) => changeTaskStatus(db, id, "done"),
      (id) => sendTaskBack(db, id, NOTE),
      (id) => endPass(db, id),
    ];
    for (const change of changes) {
      const id = approvedTask();
      change(id);
      expect(approvedCommit(db, id), String(change)).toBeNull();
      saveEvent(db, { type: "gate_result", taskId: id, payload: pass });
      saveEvent(db, { type: "review_result", taskId: id, payload: pass });
      expect(approvedCommit(db, id), String(change)).toBeNull();
    }
  });

  test("other tasks and a late usage count do not end it; an approval without a pass is none", () => {
    const id = approvedTask();
    endPass(db, approvedTask());
    saveEvent(db, { type: "usage_recorded", taskId: id, payload: {} });
    expect(approvedCommit(db, id)).toBe("c1");

    const other = passedTask();
    expect(approvedCommit(db, other)).toBeNull();
    saveEvent(db, { type: "task_approved", taskId: other, payload: { commit: "c2" } });
    expect(approvedCommit(db, other)).toBeNull();
    endPass(db, other); // a pass nobody approved ends as well
    expect(checksPassed(db, other)).toBe(false);
    const count = listEvents(db, { taskId: other }).length;
    endPass(db, other); // nothing left to end
    expect(listEvents(db, { taskId: other })).toHaveLength(count);
  });

  test("a send-back is saved whole or not at all, and only from review", () => {
    const id = approvedTask();
    db.exec(`CREATE TEMP TRIGGER fail_reject BEFORE INSERT ON events WHEN NEW.type = 'rejected'
             BEGIN SELECT RAISE(ABORT, 'disk full'); END`);
    expect(() => sendTaskBack(db, id, NOTE)).toThrow(/disk full/);
    expect(getTask(db, id)?.status).toBe("review");
    expect(approvedCommit(db, id)).toBe("c1");
    db.exec("DROP TRIGGER fail_reject");

    changeTaskStatus(db, id, "working");
    changeTaskStatus(db, id, "blocked");
    expect(() => sendTaskBack(db, id, NOTE)).toThrow(/only work in review/);
    expect(getTask(db, id)?.status).toBe("blocked");
  });

  test("submittedCommit is null before anything was handed in and once a new try has begun", () => {
    const id = passedTask();
    expect(submittedCommit(db, id)).toBe("c1");
    changeTaskStatus(db, id, "blocked");
    expect(submittedCommit(db, id)).toBe("c1");
    changeTaskStatus(db, id, "claimed");
    expect(submittedCommit(db, id)).toBeNull();
    expect(submittedCommit(db, createTask(db, sampleTask).id)).toBeNull();
  });
});

describe("work that was blocked during its checks", () => {
  // A task handed in as commit c1 after `failed` failed rounds.
  function handedIn(failed = 0) {
    const { id } = createTask(db, sampleTask);
    changeTaskStatus(db, id, "claimed");
    changeTaskStatus(db, id, "working");
    for (let i = 0; i < failed; i++) {
      changeTaskStatus(db, id, "review");
      changeTaskStatus(db, id, "working");
    }
    const details = { baseCommit: "b1", commit: "c1", checkFiles: ["package.json"] };
    changeTaskStatus(db, id, "review", { details });
    return id;
  }
  const pass = (id: string) => {
    saveEvent(db, { type: "gate_result", taskId: id, payload: { passed: true, commit: "c1" } });
    saveEvent(db, {
      type: "review_result",
      taskId: id,
      payload: { passed: true, verdict: "pass", commit: "c1" },
    });
  };

  test("going back to review keeps the failed rounds and is not a new try", () => {
    const id = handedIn(2);
    changeTaskStatus(db, id, "blocked");
    expect(changeTaskStatus(db, id, "review")).toMatchObject({ status: "review", failedReviews: 2 });
    expect(countRetries(db, id)).toBe(0);
    expect(submittedCheckFiles(db, id)).toEqual(["package.json"]);
  });

  test("cancelling is not a new try: the failed rounds stay", () => {
    const id = handedIn(2);
    changeTaskStatus(db, id, "blocked");
    expect(changeTaskStatus(db, id, "cancelled")).toMatchObject({ status: "cancelled", failedReviews: 2 });
    expect(listEvents(db, { taskId: id }).at(-1)?.payload).not.toHaveProperty("failedReviewsReset");
  });

  test("a new try starts at 0 failed rounds, says so in the log, and drops the old warning", () => {
    const id = handedIn(2);
    changeTaskStatus(db, id, "blocked");
    expect(changeTaskStatus(db, id, "claimed")).toMatchObject({ status: "claimed", failedReviews: 0 });
    expect(listEvents(db, { taskId: id }).at(-1)).toMatchObject({
      type: "task_unblocked",
      payload: { from: "blocked", to: "claimed", failedReviewsReset: 2 },
    });
    expect(countRetries(db, id)).toBe(1);
    expect(submittedCheckFiles(db, id)).toEqual([]);
    expect(() => changeTaskStatus(db, id, "done")).toThrow(/not allowed/);
  });

  test("a blocked task never reaches done", () => {
    const id = handedIn();
    pass(id);
    changeTaskStatus(db, id, "blocked");
    expect(() => changeTaskStatus(db, id, "done")).toThrow(/only return to review/);
  });

  test("passes from before a block no longer count", () => {
    const id = handedIn();
    pass(id);
    expect(checksPassed(db, id)).toBe(true);
    changeTaskStatus(db, id, "blocked");
    changeTaskStatus(db, id, "review");
    expect(checksPassed(db, id)).toBe(false);
    pass(id);
    expect(checksPassed(db, id)).toBe(true);
  });

  test("anything the current try left running is remembered with its work", () => {
    const id = handedIn();
    saveEvent(db, { type: "task_started", taskId: id, payload: { baseCommit: "b1", gitLink: "g" } });
    changeTaskStatus(db, id, "working");
    changeTaskStatus(db, id, "review", { details: { commit: "c2" } });
    expect(latestSubmission(db, id)?.mayStillRun).toBe(false);
    saveEvent(db, { type: "gate_result", taskId: id, payload: { mayStillRun: true } });
    expect(latestSubmission(db, id)?.mayStillRun).toBe(true);
  });
});

describe("what the last try got wrong", () => {
  function working(): string {
    const { id } = createTask(db, sampleTask);
    changeTaskStatus(db, id, "claimed");
    recordTaskStarted(db, id, {});
    return id;
  }
  const gate = (id: string, passed: boolean, outputTail: string) =>
    saveEvent(db, { type: "gate_result", taskId: id, payload: { passed, outputTail } });
  const review = (id: string, verdict: string, findings: string) =>
    saveEvent(db, { type: "review_result", taskId: id, payload: { verdict, findings } });

  test("is the newest failure that was not passed later", () => {
    const id = working();
    expect(latestFailure(db, id)).toBeNull();
    gate(id, false, "test A fails");
    expect(latestFailure(db, id)).toEqual({ from: "checks", text: "test A fails" });
    gate(id, true, "ok");
    expect(latestFailure(db, id)).toBeNull();
    review(id, "fail", "wrong name");
    // What says only that the task went back has no findings.
    saveEvent(db, { type: "review_result", taskId: id, payload: { passed: false, reason: "r" } });
    review(id, "unclear", "hm");
    gate(id, true, "ok");
    expect(latestFailure(db, id)).toEqual({ from: "reviewer", text: "wrong name" });
    review(id, "pass", "fine");
    expect(latestFailure(db, id)).toBeNull();
  });

  test("is what the Lead wants corrected, until the Lead speaks again", () => {
    const id = working();
    const lead = (decision: string, text: string) =>
      saveEvent(db, { type: "lead_decision", taskId: id, payload: { decision, text, commit: "c" } });
    review(id, "pass", "fine");
    lead("change", "use blue");
    expect(latestFailure(db, id)).toEqual({ from: "lead", text: "use blue" });
    gate(id, false, "test A fails");
    expect(latestFailure(db, id)).toEqual({ from: "checks", text: "test A fails" });
    gate(id, true, "ok");
    review(id, "pass", "fine");
    expect(latestFailure(db, id)).toEqual({ from: "lead", text: "use blue" });
    lead("ask", "blue or red?");
    expect(latestFailure(db, id)).toBeNull();
    lead("change", "use red");
    changeTaskStatus(db, id, "blocked", { details: { secrets: { places: [] } } });
    expect(latestFailure(db, id)).toBeNull();
  });

  test("is not taken from an earlier try, or after a key was found", () => {
    const id = working();
    review(id, "fail", "old");
    recordTaskStarted(db, id, {});
    expect(latestFailure(db, id)).toBeNull();
    gate(id, false, "may quote the key");
    changeTaskStatus(db, id, "blocked", { details: { secrets: { places: [] } } });
    expect(latestFailure(db, id)).toBeNull();
  });

  test("is still not passed on after a key was found, when the next try ended before its agent started", () => {
    const id = working();
    gate(id, false, "may quote the key");
    changeTaskStatus(db, id, "blocked", { reason: "a key", details: { secrets: { places: [] } } });
    changeTaskStatus(db, id, "working");
    changeTaskStatus(db, id, "blocked", { reason: "its agent is switched off" });
    expect(latestFailure(db, id)).toBeNull();
    expect(latestWorkBlock(db, id)?.payload.reason).toBe("a key");
    changeTaskStatus(db, id, "working");
    recordTaskStarted(db, id, {});
    changeTaskStatus(db, id, "blocked", { reason: "no changes" });
    expect(latestWorkBlock(db, id)?.payload.reason).toBe("no changes");
  });

  test("the report of a try stays when it goes on, and ends with the next try", () => {
    const id = working();
    const again = (details: Record<string, unknown>, continued = false) => {
      changeTaskStatus(db, id, "blocked");
      changeTaskStatus(db, id, "working", { details, continued });
    };
    again({ lastTry: "why" });
    again({}, true);
    changeTaskStatus(db, id, "review");
    changeTaskStatus(db, id, "blocked");
    changeTaskStatus(db, id, "review");
    expect(tryReport(db, id)).toBe("why");

    const other = working();
    changeTaskStatus(db, other, "blocked");
    changeTaskStatus(db, other, "working", { details: { lastTry: "why" } });
    changeTaskStatus(db, other, "blocked");
    changeTaskStatus(db, other, "working");
    expect(tryReport(db, other)).toBeNull();
  });
});
