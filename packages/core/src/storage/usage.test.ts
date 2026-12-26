import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, test } from "vitest";
import { runAgent } from "../runner/run-agent.ts";
import { openDatabase, type Database } from "./db.ts";
import { saveEvent } from "./events.ts";
import { usageSummary } from "./usage.ts";

// Raw inserts are allowed here (this file is in storage/), so each row can carry its own timestamp.
// `payload` is the exact text stored, so broken JSON can be tested too.
function insertUsage(
  db: Database,
  row: { at: string; agentId?: string | null; taskId?: string | null; payload: string },
): void {
  db.prepare(
    "INSERT INTO events (timestamp, agent_id, task_id, type, payload) VALUES (?, ?, ?, 'usage_recorded', ?)",
  ).run(row.at, row.agentId ?? null, row.taskId ?? null, row.payload);
}

const usage = (input: number, output: number, extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    costUsd: 0.01,
    usage: {
      input_tokens: input,
      output_tokens: output,
      cache_read_input_tokens: 1,
      cache_creation_input_tokens: 2,
    },
    ...extra,
  });

const WIDE = { since: "2026-01-01T00:00:00.000Z", until: "2027-01-01T00:00:00.000Z" };

let db: Database;
beforeEach(() => {
  db = openDatabase(":memory:");
});

describe("usageSummary totals", () => {
  test("adds up tokens, cost, runs and failed runs", () => {
    insertUsage(db, { at: "2026-06-01T10:00:00.000Z", payload: usage(10, 20) });
    insertUsage(db, {
      at: "2026-06-01T11:00:00.000Z",
      payload: usage(5, 7, { isError: true, costUsd: 0.5 }),
    });

    const summary = usageSummary(db, WIDE);
    expect(summary).toMatchObject({
      reportedRuns: 2,
      failedRuns: 1,
      runsWithoutUsage: 0,
      inputTokens: 15,
      outputTokens: 27,
      cacheReadTokens: 2,
      cacheWriteTokens: 4,
      costUsd: 0.51,
    });
  });

  test("an empty log gives zeros and empty lists", () => {
    expect(usageSummary(db, WIDE)).toEqual({
      reportedRuns: 0,
      failedRuns: 0,
      runsWithoutUsage: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 0,
      byAgent: [],
      byTask: [],
    });
  });

  test("ignores events of other types", () => {
    saveEvent(db, { type: "tool_called", agentId: "a1", payload: { tool: "Read" } });
    expect(
      usageSummary(db, { since: "2000-01-01T00:00:00.000Z", until: "2100-01-01T00:00:00.000Z" }).reportedRuns,
    ).toBe(0);
  });
});

describe("per agent and per task", () => {
  test("splits totals by agent (null allowed) and by task (null left out), heaviest first", () => {
    insertUsage(db, {
      at: "2026-06-01T10:00:00.000Z",
      agentId: "builder",
      taskId: "t1",
      payload: usage(1, 5),
    });
    insertUsage(db, {
      at: "2026-06-01T10:01:00.000Z",
      agentId: "builder",
      taskId: "t2",
      payload: usage(1, 50),
    });
    insertUsage(db, { at: "2026-06-01T10:02:00.000Z", agentId: null, taskId: null, payload: usage(1, 500) });
    insertUsage(db, { at: "2026-06-01T10:03:00.000Z", agentId: "lead", taskId: "t1", payload: usage(1, 1) });

    const summary = usageSummary(db, WIDE);
    expect(summary.byAgent).toEqual([
      expect.objectContaining({ agentId: null, reportedRuns: 1, outputTokens: 500 }),
      expect.objectContaining({ agentId: "builder", reportedRuns: 2, outputTokens: 55 }),
      expect.objectContaining({ agentId: "lead", reportedRuns: 1, outputTokens: 1 }),
    ]);
    expect(summary.byTask).toEqual([
      expect.objectContaining({ taskId: "t2", outputTokens: 50 }),
      expect.objectContaining({ taskId: "t1", reportedRuns: 2, outputTokens: 6 }),
    ]);
  });

  test("ties in output tokens are ordered by id, the same every time", () => {
    insertUsage(db, { at: "2026-06-01T10:00:00.000Z", agentId: "b", taskId: "task-b", payload: usage(1, 9) });
    insertUsage(db, { at: "2026-06-01T10:00:01.000Z", agentId: "a", taskId: "task-a", payload: usage(1, 9) });

    const summary = usageSummary(db, WIDE);
    expect(summary.byAgent.map((a) => a.agentId)).toEqual(["a", "b"]);
    expect(summary.byTask.map((t) => t.taskId)).toEqual(["task-a", "task-b"]);
  });

  test("the per-task list keeps only the 50 heaviest tasks", () => {
    for (let i = 0; i < 55; i++) {
      const id = `task-${String(i).padStart(2, "0")}`;
      insertUsage(db, { at: "2026-06-01T10:00:00.000Z", taskId: id, payload: usage(1, i + 1) });
    }

    const { byTask } = usageSummary(db, WIDE);
    expect(byTask).toHaveLength(50);
    expect(byTask[0]).toMatchObject({ taskId: "task-54", outputTokens: 55 });
    expect(byTask[49]).toMatchObject({ taskId: "task-05", outputTokens: 6 });
    expect(byTask.map((t) => t.taskId)).not.toContain("task-04");
  });
});

describe("what is not a task, and numbers that make no sense", () => {
  const at = "2026-06-01T10:00:00.000Z";

  test("chats and planning runs count, but are not listed as tasks", () => {
    insertUsage(db, { at, agentId: "chat", taskId: "chat:c1", payload: usage(1, 900) });
    insertUsage(db, { at, agentId: "lead", taskId: "plan:p1", payload: usage(1, 800) });
    insertUsage(db, { at, agentId: "builder", taskId: "t1", payload: usage(1, 7) });
    const summary = usageSummary(db, WIDE);
    expect(summary).toMatchObject({ reportedRuns: 3, outputTokens: 1707 });
    expect(summary.byAgent.map((a) => a.agentId)).toEqual(["chat", "lead", "builder"]);
    expect(summary.byTask.map((t) => t.taskId)).toEqual(["t1"]);
  });

  test("huge numbers and parts of a token count as 0, so they cannot spoil a total", () => {
    const usageText = '{"costUsd":1e308,"usage":{"input_tokens":1e300,"output_tokens":1.5}}';
    insertUsage(db, { at, payload: usageText });
    insertUsage(db, { at, payload: usageText });
    insertUsage(db, { at, payload: usage(1, 2) });
    expect(usageSummary(db, WIDE)).toMatchObject({
      reportedRuns: 3,
      runsWithoutUsage: 2,
      inputTokens: 1,
      outputTokens: 2,
      costUsd: 0.01,
    });
  });
});

describe("time borders", () => {
  test("since is included, until is not", () => {
    const window = { since: "2026-06-01T00:00:00.000Z", until: "2026-06-02T00:00:00.000Z" };
    insertUsage(db, { at: "2026-05-31T23:59:59.999Z", payload: usage(1, 1) }); // before: out
    insertUsage(db, { at: "2026-06-01T00:00:00.000Z", payload: usage(1, 2) }); // at since: in
    insertUsage(db, { at: "2026-06-01T23:59:59.999Z", payload: usage(1, 4) }); // inside: in
    insertUsage(db, { at: "2026-06-02T00:00:00.000Z", payload: usage(1, 8) }); // at until: out

    const summary = usageSummary(db, window);
    expect(summary.reportedRuns).toBe(2);
    expect(summary.outputTokens).toBe(6);
  });
});

describe("broken payloads", () => {
  test("null, text, negative, infinite, string and missing values count as 0", () => {
    const at = "2026-06-01T10:00:00.000Z";
    insertUsage(db, { at, payload: "null" });
    insertUsage(db, { at, payload: '"just text"' });
    insertUsage(db, { at, payload: "{}" });
    insertUsage(db, { at, payload: '{"usage":null,"costUsd":"4"}' });
    insertUsage(db, { at, payload: '{"usage":"lots"}' });
    insertUsage(db, { at, payload: '{"usage":{"input_tokens":-5,"output_tokens":"9"}}' });
    insertUsage(db, { at, payload: '{"usage":{"output_tokens":1e999}}' }); // Infinity
    insertUsage(db, { at, payload: '{"usage":{"output_tokens":[3]}}' });
    insertUsage(db, { at, payload: "{not json" });

    const summary = usageSummary(db, WIDE);
    expect(summary).toMatchObject({
      reportedRuns: 9,
      runsWithoutUsage: 9,
      inputTokens: 0,
      outputTokens: 0,
      costUsd: 0,
    });
  });

  test("a usable number in one field counts, and the other fields count as 0", () => {
    insertUsage(db, {
      at: "2026-06-01T10:00:00.000Z",
      payload: '{"usage":{"output_tokens":12,"input_tokens":-1}}',
    });

    const summary = usageSummary(db, WIDE);
    expect(summary).toMatchObject({ reportedRuns: 1, runsWithoutUsage: 0, outputTokens: 12, inputTokens: 0 });
  });

  test("a payload cut for size counts as a run without usage", () => {
    saveEvent(db, {
      type: "usage_recorded",
      agentId: "builder",
      taskId: "t1",
      payload: { usage: { output_tokens: 99 }, padding: "x".repeat(70 * 1024) },
    });

    const summary = usageSummary(db, {
      since: "2000-01-01T00:00:00.000Z",
      until: "2100-01-01T00:00:00.000Z",
    });
    expect(summary).toMatchObject({ reportedRuns: 1, runsWithoutUsage: 1, outputTokens: 0 });
    expect(summary.byTask).toEqual([expect.objectContaining({ taskId: "t1", runsWithoutUsage: 1 })]);
  });
});

// The log hides values whose name looks like a secret ("token"). The counts must survive that.
test("a real run's token counts reach the summary", async () => {
  const fixture = (name: string) => fileURLToPath(new URL(`../runner/fixtures/${name}`, import.meta.url));
  const args = [fixture("fake-claude.mjs"), "--fixture", fixture("real-read.jsonl")];
  const run = { taskId: "t1", agentId: "a1", prompt: "hi", cwd: process.cwd() };
  await runAgent(db, run, process.execPath, { prefixArgs: args }).done;

  const summary = usageSummary(db, { since: "2000-01-01T00:00:00.000Z", until: "2100-01-01T00:00:00.000Z" });
  expect(summary).toMatchObject({ reportedRuns: 1, runsWithoutUsage: 0 });
  for (const count of [summary.inputTokens, summary.outputTokens, summary.costUsd]) {
    expect(count).toBeGreaterThan(0);
  }
});
