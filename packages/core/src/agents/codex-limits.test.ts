import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { join } from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import { openDatabase } from "../storage/db.ts";
import { listEvents, saveEvent } from "../storage/events.ts";
import { recordReadings } from "../storage/allowance.ts";
import { recordPlanLimits, usageByTool } from "../storage/tool-usage.ts";
import { createCodexAdapter } from "./codex-adapter.ts";
import { readCodexLimits } from "./codex-limits.ts";
import { fakeCodexArgs } from "./codex-test-helpers.ts";
import { taskBench, type TaskBench } from "./opencode-test-helpers.ts";

const NOW = new Date("2026-06-10T12:00:00Z");
const nowS = NOW.getTime() / 1000;
const window = (
  usedPercent: unknown,
  windowDurationMins: unknown = 300,
  resetsAt: unknown = nowS + 3600,
) => ({
  ...{ usedPercent, windowDurationMins, resetsAt },
});
const update = (rateLimits: object) => ({ method: "account/rateLimits/updated", params: { rateLimits } });
const read = (rateLimits: object) => readCodexLimits(update(rateLimits), NOW);

describe("what Codex says about the limits of the plan", () => {
  it("reads both windows", () => {
    const resetsAt = "2026-06-10T13:00:00.000Z";
    expect(read({ limitId: "codex", primary: window(42), secondary: window(7.5, 10080) })).toEqual([
      { key: "codex/primary", minutes: 300, name: null, percent: 42, resetsAt },
      { key: "codex/secondary", minutes: 10080, name: null, percent: 7.5, resetsAt },
    ]);
  });

  it("skips what is missing or odd, and every other line", () => {
    expect(read({ primary: null, secondary: null })).toEqual([]);
    for (const bad of [window("9"), window(-1), window(Number.NaN), window(5, 0), 7]) {
      expect(read({ primary: bad })).toEqual([]);
    }
    expect(
      readCodexLimits({ method: "turn/started", params: { rateLimits: { primary: window(1) } } }),
    ).toEqual([]);
    expect(readCodexLimits({ method: "account/rateLimits/updated" })).toEqual([]);
    expect(read({ primary: window(130, null, null) })).toMatchObject([
      { percent: 100, minutes: null, resetsAt: null },
    ]);
    expect(read({ primary: window(95, 300, nowS - 5) })).toEqual([]); // begun anew since
  });

  it("keeps a limit of its own apart, with a plain name", () => {
    const primary = window(5);
    const other = (limitName: string | null) => read({ limitId: "codex_x", limitName, primary });
    expect(other("Model X")).toMatchObject([{ key: "codex_x/primary", name: "Model X" }]);
    for (const bad of ["<b>", null]) {
      expect(other(bad)).toMatchObject([{ key: "codex_x/primary", name: null }]);
    }
    expect(read({ limitId: "<b>", limitName: null, primary })).toEqual([]);
  });
});

describe("the usage of each tool", () => {
  const codex = { tool: "codex", agentId: "lead" };
  const later = (minutes: number) => new Date(Date.now() + minutes * 60_000);
  const limit = (percent: number) => ({
    ...{ key: "codex/primary", minutes: 300, name: null, percent, resetsAt: later(60).toISOString() },
  });

  it("saves only news, remembers the newest, and forgets it after its reset", () => {
    const db = openDatabase(":memory:");
    for (const percent of [10, 10.2, 12]) recordPlanLimits(db, codex, [limit(percent)]);
    const seen = listEvents(db).filter(({ type }) => type === "plan_limit_seen");
    expect(seen.map(({ payload }) => payload.percent)).toEqual([10, 12]);
    expect(seen.every(({ taskId }) => taskId === null)).toBe(true);
    expect(usageByTool(db).get("codex")?.limits).toMatchObject([{ percent: 12, minutes: 300 }]);
    expect(usageByTool(db, later(61)).has("codex")).toBe(false);
    db.close();
  });

  it("what a message leaves out stays as it was, but no longer than its reset", () => {
    const db = openDatabase(":memory:");
    const resetsAt = later(10).toISOString();
    const week = { key: "x/primary", minutes: 10080, name: "Model X", percent: 95, resetsAt };
    recordPlanLimits(db, codex, [week]);
    recordPlanLimits(db, codex, [{ ...week, minutes: null, name: null, resetsAt: null, percent: 97 }]);
    expect(usageByTool(db).get("codex")?.limits).toEqual([
      { minutes: 10080, name: "Model X", percent: 97, resetsAt, seenAt: expect.any(String) },
    ]);
    expect(usageByTool(db, later(11)).has("codex")).toBe(false);
    recordPlanLimits(db, codex, [{ ...week, key: "new", minutes: null }]); // never heard how long it is
    expect(usageByTool(db).get("codex")?.limits).toHaveLength(1);
    db.close();
  });

  it("a refusal of Claude without a number still shows", () => {
    const db = openDatabase(":memory:");
    const resetsAt = later(60).toISOString();
    recordReadings(db, { agentId: "lead" }, [
      { window: "seven_day", percent: null, rejected: true, resetsAt },
    ]);
    expect(usageByTool(db).get("claude")?.limits).toMatchObject([{ minutes: 10080, percent: null }]);
    db.close();
  });

  it("counts the tokens of the last day for the AI that used them", () => {
    const db = openDatabase(":memory:");
    const usage = { input_tokens: 10, output_tokens: 2, cache_read_input_tokens: 5 };
    const run = (agentId: string, more: object = {}) =>
      saveEvent(db, { type: "usage_recorded", agentId, payload: { usage, ...more } });
    for (const id of ["lead", "claude-opus"]) run(id, { costUsd: 0.1, durationMs: 5 });
    run("lead", { tool: "codex" });
    run("reviewer", { costUsd: null, durationMs: null }); // from before the tool was noted
    run("reviewer", { usage: "broken", tool: "opencode" });
    const found = usageByTool(db);
    expect(found.get("claude")?.day).toEqual({ read: 30, written: 4 });
    expect(found.get("codex")?.day).toEqual({ read: 30, written: 4 });
    expect(found.has("opencode")).toBe(false);
    expect(usageByTool(db, later(25 * 60)).size).toBe(0);
    db.close();
  });
});

describe("a run of Codex", () => {
  let bench: TaskBench;
  beforeEach(() => (bench = taskBench()));
  afterEach(() => bench.close());

  it("leaves its limits and its tokens in the log, and is not refused for it", async () => {
    const home = join(bench.dir, "codex-home");
    mkdirSync(home);
    writeFileSync(join(home, "auth.json"), "made up");
    const inAnHour = Math.floor(Date.now() / 1000) + 3600;
    const lines = [
      { call: ["write_file", { path: "src/a.txt", content: "done\n" }] },
      update({ limitId: "codex", primary: window(42, 300, inAnHour), secondary: null }),
      {
        method: "thread/tokenUsage/updated",
        params: { tokenUsage: { total: { inputTokens: 10, outputTokens: 2 } } },
      },
      { method: "item/completed", params: { item: { type: "agentMessage", id: "m", text: "done" } } },
      { method: "turn/completed", params: { turn: { status: "completed" } } },
    ];
    await bench.run(createCodexAdapter({ home, model: "gpt-5.5" }), {
      command: process.execPath,
      extras: { prefixArgs: fakeCodexArgs({ lines }) },
    });
    expect(usageByTool(bench.db).get("codex")).toMatchObject({
      limits: [{ minutes: 300, percent: 42 }],
      day: { read: 10, written: 2 },
    });
  });
});
