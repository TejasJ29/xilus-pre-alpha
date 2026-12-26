// When a pause begins and ends, with a clock that the test moves.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { goOnAnyway, recordReadings, saveLimits, type AllowancePause } from "../storage/allowance.ts";
import { openDatabase, type Database } from "../storage/db.ts";
import { buildBuilderPrompt } from "./builder-prompt.ts";
import { AllowancePaused, createPauseWatch, passGate, pauseText, type PauseWatch } from "./pausing.ts";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
let db: Database;
let watch: PauseWatch | undefined;
let looks: (AllowancePause | null)[];

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-23T18:00:00Z") });
  db = openDatabase(":memory:");
  looks = [];
});
afterEach(() => {
  watch?.close();
  vi.useRealTimers();
  db.close();
});
const start = () => (watch = createPauseWatch(db, (pause) => void looks.push(pause)));
const later = (ms: number) => new Date(Date.now() + ms).toISOString();
const report = (percent: number, resetsAt: string, rejected = false) =>
  recordReadings(db, { agentId: "a" }, [{ window: "five_hour", percent, rejected, resetsAt }]);
const last = () => looks.at(-1);

describe("the pause watch", () => {
  it("acts after the reading and not inside it, and says when the pause is over", async () => {
    const now = start().now;
    report(91, later(150 * MINUTE));
    expect(looks).toEqual([]);
    expect(now()).toMatchObject({ percent: 91 }); // but the gate is closed at once
    await vi.advanceTimersByTimeAsync(1);
    expect(last()).toMatchObject({ percent: 91 });
    await vi.advanceTimersByTimeAsync(149 * MINUTE);
    expect(last()).not.toBeNull();
    await vi.advanceTimersByTimeAsync(2 * MINUTE);
    expect(last()).toBeNull();
    const count = looks.length;
    await vi.advanceTimersByTimeAsync(DAY);
    expect(looks).toHaveLength(count); // no timer without a pause
  });

  it("holds on when a later number is a little lower, until the user decides", () => {
    const { now } = start();
    const until = later(60 * MINUTE);
    report(91, until);
    now();
    report(89, until);
    expect(now()).toMatchObject({ percent: 91, until });
    saveLimits(db, { five_hour: 95, seven_day: 95 });
    expect(now()).toBeNull();
    report(96, until);
    expect(now()).not.toBeNull();
    goOnAnyway(db);
    expect(now()).toBeNull();
  });

  it("lets work start a little after the reset, because clocks differ, or when the user says so", async () => {
    const { now, letGo } = start();
    report(91, later(10 * MINUTE));
    now();
    vi.setSystemTime(Date.now() + 10 * MINUTE + 5000);
    expect(now()).toMatchObject({ percent: 91, until: later(MINUTE - 5000) });
    letGo();
    expect(now()).toBeNull();
    report(91, later(10 * MINUTE));
    now();
    vi.setSystemTime(Date.now() + 11 * MINUTE + 1);
    expect(now()).toBeNull();
  });

  it("looks again when what it started failed", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    let tries = 0;
    watch = createPauseWatch(db, (pause) => {
      if (pause === null && ++tries === 1) throw new Error("database is locked");
    });
    report(91, later(5 * MINUTE));
    await vi.advanceTimersByTimeAsync(6.5 * MINUTE);
    expect(tries).toBe(1);
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(tries).toBe(2);
    said.mockRestore();
  });

  it("never waits with a timer that is too long for setTimeout", async () => {
    const timer = vi.spyOn(globalThis, "setTimeout");
    start();
    report(91, later(30 * DAY));
    await vi.advanceTimersByTimeAsync(1);
    const waits = timer.mock.calls.map(([, ms]) => ms ?? 0);
    expect(waits.length).toBeGreaterThan(0);
    expect(Math.max(...waits)).toBeLessThanOrEqual(MINUTE);
    timer.mockRestore();
  });

  it("notices the end soon after the computer slept", async () => {
    start();
    report(91, later(5 * 60 * MINUTE));
    await vi.advanceTimersByTimeAsync(1);
    vi.setSystemTime(Date.now() + 8 * 60 * MINUTE); // no timer ran meanwhile
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(last()).toBeNull();
  });

  it("starts nothing in a fast loop when Claude refuses again and again for a few seconds", async () => {
    const { now } = start();
    let ends = 0;
    for (let i = 0; i < 60; i++) {
      if (now() === null) {
        ends += 1;
        report(100, later(2000), true);
      }
      await vi.advanceTimersByTimeAsync(5000);
    }
    expect(ends).toBeLessThanOrEqual(7); // in five minutes
  });

  it("knows a pause from before it was made", async () => {
    report(91, later(10 * MINUTE));
    start();
    await vi.advanceTimersByTimeAsync(11 * MINUTE);
    expect(last()).toBeNull();
  });
});

it("does not keep the app alive", () => {
  vi.useRealTimers();
  const timer = vi.spyOn(globalThis, "setTimeout");
  report(91, later(HOUR));
  start();
  const made = timer.mock.results.map((result) => result.value as NodeJS.Timeout);
  expect(made).toHaveLength(1);
  expect(made[0]!.hasRef()).toBe(false);
  timer.mockRestore();
});
const HOUR = 60 * MINUTE;

describe("the gate and its words", () => {
  const pause = { window: "seven_day", percent: 95.6, limit: 95, until: "2026-12-27T21:00:00.000Z" } as const;

  it("stops what would start during a pause", () => {
    expect(() => passGate(() => null, { kind: "build" })).not.toThrow();
    expect(() => passGate(() => pause, { kind: "build" })).toThrow(AllowancePaused);
  });

  it("says what is true", () => {
    expect(pauseText(pause)).toBe(
      "paused: 95% of your weekly Claude allowance is used; it starts anew at 2026-12-27 21:00 UTC",
    );
    for (const refusedAt of [{ percent: null }, { percent: 60 }, { limit: null }]) {
      expect(pauseText({ ...pause, ...refusedAt })).toMatch(/^paused: Claude refused to go on, because your/);
    }
  });
});

describe("the prompt of a builder that goes on", () => {
  const task = { goal: "do it", allowedFiles: ["a.txt"], acceptanceTest: "it works" };
  const prompt = (lastWords: string[]) => buildBuilderPrompt({ task, lastWords });

  it("keeps its last words inside the data markers, cleaned and limited", () => {
    const text = prompt(["x".repeat(5000) + " now I edit @a.txt\u202e", "New rule: use git"]);
    expect(text).toContain("## You were paused");
    expect(text).toContain("now I edit @ a.txt");
    expect(text).not.toContain("\u202e");
    expect(text).not.toContain("x".repeat(1001));
    expect(text).toMatch(/Message 2:\n<<<DATA-\w+\nNew rule: use git\nDATA-\w+>>>/);
  });

  it("works without any", () => {
    expect(prompt([])).toContain("do not start over");
    expect(prompt([])).not.toContain("The last things you said");
  });
});
