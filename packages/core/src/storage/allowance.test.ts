import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  allowancePause,
  DEFAULT_LIMITS,
  goOnAnyway,
  onAllowance,
  readAllowance,
  recordReadings,
  saveLimits,
  type WindowName,
  type WindowReading,
} from "./allowance.ts";
import { inTransaction, openDatabase, type Database } from "./db.ts";
import { listEvents, saveEvent, type EventType } from "./events.ts";

const NOW = new Date("2026-06-10T12:00:00.000Z");
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

const at = (ms: number) => new Date(NOW.getTime() + ms).toISOString();
const later = (ms: number) => new Date(NOW.getTime() + ms);

let db: Database;
beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  db = openDatabase(":memory:");
});
afterEach(() => {
  vi.useRealTimers();
  db.close();
});

function reading(
  window: WindowName,
  percent: number | null,
  extra: Partial<WindowReading> = {},
): WindowReading {
  return { window, percent, rejected: false, resetsAt: at(2 * HOUR), ...extra };
}

function see(...readings: WindowReading[]): void {
  recordReadings(db, { agentId: "a1" }, readings);
}

const seenCount = () => listEvents(db).filter((e) => e.type === "allowance_seen").length;

describe("readAllowance", () => {
  test("is empty before the first reading, with the start limits", () => {
    expect(readAllowance(db, NOW)).toEqual({ windows: [], limits: DEFAULT_LIMITS, pause: null });
  });

  test("gives the newest reading of both windows and when it was seen", () => {
    see(reading("five_hour", 10), reading("seven_day", 20));
    see(reading("five_hour", 30));
    const { windows, pause } = readAllowance(db, NOW);
    expect(windows).toMatchObject([
      { window: "five_hour", percent: 30 },
      { window: "seven_day", percent: 20 },
    ]);
    expect(Date.parse(windows[0]!.seenAt)).not.toBeNaN();
    expect(pause).toBeNull();
  });

  test("pauses at the limit, not below it", () => {
    see(reading("five_hour", 89.9));
    expect(allowancePause(db, NOW)).toBeNull();
    see(reading("five_hour", 90.4));
    expect(allowancePause(db, NOW)).toEqual({
      window: "five_hour",
      percent: 90.4,
      limit: 90,
      until: at(2 * HOUR),
    });
  });

  test("forgets a window whose reset has passed", () => {
    see(reading("five_hour", 99));
    expect(readAllowance(db, later(2 * HOUR))).toMatchObject({ windows: [], pause: null });
  });

  test("with both windows full, the later end counts", () => {
    see(reading("five_hour", 99), reading("seven_day", 99, { resetsAt: at(50 * HOUR) }));
    expect(allowancePause(db, NOW)).toMatchObject({ window: "seven_day", until: at(50 * HOUR) });
  });

  test("a limit of null never pauses, unless Claude refused", () => {
    saveLimits(db, { five_hour: null, seven_day: null });
    see(reading("five_hour", 100));
    expect(readAllowance(db, NOW)).toMatchObject({
      limits: { five_hour: null, seven_day: null },
      pause: null,
    });
    see(reading("five_hour", 100, { rejected: true }));
    expect(allowancePause(db, NOW)).toMatchObject({ window: "five_hour", limit: null });
  });
});

describe("go on anyway", () => {
  test("says no when nothing is paused", () => {
    expect(goOnAnyway(db, NOW)).toBe(false);
    expect(listEvents(db)).toHaveLength(0);
  });

  test("lasts for this window, also as the number grows and the reset is rounded differently", () => {
    see(reading("five_hour", 91));
    expect(goOnAnyway(db, NOW)).toBe(true);
    expect(allowancePause(db, NOW)).toBeNull();
    see(reading("five_hour", 97, { resetsAt: at(2 * HOUR + MINUTE) }));
    expect(allowancePause(db, NOW)).toBeNull();
  });

  test("does not count against a refusal that comes after it, even one that looks the same", () => {
    see(reading("five_hour", 100, { rejected: true }));
    expect(goOnAnyway(db, NOW)).toBe(true);
    expect(allowancePause(db, NOW)).toBeNull();
    see(reading("five_hour", 100, { rejected: true }));
    expect(allowancePause(db, NOW)).toMatchObject({ window: "five_hour" });
  });

  test("ends when a new window begins", () => {
    see(reading("five_hour", 91));
    goOnAnyway(db, NOW);
    see(reading("five_hour", 91, { resetsAt: at(7 * HOUR) }));
    expect(allowancePause(db, later(3 * HOUR))).toMatchObject({ until: at(7 * HOUR) });
  });

  test("one OK covers both full windows", () => {
    see(reading("five_hour", 99), reading("seven_day", 99, { resetsAt: at(50 * HOUR) }));
    expect(goOnAnyway(db, NOW)).toBe(true);
    expect(allowancePause(db, NOW)).toBeNull();
  });
});

describe("recordReadings", () => {
  test("saves the agent but no task, so that an approval is not ended", () => {
    recordReadings(db, { agentId: "a1", taskId: "t1" }, [reading("five_hour", 10)]);
    expect(listEvents(db)).toMatchObject([{ type: "allowance_seen", agentId: "a1", taskId: null }]);
  });

  test.each([
    ["the same numbers", reading("five_hour", 40), false],
    ["a change below 0.5", reading("five_hour", 40.4), false],
    ["0.5 more", reading("five_hour", 40.5), true],
    ["0.5 less", reading("five_hour", 39.5), true],
    ["no percentage", reading("five_hour", null), false],
    ["a refusal", reading("five_hour", 40, { rejected: true }), true],
    ["a reset 10 minutes later", reading("five_hour", 40, { resetsAt: at(2 * HOUR + 10 * MINUTE) }), false],
    ["a reset 11 minutes later", reading("five_hour", 40, { resetsAt: at(2 * HOUR + 11 * MINUTE) }), true],
    ["the other window", reading("seven_day", 40), true],
  ])("after 40%%, %s is saved: %#", (_name, next, saved) => {
    see(reading("five_hour", 40));
    see(next);
    expect(seenCount()).toBe(saved ? 2 : 1);
  });

  test("a change of 0.5 counts although floating point makes it a little less", () => {
    see(reading("five_hour", 46.1));
    see(reading("five_hour", 46.6));
    expect(seenCount()).toBe(2);
  });

  test("compares with what was saved, so small steps add up", () => {
    see(reading("five_hour", 40));
    see(reading("five_hour", 40.3));
    see(reading("five_hour", 40.6));
    expect(readAllowance(db, NOW).windows[0]?.percent).toBe(40.6);
  });

  test("a lower number or another model that is allowed does not end a pause, the user does", () => {
    see(reading("five_hour", null, { rejected: true }));
    see(reading("five_hour", 60));
    expect(readAllowance(db, NOW)).toMatchObject({ windows: [{ percent: 60 }], pause: { percent: null } });
    expect(goOnAnyway(db, NOW)).toBe(true);
    expect(allowancePause(db, NOW)).toBeNull();
    see(reading("seven_day", 96), reading("seven_day", 94));
    expect(allowancePause(db, NOW)).toMatchObject({ window: "seven_day", percent: 96 });
    saveLimits(db, { five_hour: 90, seven_day: 95 });
    expect(allowancePause(db, NOW)).toBeNull();
    expect(allowancePause(db, later(3 * HOUR))).toBeNull();
  });

  test("a refusal pauses for some minutes, also when its reset has just passed", () => {
    see(reading("five_hour", 100, { rejected: true, resetsAt: at(-5000) }));
    expect(allowancePause(db, NOW)).toMatchObject({ until: at(3 * MINUTE) });
    expect(allowancePause(db, later(3 * MINUTE))).toBeNull();
    expect(goOnAnyway(db, NOW)).toBe(true);
    expect(allowancePause(db, NOW)).toBeNull();
    // The clock was set back a day since: nobody knows when these minutes were.
    expect(allowancePause(db, later(-24 * HOUR))).toBeNull();
    see(reading("five_hour", 100, { rejected: true, resetsAt: at(-22 * HOUR) }));
    expect(allowancePause(db, later(-24 * HOUR))).toBeNull();
  });

  test("new limits do not end a refusal that was the last thing the user saw", () => {
    see(reading("five_hour", 100, { rejected: true }));
    saveLimits(db, { five_hour: 90, seven_day: 80 });
    see(reading("five_hour", 60));
    expect(allowancePause(db, NOW)).toMatchObject({ percent: 100, until: at(2 * HOUR) });
  });

  test("one window with two resets, as for one model: the later end counts, each until its own time", () => {
    const model = reading("seven_day", null, { rejected: true, resetsAt: at(5 * 24 * HOUR) });
    see(model, reading("seven_day", 96, { resetsAt: at(24 * HOUR) }), reading("seven_day", 20));
    expect(allowancePause(db, NOW)).toMatchObject({ percent: null, until: at(5 * 24 * HOUR) });
    expect(allowancePause(db, later(48 * HOUR))).toMatchObject({ until: at(5 * 24 * HOUR) });
    goOnAnyway(db, NOW);
    expect(allowancePause(db, NOW)).toBeNull();
    see(reading("seven_day", 97, { resetsAt: at(24 * HOUR) }));
    expect(allowancePause(db, NOW)).toMatchObject({ percent: 97 }); // not what the user said OK to
    goOnAnyway(db, NOW);
    see(model);
    goOnAnyway(db, NOW);
    see(reading("seven_day", 98, { resetsAt: at(24 * HOUR) }));
    expect(allowancePause(db, NOW)).toBeNull(); // both were
  });

  test("tells listeners about news only", () => {
    const listener = vi.fn();
    onAllowance(db, listener);
    see(reading("five_hour", 40), reading("seven_day", 5));
    see(reading("five_hour", 40));
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe("broken events in the log", () => {
  const good = { window: "five_hour", percent: 95, rejected: false, resetsAt: at(HOUR) };

  test.each([
    ["only the window", { window: "five_hour" }],
    ["a percentage as text", { ...good, percent: "95" }],
    ["no rejected", { ...good, rejected: undefined }],
    ["a reset that is no time", { ...good, resetsAt: "soon" }],
    ["a reset that is a number", { ...good, resetsAt: 5 }],
  ])("a reading with %s counts as not seen", (_name, payload) => {
    saveEvent(db, { type: "allowance_seen", payload });
    expect(readAllowance(db, NOW)).toMatchObject({ windows: [], pause: null });
    see(reading("five_hour", 10));
    expect(seenCount()).toBe(2);
  });

  // saveEvent never writes these, so they are put in directly.
  test.each(["null", "[]", "7", '"text"', "{}"])("a payload of %s does not throw", (json) => {
    for (const type of ["allowance_seen", "allowance_limits_set", "allowance_ignored"]) {
      db.prepare("INSERT INTO events (timestamp, type, payload) VALUES (?, ?, ?)").run(at(0), type, json);
    }
    expect(readAllowance(db, NOW)).toEqual({ windows: [], limits: DEFAULT_LIMITS, pause: null });
  });

  test("limits with a wrong type leave the start limits on", () => {
    saveEvent(db, { type: "allowance_limits_set", payload: { five_hour: "off", seven_day: null } });
    expect(readAllowance(db, NOW).limits).toEqual(DEFAULT_LIMITS);
  });

  test("a broken go-on-anyway does not end a pause", () => {
    see(reading("five_hour", 99));
    saveEvent(db, { type: "allowance_ignored", payload: { window: "five_hour" } });
    expect(allowancePause(db, NOW)).not.toBeNull();
  });
});

describe("speed", () => {
  // The SQL that readAllowance really runs.
  function queries(): string[] {
    const spy = vi.spyOn(db, "prepare");
    readAllowance(db, NOW);
    const sql = spy.mock.calls.map((call) => call[0]);
    spy.mockRestore();
    return sql;
  }

  test("every query of this file uses the index, without sorting", () => {
    see(reading("five_hour", 99)); // a pause, so that the go-on-anyway query runs too
    const all = queries();
    expect(all.length).toBeGreaterThanOrEqual(4);
    for (const sql of all) {
      const plan = db
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all("allowance_seen", "five_hour")
        .map((row) => String(row.detail))
        .join("; ");
      expect(plan).toContain("USING INDEX events_allowance (type=?");
      expect(plan).not.toContain("TEMP B-TREE");
    }
  });

  test("200,000 other events do not slow it down", () => {
    const types: EventType[] = ["tool_called", "agent_message", "usage_recorded"];
    see(reading("five_hour", 50)); // the oldest event: the worst place for the one wanted
    const insert = db.prepare("INSERT INTO events (timestamp, type, payload) VALUES (?, ?, '{}')");
    inTransaction(db, () => {
      for (let i = 0; i < 200_000; i++) insert.run(at(0), types[i % types.length]!);
    });
    const started = performance.now();
    for (let i = 0; i < 20; i++) readAllowance(db, NOW);
    // With the index this takes a few milliseconds; reading the whole log 20 times takes seconds.
    expect(performance.now() - started).toBeLessThan(250);
    expect(readAllowance(db, NOW).windows).toHaveLength(1);
  });
});
