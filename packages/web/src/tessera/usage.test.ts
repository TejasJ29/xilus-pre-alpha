import { describe, expect, test } from "vitest";
import { lengthOf, shortCount, usageCards, usageSummary, type ToolUsage } from "./usage.ts";
// @ts-expect-error -- a plain script without types
import { usageHtml } from "./usage-view.js";

const NOW = Date.parse("2026-01-01T12:00:00Z");
const limit = (minutes: number, percent: number, name: string | null = null) => ({
  ...{ minutes, percent, name, resetsAt: "2026-01-01T14:00:00Z", seenAt: "2026-01-01T11:50:00Z" },
});
const codex: ToolUsage = {
  ...{ id: "codex", name: "Codex", limits: [limit(300, 41.6), limit(10080, 12)] },
  day: { read: 128_400, written: 3_250 },
};
const claude: ToolUsage = {
  ...{ id: "claude", name: "Claude Code", limits: [limit(300, 95)], day: { read: 0, written: 0 } },
};
const openCode: ToolUsage = { id: "opencode", name: "OpenCode", limits: [], day: { read: 5, written: 900 } };

describe("the usage of every AI", () => {
  test("each has its own limits, tokens and time", () => {
    const [first, second, third] = usageCards([codex, claude, openCode], null, NOW);
    expect(first).toMatchObject({
      meters: [
        { label: "5 hours", percent: 42, hint: expect.stringContaining("Starts anew") },
        { label: "Week", percent: 12 },
      ],
      tokens: "Last 24 hours: 128k tokens read, 3.3k written.",
      note: "Measured 10m ago.",
    });
    expect(second!.tokens).toBe("Nothing used here in the last 24 hours.");
    expect(third).toMatchObject({ meters: [], note: "OpenCode does not say how much of a limit is used." });
  });

  test("only Claude's own limit is marked when the app is paused", () => {
    const pause = { window: "five_hour", percent: 95, limit: 90, until: "" } as const;
    const cards = usageCards([codex, claude], pause, NOW);
    expect(cards.flatMap(({ meters }) => meters.map(({ isPaused }) => isPaused))).toEqual([
      false,
      false,
      true,
    ]);
  });

  test("closed, it says the fullest limit of each", () => {
    expect(usageSummary(usageCards([codex, claude, openCode], null, NOW))).toBe("Codex 42% · Claude 95%");
  });

  test("says what is missing before the first run", () => {
    const none = { limits: [], day: { read: 0, written: 0 } };
    expect(usageCards([{ ...codex, ...none }], null)[0]!.note).toMatch(/once Codex has worked/);
  });

  test("a limit that was reached without a number, and one that is older than the rest", () => {
    const reached = { ...limit(10080, 0), percent: null };
    const old = { ...limit(300, 5, "Model X"), seenAt: "2025-12-28T12:00:00Z" };
    const [card] = usageCards([{ ...claude, limits: [limit(300, 20), reached, old] }], null, NOW);
    expect(card!.meters.map(({ percent }) => percent)).toEqual([20, null, 5]);
    expect(card!.meters[2]!.label).toBe("5 hours (Model X), 4d ago");
    expect(usageSummary([card!])).toBe("Claude 20%");
    expect(usageHtml({ tools: [{ ...claude, limits: [reached] }], pause: null, isOpen: true })).toContain(
      "limit reached",
    );
  });

  test("an AI that has worked is not told to work first", () => {
    expect(usageCards([{ ...codex, limits: [] }], null)[0]!.note).toMatch(/^No limit is known now/);
  });

  test("words for lengths and counts", () => {
    expect([300, 10080, 10079, 43200, 60, 1440, 4320, 15].map(lengthOf)).toEqual([
      ...["5 hours", "Week", "Week", "Month", "1 hour", "24 hours", "3 days", "15 minutes"],
    ]);
    expect([0, 999, 1000, 9_960, 12_999, 999_999, 1_500_000].map(shortCount)).toEqual([
      ...["0", "999", "1k", "10k", "12k", "999k", "1.5M"],
    ]);
  });
});

test("the menu folds, and shows names from programs as text", () => {
  const evil = { ...codex, name: "<img src=x>", limits: [limit(300, 5, "<b>x</b>")] };
  const open = usageHtml({ tools: [evil], pause: null, isOpen: true }) as string;
  expect(open).toContain('aria-expanded="true"');
  expect(open).not.toMatch(/<img|<b>/);
  const closed = usageHtml({ tools: [codex], pause: null, isOpen: false }) as string;
  expect(closed).toMatch(/aria-expanded="false"[\s\S]*Codex 42%[\s\S]*id="usage-list" hidden/);
  expect(usageHtml({ tools: null, pause: null, isOpen: true })).toContain("Not loaded yet");
  const failed = usageHtml({ tools: null, pause: null, isOpen: true, hasFailed: true });
  expect(failed).toContain("could not be loaded");
});
