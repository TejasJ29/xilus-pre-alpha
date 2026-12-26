// How many agents work at the same time, for made-up computers and allowances.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { savedAgentsSetting } from "../storage/agents-at-once.ts";
import { DEFAULT_LIMITS, recordReadings, type AllowanceLimits } from "../storage/allowance.ts";
import { openDatabase, type Database } from "../storage/db.ts";
import { listEvents, saveEvent } from "../storage/events.ts";
import { automaticCount, createAgentCount, type Computer } from "./agent-count.ts";

const GB = 1024 ** 3;
const computer = (total: number, free: number, processors: number): Computer => ({
  totalMemory: total * GB,
  freeMemory: free * GB,
  processors,
});
const allowance = (
  five_hour: number | null,
  seven_day: number | null = null,
  limits: AllowanceLimits = DEFAULT_LIMITS,
) => {
  const about = { rejected: false, resetsAt: "2099-01-01T00:00:00Z", seenAt: "2026-12-25T00:00:00Z" };
  const windows = [
    { window: "five_hour" as const, percent: five_hour, ...about },
    { window: "seven_day" as const, percent: seven_day, ...about },
  ];
  return { windows: windows.filter(({ percent }) => percent !== null), limits };
};
const LOW = allowance(5, 5);
const HUGE = computer(64, 60, 32);

describe("automatic, by the computer", () => {
  it.each([
    [4, 2, 8, 1, "memory"], // too small for even one with room to spare: still one
    [8, 6, 8, 2, "memory"],
    [16, 14, 32, 7, "memory"],
    [16, 14, 8, 4, "processor"],
    [16, 14, 2, 1, "processor"],
    [16, 14, 1, 1, "processor"],
    [16, 6.6, 32, 3, "free_memory"],
    [16, 0.2, 32, 1, "free_memory"],
    [64, 60, 32, 8, "most"],
  ])("%s GB, %s GB free, %s processors: %s (%s)", (total, free, processors, agents, why) => {
    const facts = { computer: computer(total, free, processors), allowance: LOW, working: 0 };
    expect(automaticCount(facts)).toEqual({ agents, why });
  });

  it("does not go up because the agents it allowed are only starting", () => {
    for (let free = 3.5; free < 14; free += 0.1) {
      const at = (working: number, now: number, toGoUp = false) =>
        automaticCount({ computer: computer(64, now, 32), allowance: LOW, working }, toGoUp).agents;
      const first = at(0, free);
      if (first > 5) continue; // then the computer's size is the limit that counts
      expect(at(first, free, true), `${free} GB`).toBeLessThanOrEqual(first + 1);
      expect(at(first, free - first * 0.3, true), `${free} GB, started`).toBe(first);
    }
  });

  it("never goes below those that work because their own tests need memory for a moment", () => {
    const facts = { computer: computer(16, 0.5, 32), allowance: LOW, working: 3 };
    expect(automaticCount(facts)).toEqual({ agents: 3, why: "free_memory" });
  });
});

describe("automatic, by the allowance", () => {
  it.each([
    // The start values pause at 90 and 95.
    [allowance(50), 8],
    [allowance(51), 4],
    [allowance(71), 2],
    [allowance(81), 1],
    [allowance(99), 1], // the user pressed "go on anyway"
    [allowance(10, 83), 8],
    [allowance(10, 84), 4],
    [allowance(10, 90), 2],
    [allowance(10, 93), 1],
    [allowance(null, 20), 8], // Claude can report one window only
    [allowance(51, null, { five_hour: null, seven_day: null }), 8], // no limit: up to 100%
    [allowance(51, null, { five_hour: 60, seven_day: null }), 1],
  ])("%j: %s", (given, agents) => {
    expect(automaticCount({ computer: HUGE, allowance: given, working: 0 }).agents).toBe(agents);
  });

  it("is careful without a reading", () => {
    const facts = { computer: HUGE, allowance: allowance(null), working: 0 };
    expect(automaticCount(facts)).toEqual({ agents: 2, why: "allowance_unknown" });
    expect(automaticCount({ ...facts, computer: computer(4, 3, 4) })).toEqual({ agents: 1, why: "memory" });
  });
});

describe("the count of a running app", () => {
  let db: Database;
  let now: Computer;
  beforeEach(() => {
    db = openDatabase(":memory:");
    now = computer(64, 60, 32);
  });
  afterEach(() => db.close());
  const make = () => createAgentCount(db, { computer: () => now });
  const report = (percent: number) =>
    recordReadings(db, { agentId: "a" }, [
      { window: "five_hour", percent, rejected: false, resetsAt: "2099-01-01T00:00:00Z" },
    ]);

  it("stays where it is while memory goes up and down a little", () => {
    report(1);
    const { look } = make();
    const at = (free: number) => look(((now = computer(64, free, 32)), 0));
    expect([5, 5.6, 6.4, 4.9, 5.6, 6.9, 7.3, 6.5, 6.4].map(at)).toEqual([2, 2, 2, 1, 1, 2, 3, 3, 2]);
  });

  it("does not jump when Claude reports 51 percent and then 49", () => {
    report(51);
    const { look, view } = make();
    expect(look(0)).toBe(4);
    report(49);
    expect(look(0)).toBe(4);
    expect(view(1)).toMatchObject({ now: 4, why: "allowance" });
    report(46);
    expect(look(0)).toBe(8);
  });

  it("says what is chosen, what works and what the computer is big enough for", () => {
    now = computer(16, 14, 8);
    const count = make();
    expect(count.view(0)).toEqual({
      ...{ setting: "auto", now: 2, why: "allowance_unknown", working: 0, fits: 4, most: 8 },
    });
    count.set(7);
    expect(count.look(1)).toBe(7);
    expect(count.view(1)).toEqual({ setting: 7, now: 7, why: "chosen", working: 1, fits: 4, most: 8 });
  });

  it("keeps the choice after a restart, and saves only a change", () => {
    make().set(5);
    const again = make();
    expect(again.look(0)).toBe(5);
    again.set(5);
    expect(listEvents(db, { type: "agents_at_once_set" }).map((e) => e.payload)).toEqual([{ agents: 5 }]);
    again.set("auto");
    expect(make().view(0).setting).toBe("auto");
  });

  it("takes no number outside 1 to 8, and reads a broken one as never chosen", () => {
    for (const wrong of [0, 9, 2.5, -1, Number.NaN]) expect(() => make().set(wrong)).toThrow(/number/);
    expect(savedAgentsSetting(db)).toBeNull();
    for (const agents of [0, 99, "3", null, { a: 1 }]) {
      saveEvent(db, { type: "agents_at_once_set", payload: { agents } });
      expect(savedAgentsSetting(db)).toBeNull();
    }
  });

  it("stays as it was when the computer gives no answer", () => {
    report(1);
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    let fails = true;
    const { look } = createAgentCount(db, {
      computer: () => {
        if (fails) throw new Error("no answer");
        return now;
      },
    });
    expect(look(0)).toBe(1);
    fails = false;
    expect(look(0)).toBe(8);
    fails = true;
    expect(look(0)).toBe(8);
    said.mockRestore();
  });
});
