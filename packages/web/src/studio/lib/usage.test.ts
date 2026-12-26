import { expect, test } from "vitest";
import { startsAnew, usageRows } from "./usage.ts";

const counts = (reportedRuns: number, costUsd: number) => ({
  ...{ reportedRuns, failedRuns: 0, runsWithoutUsage: 0, inputTokens: 1000, outputTokens: 1500 },
  ...{ cacheReadTokens: 200_000, cacheWriteTokens: 0, costUsd },
});

test("the most expensive agent comes first, by a name people know", () => {
  const usage = usageRows({
    ...counts(3, 2.5),
    failedRuns: 1,
    byAgent: [
      { agentId: "lead", ...counts(1, 0.5) },
      { agentId: "claude-sonnet", ...counts(2, 2) },
      { agentId: "shadow", ...counts(1, 0.1) },
    ],
  });
  expect(usage?.rows.map(({ name }) => name)).toEqual(["Claude Sonnet", "Lead", "Picking skills"]);
  expect(usage?.total).toEqual({
    ...{ name: "Together", runs: "3, 1 failed", read: "201K", written: "1.5K", cost: "$2.50" },
  });
});
test("tools that the allowance of Claude does not count are named", () => {
  const byAgent = ["lead", "claude-opus", "opencode"].map((agentId) => ({ agentId, ...counts(1, 1) }));
  expect(usageRows({ ...counts(3, 3), byAgent })?.others).toEqual(["OpenCode"]);
  expect(usageRows({ ...counts(2, 2), byAgent: byAgent.slice(0, 2) })?.others).toEqual([]);
});
test("nothing has run", () => {
  expect(usageRows({ ...counts(0, 0), byAgent: [] })).toBeNull();
});
test("a time that has passed is not shown", () => {
  const allowance = (resetsAt?: string) => ({
    windows: [{ window: "five_hour", percent: 1, seenAt: "", ...(resetsAt ? { resetsAt } : {}) }],
    limits: { five_hour: 90, seven_day: 95 },
    pause: null,
  });
  const now = Date.parse("2026-01-01T10:00:00Z");
  expect(startsAnew(allowance("2026-01-01T12:00:00Z"), "five_hour", now)).not.toBeNull();
  expect(startsAnew(allowance("2026-01-01T09:00:00Z"), "five_hour", now)).toBeNull();
  expect(startsAnew(allowance(), "five_hour", now)).toBeNull();
  expect(startsAnew(allowance(), "seven_day", now)).toBeNull();
});
