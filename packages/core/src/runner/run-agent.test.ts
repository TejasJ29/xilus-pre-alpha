import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openDatabase, type Database } from "../storage/db.ts";
import { listEvents } from "../storage/events.ts";
import { madeUpAdapter } from "../agents/test-helpers.ts";
import { claudeAdapter } from "../agents/claude-adapter.ts";
import type { AgentAdapter, LimitsProof, OutputReader } from "../agents/adapter.ts";
import { readAllowance } from "../storage/allowance.ts";
import { createClaudeReader, readAllowanceEvent, splitAllowance } from "./record.ts";
import { runAgent, runBuilder, runProgram, type BuilderLimits } from "./run-agent.ts";
import { removeFolder } from "../remove-folder.ts";

// killTree is real unless a test switches it: "ignore" reports success but kills nothing
// (a process that will not close), "fail" kills nothing and reports failure.
const killMode = vi.hoisted(() => ({ value: "real" as "real" | "ignore" | "fail", pids: [] as number[] }));
vi.mock("../process-tree.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../process-tree.ts")>();
  return {
    ...real,
    killTree: (pid: number) => {
      killMode.pids.push(pid);
      if (killMode.value === "real") return real.killTree(pid);
      return killMode.value === "ignore" ? { status: 0, output: "" } : { status: 1, output: "access denied" };
    },
  };
});
// Used to clean up processes a test left running on purpose.
const realKillTree = async (pid: number) =>
  (await vi.importActual<typeof import("../process-tree.ts")>("../process-tree.ts")).killTree(pid);

const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
const fake = fixture("fake-claude.mjs");

let db: Database;
afterEach(() => {
  killMode.value = "real";
  killMode.pids = [];
  vi.useRealTimers();
  vi.restoreAllMocks();
  try {
    db?.close();
  } catch {
    // some tests close the database on purpose
  }
});

// Runs the fake script (with Node) in place of Claude.
function start(fixtureName: string, ...fakeArgs: string[]) {
  db = openDatabase(":memory:");
  return runAgent(db, { taskId: "t1", agentId: "a1", prompt: "hi", cwd: process.cwd() }, process.execPath, {
    prefixArgs: [fake, "--fixture", fixture(fixtureName), ...fakeArgs],
  });
}

const types = () => listEvents(db, { taskId: "t1" }).map((e) => e.type);

function isAlive(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

async function waitUntil(check: () => boolean, ms = 10_000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe("runAgent", () => {
  it("saves events in order with the right task and agent ids", async () => {
    const run = start("write-file.jsonl");
    const result = await run.done;
    expect(result).toEqual({
      exitCode: 0,
      sessionId: "11111111-1111-4111-8111-111111111111",
      stopped: false,
      timedOut: false,
      eventsLost: 0,
      mayStillRun: false,
      resultText: "done",
      isError: false,
      init: { tools: null, mcpServers: null }, // this fixture's init line lists neither
    });
    const events = listEvents(db, { taskId: "t1" });
    expect(events.map((e) => e.type)).toEqual([
      "agent_message",
      "tool_called",
      "file_changed",
      "tool_called",
      "file_changed",
      "usage_recorded",
    ]);
    expect(events.every((e) => e.agentId === "a1" && e.taskId === "t1")).toBe(true);
  });

  it("redacts a secret before it reaches the database", async () => {
    const run = start("secret.jsonl");
    await run.done;
    const text = JSON.stringify(listEvents(db));
    expect(text).not.toContain("sk-ant-api03");
    expect(text).toContain("[REDACTED]");
  });

  it("saves events while the agent is still running", async () => {
    const run = start("secret.jsonl", "--hang");
    await waitUntil(() => types().length === 2);
    // The process has not ended, yet both messages are already stored.
    expect(types()).toEqual(["agent_message", "agent_message"]);
    run.stop();
    await run.done;
  });

  it("saves an error event for a non-zero exit", async () => {
    const run = start("secret.jsonl", "--exit", "3", "--stderr", "boom token=abc123");
    const result = await run.done;
    expect(result.exitCode).toBe(3);
    const last = listEvents(db).at(-1);
    expect(last?.type).toBe("error");
    expect(last?.payload).toEqual({ kind: "process", exitCode: 3, stderr: "boom token=[REDACTED]" });
  });

  it("logs the end of a long stderr, and no half of a secret", async () => {
    const stderrOf = async (code: string) => {
      db = openDatabase(":memory:");
      const launch = () => ({ args: ["-e", `${code}; process.exitCode = 1`] });
      const limits = { taskId: "t1", agentId: "a1", cwd: process.cwd() };
      await runProgram(db, limits, { launch, reader: createClaudeReader() }, process.execPath).done;
      return String(listEvents(db).at(-1)!.payload.stderr);
    };
    const long = await stderrOf(`console.error("a warning\\n".repeat(2000) + "Error: the real reason")`);
    expect(long).toMatch(/Error: the real reason\s*$/);
    expect(long.length).toBeLessThanOrEqual(4000);
    // The cut at 64 K leaves the second half of the key, in a text without line breaks.
    const key = "sk-ant-api03-" + "k".repeat(20);
    const cut = await stderrOf(`process.stderr.write("${key}" + "x".repeat(${64 * 1024 - 10}))`);
    expect(cut).not.toContain("kk");
  });

  it("stop() ends the process and records a stopped event", async () => {
    const run = start("secret.jsonl", "--hang");
    await waitUntil(() => types().length === 2);
    run.stop();
    const result = await run.done;
    expect(result).toMatchObject({ stopped: true, mayStillRun: false });
    const errors = listEvents(db).filter((e) => e.type === "error");
    expect(errors).toHaveLength(1); // a stopped run is not also reported as a crash
    expect(errors[0]?.payload).toEqual({ kind: "stopped", reason: "stopped by user" });
  });

  it("timeoutMs stops a hung run and says so", async () => {
    db = openDatabase(":memory:");
    const run = runAgent(
      db,
      { taskId: "t1", agentId: "a1", prompt: "hi", cwd: process.cwd(), timeoutMs: 300 },
      process.execPath,
      { prefixArgs: [fake, "--fixture", fixture("secret.jsonl"), "--hang"] },
    );
    const result = await run.done;
    expect(result.timedOut).toBe(true);
    expect(result.stopped).toBe(true);
    const errors = listEvents(db).filter((e) => e.type === "error");
    expect(errors).toHaveLength(1);
    expect(errors[0]?.payload).toEqual({ kind: "stopped", reason: "timed out" });
  });

  it("a run that ends before timeoutMs is not timed out", async () => {
    db = openDatabase(":memory:");
    const result = await runAgent(
      db,
      { taskId: "t1", agentId: "a1", prompt: "hi", cwd: process.cwd(), timeoutMs: 60_000 },
      process.execPath,
      { prefixArgs: [fake, "--fixture", fixture("secret.jsonl")] },
    ).done;
    expect(result.timedOut).toBe(false);
    expect(result.stopped).toBe(false);
  });

  it("stop() after the process has ended logs nothing", async () => {
    const run = start("secret.jsonl");
    await run.done;
    const before = types().length;
    run.stop();
    expect(types()).toHaveLength(before);
    expect(listEvents(db).some((e) => e.payload.kind === "stopped")).toBe(false);
  });

  it("keeps running and counts lost events when the database fails mid-run", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const run = start("secret.jsonl", "--delay", "100");
    await waitUntil(() => types().length >= 1);
    db.close(); // later saves will fail
    const result = await run.done;
    expect(result.eventsLost).toBeGreaterThan(0);
    expect(errorSpy).toHaveBeenCalled();
    expect(String(errorSpy.mock.calls[0]?.[0])).toContain("event log write failed");
  });

  it("gives up waiting after the grace time if the process never closes after a stop", async () => {
    killMode.value = "ignore"; // the kill "succeeds" but the process keeps running
    db = openDatabase(":memory:");
    const run = runAgent(
      db,
      { taskId: "t1", agentId: "a1", prompt: "hi", cwd: process.cwd(), timeoutMs: 200, stopGraceMs: 300 },
      process.execPath,
      { prefixArgs: [fake, "--fixture", fixture("secret.jsonl"), "--hang"] },
    );
    try {
      const result = await run.done;
      expect(result).toMatchObject({ exitCode: null, stopped: true, timedOut: true, mayStillRun: true });
      const kinds = listEvents(db)
        .filter((e) => e.type === "error")
        .map((e) => e.payload.kind);
      expect(kinds).toEqual(["stopped", "stuck"]);
    } finally {
      for (const pid of killMode.pids) await realKillTree(pid);
    }
  });

  it("a stop() by the user also gives up after the grace time", async () => {
    killMode.value = "ignore";
    db = openDatabase(":memory:");
    const run = runAgent(
      db,
      { taskId: "t1", agentId: "a1", prompt: "hi", cwd: process.cwd(), stopGraceMs: 300 },
      process.execPath,
      { prefixArgs: [fake, "--fixture", fixture("secret.jsonl"), "--hang"] },
    );
    try {
      await waitUntil(() => types().length === 2);
      run.stop();
      const result = await run.done;
      expect(result).toMatchObject({ exitCode: null, stopped: true, timedOut: false, mayStillRun: true });
    } finally {
      for (const pid of killMode.pids) await realKillTree(pid);
    }
  });

  it("falls back to killing the agent process itself when killTree fails", async () => {
    killMode.value = "fail";
    db = openDatabase(":memory:");
    // A long grace time: the run must end because the fallback kill worked, not because we gave up.
    const run = runAgent(
      db,
      { taskId: "t1", agentId: "a1", prompt: "hi", cwd: process.cwd(), stopGraceMs: 60_000 },
      process.execPath,
      { prefixArgs: [fake, "--fixture", fixture("secret.jsonl"), "--hang"] },
    );
    await waitUntil(() => types().length === 2);
    const began = Date.now();
    run.stop();
    const result = await run.done;
    expect(Date.now() - began).toBeLessThan(10_000);
    expect(result).toMatchObject({ stopped: true, mayStillRun: true });
    const errors = listEvents(db).filter((e) => e.type === "error");
    expect(errors.map((e) => e.payload.kind)).toEqual(["stopped"]);
    expect(errors[0]?.payload).toMatchObject({ killFailed: true });
  });

  it("drops a stream line over 1 MB, counts it as lost and keeps reading", async () => {
    const dir = mkdtempSync(join(tmpdir(), "runner-"));
    try {
      const file = join(dir, "huge.jsonl");
      const huge = {
        type: "assistant",
        message: { content: [{ type: "text", text: "x".repeat(1024 * 1024) }] },
      };
      const after = { type: "result", subtype: "success", is_error: false, result: "after the huge line" };
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- temp path made by this test
      writeFileSync(file, `${JSON.stringify(huge)}\n${JSON.stringify(after)}\n`);
      db = openDatabase(":memory:");
      const result = await runAgent(
        db,
        { taskId: "t1", agentId: "a1", prompt: "hi", cwd: process.cwd() },
        process.execPath,
        { prefixArgs: [fake, "--fixture", file] },
      ).done;
      // Together, so that a failure shows how the run ended.
      expect(result).toMatchObject({
        eventsLost: 1,
        resultText: "after the huge line",
        exitCode: 0,
        stopped: false,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not hang when a background process keeps the output open, and never kills after the exit", async () => {
    const dir = mkdtempSync(join(tmpdir(), "runner-"));
    const pidFile = join(dir, "sharer.pid");
    try {
      const began = Date.now();
      const run = start("write-file.jsonl", "--spawn-sharer", pidFile);
      // The agent prints its lines and exits at once; its background process holds stdout open.
      await waitUntil(() => types().includes("usage_recorded"));
      await new Promise((r) => setTimeout(r, 500)); // well after the exit, before the 2 s pipe grace ends
      run.stop(); // must do nothing: the agent is gone and its pid may already be someone else's
      const result = await run.done;
      expect(Date.now() - began).toBeLessThan(10_000);
      expect(result).toMatchObject({ exitCode: 0, stopped: false, resultText: "done", mayStillRun: true });
      expect(killMode.pids).toEqual([]);
      expect(listEvents(db).some((e) => e.payload.kind === "stopped")).toBe(false);
    } finally {
      try {
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- temp path made by this test
        process.kill(Number(readFileSync(pidFile, "utf8")));
      } catch {
        // already gone
      }
      removeFolder(dir);
    }
  });

  it("does not run a program planted in the agent's folder; a missing program is a failed run", async () => {
    const dir = mkdtempSync(join(tmpdir(), "runner-"));
    try {
      const name = `zzplanted${process.pid}`;
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- temp path made by this test
      writeFileSync(join(dir, process.platform === "win32" ? `${name}.exe` : name), "not a program");
      db = openDatabase(":memory:");
      const result = await runAgent(
        db,
        { taskId: "t1", agentId: "a1", prompt: "my-private-prompt", cwd: dir },
        name,
      ).done;
      expect(result).toMatchObject({ exitCode: null, stopped: false, resultText: null, init: null });
      const errors = listEvents(db).filter((e) => e.type === "error");
      expect(errors).toHaveLength(1);
      expect(String(errors[0]?.payload.stderr)).toMatch(/not found in any absolute PATH folder/);
      expect(JSON.stringify(errors)).not.toContain("my-private-prompt");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("stop() kills the whole process tree, not just the agent", async () => {
    const dir = mkdtempSync(join(tmpdir(), "runner-"));
    const pidFile = join(dir, "child.pid");
    try {
      const run = start("secret.jsonl", "--hang", "--spawn-child", pidFile);
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- temp path made by this test
      await waitUntil(() => existsSync(pidFile) && types().length === 2);
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- temp path made by this test
      const childPid = Number(readFileSync(pidFile, "utf8"));
      expect(() => process.kill(childPid, 0)).not.toThrow(); // alive before stop
      run.stop();
      await run.done;
      // signal 0 only checks existence and throws once the process is gone
      await waitUntil(() => {
        try {
          process.kill(childPid, 0);
          return false;
        } catch {
          return true;
        }
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

const NOW = new Date("2026-12-10T14:00:00.000Z"); // shortly after real-read.jsonl was recorded
const nowS = NOW.getTime() / 1000;

const rateLine = (info: Record<string, unknown>) => ({ type: "rate_limit_event", rate_limit_info: info });
const window = (utilization: unknown, resetsAt: unknown = nowS + 3600, status: unknown = "allowed") => ({
  utilization,
  resetsAt,
  status,
});
const read = (info: Record<string, unknown>) => readAllowanceEvent(rateLine(info), NOW);
const inAnHour = new Date((nowS + 3600) * 1000).toISOString();

describe("readAllowanceEvent", () => {
  it("reads both windows from unifiedWindows", () => {
    const unifiedWindows = { five_hour: window(0.46), seven_day: window(0.06) };
    expect(read({ status: "allowed", rateLimitType: "five_hour", unifiedWindows })).toEqual([
      { window: "five_hour", percent: 46, rejected: false, resetsAt: inAnHour },
      { window: "seven_day", percent: 6, rejected: false, resetsAt: inAnHour },
    ]);
  });

  it("without unifiedWindows reads the one window of the info", () => {
    const info = { rateLimitType: "seven_day", resetsAt: nowS + 3600 };
    expect(read({ ...info, status: "allowed_warning", utilization: 0.8 })).toEqual([
      { window: "seven_day", percent: 80, rejected: false, resetsAt: inAnHour },
    ]);
    expect(read({ ...info, status: "rejected" })).toEqual([
      { window: "seven_day", percent: null, rejected: true, resetsAt: inAnHour },
    ]);
  });

  it("marks the refused window, also if its own entry does not say so", () => {
    const unifiedWindows = { five_hour: window(1), seven_day: window(0.5) };
    const found = read({ status: "rejected", rateLimitType: "five_hour", unifiedWindows });
    expect(found.map((r) => r.rejected)).toEqual([true, false]);
  });

  it("does not take extra usage that is allowed for a refusal", () => {
    const info = { status: "allowed", isUsingOverage: true, rateLimitType: "five_hour" };
    expect(read({ ...info, resetsAt: nowS + 3600 })[0]?.rejected).toBe(false);
  });

  it.each([
    [0, 0],
    [0.12345, 12.3],
    [0.99, 99],
    [1, null], // or 1%, in a format that changed
    [1.5, null],
    [1.6, 1.6],
    [93, 93],
    [200, 200],
    [201, null],
    [-0.1, null],
    [Number.NaN, null],
    ["0.5", null],
    [undefined, null],
  ])("reads utilization %s as %s percent", (given, percent) => {
    expect(read({ unifiedWindows: { five_hour: window(given) } })[0]?.percent).toBe(percent);
  });

  it("believes a full window when Claude warns or refuses, but not when paid extra usage goes on", () => {
    const five_hour = (status: string, more = {}) =>
      read({ unifiedWindows: { five_hour: { ...window(1, nowS + 60, status), ...more } } })[0];
    expect(five_hour("allowed_warning")).toMatchObject({ percent: 100, rejected: false });
    expect(five_hour("rejected")).toMatchObject({ percent: 100, rejected: true });
    expect(five_hour("rejected", { isUsingOverage: true })).toMatchObject({ rejected: false });
  });

  it.each([undefined, nowS - 7200, nowS + 90 * 86400])(
    "a refusal counts, also with the reset at %s",
    (at) => {
      const found = read({ status: "rejected", rateLimitType: "five_hour", resetsAt: at });
      expect(found).toMatchObject([{ rejected: true, resetsAt: new Date(nowS * 1000).toISOString() }]);
    },
  );

  it.each([
    [nowS - 3600, 1],
    [nowS - 3601, 0],
    [nowS + 8 * 86400, 1],
    [nowS + 8 * 86400 + 1, 0],
    [(nowS + 60) * 1000, 0], // milliseconds, not seconds
    [Number.POSITIVE_INFINITY, 0],
    [String(nowS), 0],
    [undefined, 0],
  ])("a reset at %s gives %s readings", (resetsAt, count) => {
    expect(read({ unifiedWindows: { five_hour: { utilization: 0.5, resetsAt } } })).toHaveLength(count);
  });

  it("maps a refusing model limit to the week, without a percentage", () => {
    const info = { rateLimitType: "seven_day_opus", resetsAt: nowS + 3600, utilization: 1 };
    const unifiedWindows = { five_hour: window(0.2), seven_day: window(0.3) };
    expect(read({ ...info, status: "rejected", unifiedWindows })).toMatchObject([
      { window: "five_hour", percent: 20, rejected: false },
      { window: "seven_day", percent: null, rejected: true },
    ]);
    expect(read({ ...info, status: "allowed_warning" })).toEqual([]);
  });

  it.each(["overage", "something_new", 7, undefined])("ignores the limit type %s", (rateLimitType) => {
    expect(read({ status: "rejected", rateLimitType, resetsAt: nowS + 60 })).toEqual([]);
  });

  it.each([
    null,
    "rate_limit_event",
    [],
    {},
    { type: "assistant", rate_limit_info: { rateLimitType: "five_hour", resetsAt: nowS } },
    { type: "rate_limit_event" },
    { type: "rate_limit_event", rate_limit_info: null },
    { type: "rate_limit_event", rate_limit_info: [] },
    rateLine({ unifiedWindows: null }),
    rateLine({ unifiedWindows: { five_hour: null, seven_day: "full" } }),
  ])("never throws and finds nothing in %o", (line) => {
    expect(readAllowanceEvent(line, NOW)).toEqual([]);
  });
});

describe("the allowance from a run", () => {
  // Only Date is faked: the recorded times in the fixture are compared with the clock.
  const atRecordingTime = () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
  };
  const percents = () => readAllowance(db).windows.map((w) => w.percent);
  const seen = () => listEvents(db).filter((e) => e.type === "allowance_seen");
  const printReal = () => ({ args: [fake, "--fixture", fixture("real-read.jsonl")] });
  const limits = { taskId: "t1", agentId: "a1", cwd: process.cwd() };

  it("saves what Claude Code reports, without the task", async () => {
    atRecordingTime();
    const result = await start("real-read.jsonl").done;
    expect(result.eventsLost).toBe(0);
    expect(percents()).toEqual([46, 6]);
    expect(seen()).toMatchObject([
      { agentId: "a1", taskId: null },
      { agentId: "a1", taskId: null },
    ]);
    expect(types()).not.toContain("error");
  });

  it("is also saved for a builder, and through a reader wrapped around Claude's", async () => {
    atRecordingTime();
    const inner = createClaudeReader();
    const wrapped: OutputReader = {
      read: (line) => inner.read(line).filter((e) => e.type !== "agent_message"),
      outcome: inner.outcome,
    };
    for (const reader of [claudeAdapter.createReader(), wrapped]) {
      db = openDatabase(":memory:");
      await runProgram(db, limits, { launch: printReal, reader }, process.execPath).done;
      expect(percents()).toEqual([46, 6]);
      db.close();
    }
  });

  it("is not taken from another agent that prints the same line", async () => {
    atRecordingTime();
    db = openDatabase(":memory:");
    const reader = madeUpAdapter().createReader();
    await runProgram(db, limits, { launch: printReal, reader }, process.execPath).done;
    expect(seen()).toEqual([]);
  });

  it("cannot be faked with an event of that type", async () => {
    db = openDatabase(":memory:");
    const reader: OutputReader = {
      read: () => [{ type: "allowance_seen" as "error", payload: { window: "five_hour" } }],
      outcome: () => ({ sessionId: null, resultText: null, isError: false }),
    };
    await runProgram(db, limits, { launch: printReal, reader }, process.execPath).done;
    expect(seen()).toEqual([]);
  });

  it("is not taken from text the agent wrote", () => {
    atRecordingTime();
    const text = JSON.stringify(rateLine({ unifiedWindows: { five_hour: window(0.99) } }));
    const line = { type: "assistant", message: { content: [{ type: "text", text }] } };
    expect(splitAllowance(createClaudeReader().read(line)).readings).toEqual([]);
  });

  it("goes on when the allowance cannot be saved", async () => {
    atRecordingTime();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    db = openDatabase(":memory:");
    db.exec(`CREATE TRIGGER no_allowance BEFORE INSERT ON events WHEN NEW.type = 'allowance_seen'
             BEGIN SELECT RAISE(ABORT, 'disk full'); END`);
    const run = runAgent(db, { ...limits, prompt: "hi" }, process.execPath, {
      prefixArgs: [fake, "--fixture", fixture("real-read.jsonl")],
    });
    expect(await run.done).toMatchObject({ exitCode: 0, isError: false, eventsLost: 0 });
    expect(types()).toContain("usage_recorded");
    expect(error).toHaveBeenCalledWith(expect.stringContaining("could not save the allowance"));
  });
});

/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by these tests */
describe("runBuilder", () => {
  let dir: string;
  let cwd: string;
  let ownDir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "run-builder-"));
    cwd = join(dir, "work");
    ownDir = join(dir, "own");
    mkdirSync(cwd);
  });
  afterEach(() => removeFolder(dir));

  const ran = () => (existsSync(join(dir, "ran.txt")) ? readFileSync(join(dir, "ran.txt"), "utf8") : "");
  // Every question and the run leave a letter behind (next to their folder), so a test sees what was started.
  const script = (letter: string, then = "") =>
    `require("fs").appendFileSync("../ran.txt", "${letter}"); ${then}`;
  const question = (letter: string, then?: string) => ({
    args: ["-e", script(letter, then)],
    check: () => ({ kind: "kept" }) as const,
  });
  const PROOF: LimitsProof = {
    followsLinks: true,
    refuses: [],
    files: () => ({ "deep/settings.json": "{}" }),
    settings: () => ({ SCRIBBLE_MODE: "safe" }),
    questions: [question("a"), question("b")],
  };
  const NOT_PROVEN = "the builder did not prove its limits";

  function begin(proof: Partial<LimitsProof> | null, limits: Partial<BuilderLimits> = {}, then?: string) {
    db = openDatabase(":memory:");
    const adapter: AgentAdapter = {
      ...madeUpAdapter(),
      launch: () => ({ args: ["-e", script("R", then)] }),
      proof: proof === null ? undefined : { ...PROOF, ...proof },
    };
    const reader = adapter.createReader();
    const job = { prompt: "p", cwd, model: "m" };
    const opts = { taskId: "t1", agentId: "a1", cwd, ownDir, ...limits };
    return runBuilder(db, opts, { adapter, job, reader }, process.execPath);
  }
  const hang = "setInterval(() => {}, 1000)";

  it("starts a tool without a proof right away", async () => {
    const result = await begin(null).done;
    expect(result).toMatchObject({ exitCode: 0, refusal: null, outputWhole: true });
    expect(ran()).toBe("R");
    expect(existsSync(ownDir)).toBe(false);
  });

  it("asks every question in order, starts the tool after that, and cleans up", async () => {
    mkdirSync(ownDir);
    writeFileSync(join(ownDir, "left-over.txt"), "x");
    const settings = vi.fn(PROOF.settings);
    const look = `if (process.env.SCRIBBLE_MODE !== "safe" || require("fs").readdirSync(${JSON.stringify(ownDir)}).join() !== "deep") process.exit(1)`;
    const result = await begin({ settings, questions: [question("a", look), question("b", look)] }, {}, look)
      .done;
    expect(result).toMatchObject({ exitCode: 0, refusal: null, outputWhole: true });
    expect(ran()).toBe("abR");
    expect(settings).toHaveBeenCalledTimes(1);
    expect(existsSync(ownDir)).toBe(false);
  });

  const fail = () => {
    throw new Error("hunter2");
  };
  const refusals: [string, Partial<LimitsProof>, string, string][] = [
    ["asks nothing", { questions: [] }, NOT_PROVEN, ""],
    [
      "gets a bad answer",
      {
        questions: [
          { ...question("a"), check: () => ({ kind: "broken", reason: "too wide" }) },
          question("b"),
        ],
      },
      "too wide",
      "a",
    ],
    [
      "gives no reason",
      { questions: [{ ...question("a"), check: () => ({ kind: "missing", reason: " " }) }] },
      NOT_PROVEN,
      "a",
    ],
    [
      "gives no verdict",
      { questions: [{ ...question("a"), check: () => undefined as never }] },
      NOT_PROVEN,
      "a",
    ],
    [
      "gives an unknown verdict",
      { questions: [{ ...question("a"), check: () => true as never }] },
      NOT_PROVEN,
      "a",
    ],
    ["fails in its check", { questions: [{ ...question("a"), check: fail }] }, NOT_PROVEN, "a"],
    ["fails in its settings", { settings: fail }, NOT_PROVEN, ""],
    ["wants a variable of others", { settings: () => ({ PATH: "/x" }) }, NOT_PROVEN, ""],
    ["wants a secret of others", { settings: () => ({ GH_TOKEN: "x" }) }, NOT_PROVEN, ""],
    ["writes outside its folder", { files: () => ({ "../work/x": "x" }) }, NOT_PROVEN, ""],
    [
      "has a program that fails",
      { questions: [question("a", "process.exit(1)")] },
      "the builder's tool did not say what it can do",
      "a",
    ],
    [
      "says too much",
      { questions: [question("a", 'console.log("x".repeat(1100000))')] },
      "the builder's tool did not say what it can do",
      "a",
    ],
  ];
  it.each(refusals)("never starts the tool when it %s", async (_name, proof, refusal, letters) => {
    expect(await begin(proof).done).toMatchObject({
      refusal,
      exitCode: null,
      stopped: false,
      mayStillRun: false,
    });
    expect(ran()).toBe(letters);
    expect(existsSync(ownDir)).toBe(false);
    expect(existsSync(join(cwd, "x"))).toBe(false);
    expect(JSON.stringify(listEvents(db))).not.toContain("hunter2");
  });

  it.each(["", ".", "sub", ".."])("never empties the worktree or a folder around it (%j)", async (name) => {
    writeFileSync(join(cwd, "keep.txt"), "x");
    const result = await begin({}, { ownDir: name === "." ? "own" : join(cwd, name) }).done;
    expect(result.refusal).toBe(NOT_PROVEN);
    expect(existsSync(join(cwd, "keep.txt"))).toBe(true);
    expect(ran()).toBe("");
  });

  it("does not wait forever for an answer", async () => {
    const result = await begin({ questions: [question("a", hang)] }, { questionLimitMs: 1_000 }).done;
    expect(result).toMatchObject({
      refusal: "the builder's tool did not say what it can do",
      mayStillRun: false,
    });
    expect(ran()).not.toContain("R");
  });

  it("counts the questions in the time limit of the run", async () => {
    const result = await begin({ questions: [question("a", hang)] }, { timeoutMs: 1_000 }).done;
    expect(result).toMatchObject({ refusal: null, stopped: true, timedOut: true });
    expect(ran()).not.toContain("R");
  });

  it("can be stopped during a question, and then never starts the tool", async () => {
    const run = begin({ questions: [question("a", hang), question("b")] });
    await waitUntil(() => ran() === "a");
    run.stop("stopped by user");
    expect(await run.done).toMatchObject({
      refusal: null,
      stopped: true,
      timedOut: false,
      mayStillRun: false,
    });
    expect(ran()).toBe("a");
  });

  it("can be stopped during the run", async () => {
    const run = begin({}, {}, hang);
    await waitUntil(() => ran() === "abR");
    run.stop("enough");
    expect(await run.done).toMatchObject({ refusal: null, stopped: true });
    expect(existsSync(ownDir)).toBe(false);
  });

  it("tells when a question may still be running", async () => {
    killMode.value = "fail";
    const done = begin({ questions: [question("a", hang)] }, { questionLimitMs: 1_000 }).done;
    expect(await done).toMatchObject({
      refusal: "a check of the builder's limits may still be running",
      mayStillRun: true,
    });
  });

  it("tells when a question that took too long left something behind", async () => {
    const pidFile = join(dir, "left.pid");
    // In a process group of its own.
    const leave = `const left = require("child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 20000)"], { detached: true, stdio: ["ignore", "inherit", "inherit"], windowsHide: true }); left.unref(); require("fs").writeFileSync("../left.pid", String(left.pid));`;
    const isWindows = process.platform === "win32";
    // Windows goes by who started a program, so there the stop of a question that still runs ends this
    // one too. Nothing reaches it once the question has ended by itself.
    const cases = [
      { then: leave + hang, isLeft: !isWindows },
      { then: leave, isLeft: true },
    ];
    for (const { then, isLeft } of cases) {
      const limits = { questionLimitMs: 1_000 };
      const result = await begin({ questions: [question("a", then)] }, limits).done;
      const pid = Number(readFileSync(pidFile, "utf8"));
      try {
        expect(result.mayStillRun).toBe(isLeft);
        await expect.poll(() => isAlive(pid), { timeout: 5_000 }).toBe(isLeft); // what was said is true
        expect(result.refusal).not.toBeNull();
        expect(ran()).not.toContain("R");
      } finally {
        if (isAlive(pid)) process.kill(pid, "SIGKILL");
      }
    }
  });

  it("does not wait forever for a question that was stopped and does not end", async () => {
    killMode.value = "ignore";
    const run = begin({ questions: [question("a", hang)] }, { stopGraceMs: 300 });
    await waitUntil(() => ran() === "a");
    run.stop();
    expect(await run.done).toMatchObject({ refusal: null, stopped: true, mayStillRun: true });
    await realKillTree(killMode.pids[0]!);
  });

  it("tells when output of the run was lost", async () => {
    const print = (text: string) => `console.log(${JSON.stringify(text)})`;
    expect((await begin({}, {}, print('{"kind":"say"}')).done).outputWhole).toBe(true);
    expect((await begin({}, {}, print("no JSON")).done).outputWhole).toBe(false);
    expect((await begin({}, {}, 'console.log("x".repeat(1100000))').done).outputWhole).toBe(false);
    // Another tool reports its limits itself, so nothing changes for it.
    expect((await begin(null, {}, print("no JSON")).done).outputWhole).toBe(true);
  });
});
