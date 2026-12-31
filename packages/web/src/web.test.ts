import { describe, expect, test } from "vitest";
import {
  isEvent,
  mergeEvents,
  parseEventList,
  summarizePayload,
  SUMMARY_LENGTH,
  type AppEvent,
} from "./events.ts";
import {
  canMakePlan,
  nextPollStep,
  NO_ANSWER_TEXT,
  parseBuildTemplates,
  parsePlanView,
  PLAN_GONE_TEXT,
  POLL_LIMIT_MS,
  pollReplyFrom,
  statusText,
  type PlanView,
} from "./plans.ts";
import {
  delayAfterDrop,
  FIRST_DELAY_MS,
  MAX_DELAY_MS,
  nextDelay,
  STABLE_MS,
  withJitter,
} from "./reconnect.ts";
import { createSseParser, MAX_PENDING_CHARS } from "./sse.ts";
import { OLD_LINK_TEXT, tokenFromHash } from "./token.ts";
import { connectionPill } from "./ui/helpers.ts";

const ev = (id: number, payload: Record<string, unknown> = {}): AppEvent => ({
  id,
  timestamp: "2026-01-01T00:00:00.000Z",
  agentId: null,
  taskId: null,
  type: "error",
  payload,
});
const frame = (e: AppEvent) => `data: ${JSON.stringify(e)}\n\n`;

// Feeds the chunks one after another into a fresh parser and returns the ids it found.
function parseAll(...chunks: string[]): number[] {
  const parser = createSseParser();
  return chunks.flatMap((chunk) => parser.push(chunk).events.map((e) => e.id));
}

describe("createSseParser", () => {
  test("parses several events in one chunk", () => {
    expect(parseAll(frame(ev(1)) + frame(ev(2)))).toEqual([1, 2]);
  });

  test("keeps an unfinished event and completes it with the next chunk", () => {
    const text = frame(ev(1));
    const parser = createSseParser();
    expect(parser.push(text.slice(0, 20)).events).toEqual([]);
    expect(parser.push(text.slice(20)).events.map((e) => e.id)).toEqual([1]);
  });

  test("finds the end of a block when the blank line is split across chunks", () => {
    const text = frame(ev(1)) + frame(ev(2));
    const cut = frame(ev(1)).length - 1; // between the two newlines
    expect(parseAll(text.slice(0, cut), text.slice(cut))).toEqual([1, 2]);
  });

  test("a large event in many small chunks arrives once, intact", () => {
    const big = ev(7, { text: "z".repeat(300_000) });
    const text = frame(big);
    const chunks: string[] = [];
    for (let i = 0; i < text.length; i += 1000) chunks.push(text.slice(i, i + 1000));
    const parser = createSseParser();
    const events = chunks.flatMap((chunk) => parser.push(chunk).events);
    expect(events).toEqual([big]);
  });

  test("ignores comments and pings", () => {
    expect(parseAll(`: open\n\n: ping\n\n${frame(ev(3))}`)).toEqual([3]);
  });

  test("skips bad JSON and wrong shapes but keeps going", () => {
    expect(parseAll(`data: {nope\n\ndata: {"id":"x"}\n\n${frame(ev(4))}`)).toEqual([4]);
  });

  test("handles CRLF line endings, also when a CRLF is split across chunks", () => {
    const text = frame(ev(5)).replace(/\n/g, "\r\n") + frame(ev(6)).replace(/\n/g, "\r\n");
    expect(parseAll(text)).toEqual([5, 6]);
    const cr = text.indexOf("\r");
    expect(parseAll(text.slice(0, cr + 1), text.slice(cr + 1))).toEqual([5, 6]);
    const lastCr = frame(ev(5)).length * 2 - 3; // the second \r of the first block's blank line
    expect(parseAll(text.slice(0, lastCr + 1), text.slice(lastCr + 1))).toEqual([5, 6]);
  });

  test("an unfinished block over the cap reports overflow and is thrown away", () => {
    const parser = createSseParser(100);
    expect(parser.push("data: " + "a".repeat(50))).toEqual({ events: [], overflow: false });
    expect(parser.push("a".repeat(60))).toEqual({ events: [], overflow: true });
    // A fresh start after the overflow works again.
    expect(parser.push(frame(ev(8))).events.map((e) => e.id)).toEqual([8]);
    expect(MAX_PENDING_CHARS).toBe(2 * 1024 * 1024);
  });

  test("events finished in the same chunk as an overflow are still returned", () => {
    const parser = createSseParser(100);
    const out = parser.push(frame(ev(9)) + "data: " + "b".repeat(200));
    expect(out.events.map((e) => e.id)).toEqual([9]);
    expect(out.overflow).toBe(true);
  });
});

describe("event checks", () => {
  test("isEvent needs the right types, including agentId and taskId", () => {
    expect(isEvent(ev(1))).toBe(true);
    expect(isEvent({ ...ev(1), agentId: "lead", taskId: "t1" })).toBe(true);
    for (const bad of [
      null,
      "x",
      [],
      { ...ev(1), id: "1" },
      { ...ev(1), id: 1.5 },
      { ...ev(1), agentId: 5 },
      { ...ev(1), taskId: undefined },
      { ...ev(1), payload: null },
      { ...ev(1), payload: [] },
      { ...ev(1), timestamp: 0 },
    ]) {
      expect(isEvent(bad), JSON.stringify(bad)).toBe(false);
    }
  });

  test("parseEventList keeps good events, drops bad ones, and refuses non-lists", () => {
    expect(parseEventList([ev(1), { id: "x" }, null, ev(2)])?.map((e) => e.id)).toEqual([1, 2]);
    expect(parseEventList([])).toEqual([]);
    for (const body of [null, {}, { error: "x" }, "[]", 5]) expect(parseEventList(body)).toBeNull();
  });
});

describe("mergeEvents", () => {
  test("puts newest first, drops duplicates, caps the length", () => {
    const first = mergeEvents([], [ev(1), ev(2)]);
    expect(first.map((e) => e.id)).toEqual([2, 1]);
    const second = mergeEvents(first, [ev(2), ev(3), ev(4)]);
    expect(second.map((e) => e.id)).toEqual([4, 3, 2, 1]);
    expect(mergeEvents(second, [ev(5)], 3).map((e) => e.id)).toEqual([5, 4, 3]);
  });

  test("works out each summary once, when the event arrives, and keeps old objects as they are", () => {
    const first = mergeEvents([], [ev(1, { message: "hello\nthere" })]);
    expect(first[0]?.summary).toBe("hello there");
    const second = mergeEvents(first, [ev(2, { text: "next" })]);
    expect(second[0]?.summary).toBe("next");
    expect(second[1]).toBe(first[0]); // same object: React's memo sees no change for that row
    expect(SUMMARY_LENGTH).toBe(200);
  });
});

describe("summarizePayload", () => {
  test("prefers a text field, else shows JSON, and truncates", () => {
    expect(summarizePayload({ message: "hello\nworld" })).toBe("hello world");
    expect(summarizePayload({ n: 1 })).toBe('{"n":1}');
    expect(summarizePayload({})).toBe("");
    expect(summarizePayload({ message: "a".repeat(500) })).toHaveLength(140);
  });

  test("cuts by code points, never in the middle of an emoji", () => {
    const smile = String.fromCodePoint(0x1f600); // two UTF-16 units
    const out = summarizePayload({ message: smile.repeat(10) }, 5);
    expect(Array.from(out)).toEqual([smile, smile, smile, smile, "…"]);
    expect(out).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/); // no lone high surrogate
  });

  test("hidden characters are made visible", () => {
    expect(summarizePayload({ message: `a${String.fromCodePoint(0x202e)}b` })).toBe("a⟨U+202E⟩b");
  });

  test("only the start of a huge text is looked at, and the cut is marked", () => {
    const out = summarizePayload({ message: "word ".repeat(1_000_000) }, 200);
    expect(Array.from(out)).toHaveLength(200);
    expect(out.endsWith("…")).toBe(true);
    // A huge text that is mostly whitespace still shows that it was cut.
    expect(summarizePayload({ message: "hi" + " ".repeat(5000) + "there" })).toBe("hi…");
  });
});

describe("reconnect waits", () => {
  test("the wait doubles up to the maximum", () => {
    expect(nextDelay(FIRST_DELAY_MS)).toBe(2000);
    expect(nextDelay(8000)).toBe(MAX_DELAY_MS);
    expect(nextDelay(MAX_DELAY_MS)).toBe(MAX_DELAY_MS);
  });

  test("the wait goes back to the first delay only after a stream stayed up 30 s", () => {
    expect(STABLE_MS).toBe(30_000);
    expect(delayAfterDrop(8000, null)).toBe(8000); // never connected
    expect(delayAfterDrop(8000, 50)).toBe(8000); // connected, then dropped at once
    expect(delayAfterDrop(8000, STABLE_MS - 1)).toBe(8000);
    expect(delayAfterDrop(8000, STABLE_MS)).toBe(FIRST_DELAY_MS);
  });

  test("jitter stays within ±20 %", () => {
    expect(withJitter(1000, () => 0)).toBe(800);
    expect(withJitter(1000, () => 0.5)).toBe(1000);
    expect(withJitter(1000, () => 0.999999)).toBe(1200);
    for (let i = 0; i < 100; i++) {
      const wait = withJitter(5000);
      expect(wait).toBeGreaterThanOrEqual(4000);
      expect(wait).toBeLessThanOrEqual(6000);
    }
  });
});

describe("old token", () => {
  test("the header pill tells the user to open the new link", () => {
    expect(connectionPill(true, "rejected")).toEqual({ tone: "rose", label: OLD_LINK_TEXT, pulse: false });
    expect(OLD_LINK_TEXT).toBe(
      "The app was started again, or the link is old: open the new link printed in the terminal.",
    );
  });

  test("a 401 while polling a plan stops at once with that message", () => {
    expect(pollReplyFrom(401, null)).toEqual({ kind: "rejected" });
    expect(nextPollStep({ kind: "rejected" }, 1000)).toEqual({
      kind: "stop",
      plan: null,
      problem: OLD_LINK_TEXT,
    });
  });
});

describe("tokenFromHash", () => {
  test("reads a well-formed token only", () => {
    const token = "A".repeat(43);
    expect(tokenFromHash(`#token=${token}`)).toBe(token);
    expect(tokenFromHash("")).toBeNull();
    expect(tokenFromHash("#token=short")).toBeNull();
    expect(tokenFromHash(`#token=${token}<script>`)).toBeNull();
  });
});

describe("plan helpers", () => {
  const task = {
    id: "t1",
    goal: "g",
    allowed_files: ["a.ts"],
    acceptance_test: "npm test",
    dependencies: [],
    assigned_agent: "claude-sonnet",
    assignment_reason: "r",
  };
  const plan = { id: "p", goal: "g", status: "proposed", tasks: [task], error: null };

  test("parsePlanView accepts a good plan and a failed one", () => {
    expect(parsePlanView(plan)).toEqual(plan);
    const failed = { id: "p", goal: "g", status: "failed", tasks: null, error: "bad json" };
    expect(parsePlanView(failed)).toEqual(failed);
  });

  test("parsePlanView keeps a task's role and still reads older plans without one", () => {
    const withRole = { ...plan, tasks: [{ ...task, role: "frontend" }] };
    expect(parsePlanView(withRole)).toEqual(withRole);
    expect(parsePlanView({ ...plan, tasks: [{ ...task, role: 5 }] })).toBeNull();
  });

  test("parsePlanView rejects wrong shapes and drops unknown fields", () => {
    for (const value of [
      null,
      "x",
      {},
      { ...plan, tasks: "x" },
      { ...plan, tasks: [{ id: "t1" }] },
      { ...plan, error: 5 },
    ]) {
      expect(parsePlanView(value)).toBeNull();
    }
    expect(parsePlanView({ ...plan, extra: "<script>" })).toEqual(plan);
  });

  test("canMakePlan needs text, a free slot and a goal within the limit", () => {
    expect(canMakePlan("hello", "web-dev", false)).toBe(true);
    expect(canMakePlan("", "web-dev", false)).toBe(false);
    expect(canMakePlan("   ", "web-dev", false)).toBe(false);
    expect(canMakePlan("hello", "web-dev", true)).toBe(false);
    expect(canMakePlan("a".repeat(4001), "web-dev", false)).toBe(false);
  });

  test("canMakePlan needs a chosen template", () => {
    expect(canMakePlan("hello", "", false)).toBe(false);
  });

  test("parseBuildTemplates keeps build templates and rejects odd replies", () => {
    const t = (id: string, kind: string) => ({ id, name: id, description: "d", kind, roles: [] });
    expect(parseBuildTemplates([t("web-dev", "build"), t("just-chat", "chat")])).toEqual([
      { id: "web-dev", name: "web-dev", description: "d" },
    ]);
    for (const bad of [null, {}, [null], [{ id: "x" }]]) expect(parseBuildTemplates(bad)).toBeNull();
  });

  test("statusText describes each state", () => {
    expect(statusText(null, false)).toMatch(/Type a goal/);
    expect(statusText(null, true)).toMatch(/Sending/);
    expect(statusText({ ...plan, status: "planning", tasks: null }, false)).toMatch(/studying/);
    expect(statusText(plan, false)).toMatch(/Nothing has been started/);
    expect(statusText({ ...plan, status: "failed", tasks: null }, false)).toMatch(/could not/);
  });
});

describe("plan polling rules", () => {
  const view = (status: string): PlanView => ({ id: "p", goal: "g", status, tasks: null, error: null });
  const minute = 60_000;

  test("pollReplyFrom: 200 with a good plan, 404, anything else", () => {
    expect(pollReplyFrom(200, view("planning"))).toEqual({ kind: "plan", plan: view("planning") });
    expect(pollReplyFrom(404, { error: "not found" })).toEqual({ kind: "gone" });
    for (const status of [403, 500, 502]) expect(pollReplyFrom(status, null)).toEqual({ kind: "error" });
    expect(pollReplyFrom(200, { nope: true })).toEqual({ kind: "error" });
  });

  test("stops as soon as the plan is no longer planning, and keeps the plan", () => {
    for (const status of ["proposed", "failed", "approved", "rejected", "something-new"]) {
      expect(nextPollStep({ kind: "plan", plan: view(status) }, 1000), status).toEqual({
        kind: "stop",
        plan: view(status),
        problem: null,
      });
    }
  });

  test("goes on while planning or after a blip, within 11 minutes", () => {
    expect(nextPollStep({ kind: "plan", plan: view("planning") }, 0)).toEqual({ kind: "again" });
    expect(nextPollStep({ kind: "error" }, 10 * minute)).toEqual({ kind: "again" });
    expect(POLL_LIMIT_MS).toBe(11 * minute);
  });

  test("a 404 stops at once with a message and clears the plan, so a new one can be made", () => {
    const step = nextPollStep({ kind: "gone" }, 1000);
    expect(step).toEqual({ kind: "stop", plan: null, problem: PLAN_GONE_TEXT });
    expect(PLAN_GONE_TEXT).toMatch(/This plan no longer exists/);
    expect(canMakePlan("next goal", "web-dev", false)).toBe(true);
  });

  test("after 11 minutes it stops with 'reload the page', planning or not", () => {
    const expected = { kind: "stop", plan: null, problem: NO_ANSWER_TEXT };
    expect(nextPollStep({ kind: "plan", plan: view("planning") }, POLL_LIMIT_MS)).toEqual(expected);
    expect(nextPollStep({ kind: "error" }, POLL_LIMIT_MS + 1)).toEqual(expected);
    expect(NO_ANSWER_TEXT).toMatch(/No answer from the server; reload the page/);
  });
});
