import { describe, expect, test } from "vitest";
// @ts-expect-error: a plain JavaScript drawing file
import { barHtml, continuePanel, limitsHtml } from "./allowance-view.js";
import {
  barOf,
  continueSummary,
  draftOf,
  formatUntil,
  inLocalTime,
  limitsFrom,
  pausedLine,
  stopsNow,
  waitingWork,
  type Allowance,
} from "./allowance.ts";

const NOW = Date.parse("2026-01-01T08:00:00Z");
const UNTIL = "2026-01-01T10:00:00Z";
const allowance = (change: Partial<Allowance> = {}): Allowance => ({
  ...{ windows: [{ window: "five_hour", percent: 60, seenAt: UNTIL }], pause: null },
  limits: { five_hour: 90, seven_day: 95 },
  ...change,
});
const paused = (percent: number | null, limit: number | null) =>
  allowance({ pause: { window: "five_hour", percent, limit, until: UNTIL } });
const draft = (text: string, off = false) => ({
  five_hour: { text, off },
  seven_day: { text: "95", off: false },
});

describe("the bar", () => {
  test("during a pause says until when, how much and the limit", () => {
    const bar = barOf(paused(92.7, 90), 3, NOW);
    expect(bar?.kind).toBe("paused");
    expect(bar?.text).toContain("paused until");
    expect(bar?.text).toContain("92% of your 5-hour allowance is used; your limit is 90%");
  });

  test.each([
    [null, 90],
    [50, 90],
    [99, null],
  ])("percent %s with limit %s means Claude refused", (percent, limit) => {
    expect(barOf(paused(percent, limit), 0, NOW)?.text).toContain("Claude refused to go on.");
  });

  test("never offers Continue during a pause", () => {
    const html = barHtml(barOf(paused(92, 90), 5, NOW), false);
    expect(html).toContain("Go on anyway");
    expect(html).not.toContain("allowance-continue");
  });

  test("offers Continue when work waits and nothing is paused", () => {
    expect(barOf(allowance(), 2, NOW)).toEqual({ kind: "waiting", text: "2 pieces of work are waiting." });
    expect(barHtml(barOf(allowance(), 1, NOW), false)).toContain("allowance-continue");
    expect(barOf(allowance(), 0, NOW)).toBeNull();
    expect(barHtml(null, false)).toBe("");
  });

  test("counts only what waits for Continue", () => {
    const task = (goesOn: string) => ({ id: goesOn, goal: goesOn, paused: { until: UNTIL, goesOn } });
    const runs = [
      {
        id: "p",
        title: "P",
        plan: {
          liveTasks: ["on_continue", "by_itself", "try_again"].map(task),
          final: { paused: { until: UNTIL, goesOn: "on_continue" } },
        },
      },
    ];
    expect(waitingWork(runs)).toBe(2);
  });
});

test("a paused card says how it goes on", () => {
  const line = (goesOn: string, why: string | null = null) => pausedLine({ until: UNTIL, goesOn, why }, NOW);
  expect(line("by_itself")).toContain("It goes on by itself.");
  expect(line("on_continue")).toContain("It waits for Continue.");
  expect(line("try_again", "the folder is gone")).toBe("Paused, and cannot go on: the folder is gone");
  expect(line("on_continue", "no agent")).toBe("Paused, and cannot go on yet: no agent");
});

test("the reply to Continue says how many go on and what cannot", () => {
  const runs = [{ id: "p", title: "Shop", plan: { liveTasks: [{ id: "t", goal: "<i>", paused: null }] } }];
  const result = continueSummary(
    {
      goingOn: ["a"],
      plans: ["b"],
      cannot: [
        { id: "t", kind: "task", reason: "<b>" },
        { id: "p", kind: "plan", reason: "x" },
      ],
    },
    runs,
  );
  expect(result.text).toBe("2 pieces of work go on.");
  expect(result.cannot.map((c) => c.name)).toEqual(["<i>", 'The check of the plan "Shop"']);
  const { body } = continuePanel({ result, isSending: false });
  expect(body).not.toContain("<i>");
  expect(body).not.toContain("<b>");
});

describe("the limits", () => {
  test.each([
    ["9", false],
    ["10", 10],
    ["100", 100],
    ["101", false],
    ["50.5", false],
    ["", false],
    [" 75 ", 75],
    ["1e1", false],
  ] as const)("%j", (text, value) => {
    const read = limitsFrom(draft(text));
    expect(read.ok && read.limits.five_hour).toBe(value);
  });

  test("off is sent as null, whatever is typed", () => {
    expect(limitsFrom(draft("junk", true))).toEqual({
      ok: true,
      limits: { five_hour: null, seven_day: 95 },
    });
    expect(draftOf({ five_hour: null, seven_day: 95 })).toEqual(draft("", true));
  });

  test("asks first only for a changed limit that is already reached", () => {
    const next = (five_hour: number | null) => ({ five_hour, seven_day: 95 });
    expect(stopsNow(allowance(), next(60))).toBe(true);
    expect(stopsNow(allowance(), next(50))).toBe(true);
    expect(stopsNow(allowance(), next(61))).toBe(false);
    expect(stopsNow(allowance(), next(null))).toBe(false);
    expect(stopsNow(allowance({ limits: next(50) }), next(50))).toBe(false); // not changed
    expect(stopsNow(allowance({ windows: [] }), next(10))).toBe(false); // nothing is known
  });

  test("the settings explain off", () => {
    const form = { draft: draft("", true), problem: "<x>", isSending: false };
    const html = limitsHtml(form, allowance());
    expect(html).toContain("only Claude itself can then stop the work.");
    expect(html).not.toContain("<x>");
  });
});

test("a time in the server's words is shown in the user's own time, like on the bar", () => {
  const iso = "2026-01-02T15:04:00.000Z";
  const now = Date.parse("2026-01-02T09:00:00Z");
  const text = "paused: 93% is used; it starts anew at 2026-01-02 15:04 UTC";
  expect(inLocalTime(text, now)).toBe(`paused: 93% is used; it starts anew at ${formatUntil(iso, now)}`);
  expect(inLocalTime("nothing to change", now)).toBe("nothing to change");
});
