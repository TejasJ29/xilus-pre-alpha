import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  createAsker,
  inOneWord,
  saidNow,
  sayingOf,
  waitsLine,
  type Activity,
  type Said,
  type Saying,
} from "./office-activity.ts";
import type { Card, CardState, Message, Run } from "./runs.ts";

const NOW = Date.parse("2026-06-10T12:00:00.000Z");
const activity = (kind: string, file?: string, ago = 0): Activity => ({
  taskId: "t1",
  kind,
  ...(file === undefined ? {} : { file }),
  at: new Date(NOW - ago).toISOString(),
});
const run = (messages: Partial<Message>[] = []) => ({ id: "p", plan: { messages } }) as unknown as Run;
const card = (state: CardState = "Working") => ({ id: "t1", state }) as Card;

describe("what somebody at a desk does", () => {
  const says = (one: Activity | undefined, state?: CardState) =>
    sayingOf(run(), card(state), one, NOW)?.text ?? null;

  test("one short plain line for each kind of work", () => {
    expect(says(activity("writes", "menu.html"))).toBe("Writes menu.html");
    expect(says(activity("writes"))).toBe("Writes a file");
    expect(says(activity("reads", "index.html"))).toBe("Reads index.html");
    expect(says(activity("reads"))).toBe("Reads a file");
    expect(says(activity("searches"))).toBe("Runs a search");
    expect(says(activity("looks"))).toBe("Looks for files");
    expect(says(activity("thinks"))).toBe("Thinks");
  });

  test("in a small room one word says it", () => {
    const all = ["Writes menu.html", "Reads a file", "Runs a search", "Looks for files", "Thinks"];
    expect(all.map(inOneWord)).toEqual(["Writes", "Reads", "Searches", "Looks", "Thinks"]);
    expect(inOneWord("Waits for an answer")).toBe("Waits");
  });

  test("nothing is made up", () => {
    expect(says(undefined)).toBeNull();
    expect(says(activity("dances"))).toBeNull();
    // Its step is somewhere else by now, or its sign says it.
    for (const state of ["Starting", "Checking", "Blocked", "Waiting", "Trying again", "Done"] as const) {
      expect(says(activity("writes", "menu.html"), state)).toBeNull();
    }
  });

  test("long after its last tool it thinks", () => {
    const fresh = sayingOf(run(), card(), activity("writes", "menu.html", 2000), NOW);
    expect(fresh).toEqual({ text: "Writes menu.html", until: NOW + 10_000 });
    expect(sayingOf(run(), card(), activity("writes", "menu.html", 2000), fresh!.until)?.text).toBe("Thinks");
  });

  test("who has asked something waits for the answer, until it is there", () => {
    const question = { kind: "question", from: "t1", to: "lead" } as const;
    const text = (one: Partial<Message>) => sayingOf(run([one]), card(), activity("reads"), NOW)?.text;
    expect(text({ ...question, reply: "coming" })).toBe("Waits for an answer");
    expect(text({ ...question, reply: "given" })).toBe("Reads a file");
    expect(text({ ...question, from: "t2", reply: "coming" })).toBe("Reads a file");
  });

  test("its card says whose answer that is", () => {
    const line = (to: string, reply = "coming") => {
      const messages = [{ kind: "question", from: "t1", to, reply } as Message];
      const tasks = [card(), { id: "t2", title: "Prices\nMake prices.html." } as Card];
      return waitsLine({ tasks, plan: { messages } } as unknown as Run, card());
    };
    expect(line("lead")).toBe("Waits for an answer from the Lead.");
    expect(line("t2")).toBe("Waits for an answer from “Prices”.");
    expect(line("gone")).toBe("Waits for an answer from another step.");
    expect(line("lead", "given")).toBeNull();
    expect(waitsLine({ tasks: [], plan: {} } as unknown as Run, card())).toBeNull();
  });
});

describe("a text stays until it can be read", () => {
  const saying = (text: string, until = Infinity): Saying => ({ text, until });
  const look = (before: Map<string, Said>, wanted: [string, Saying | null][], now: number) =>
    saidNow(before, new Map(wanted), now);

  test("the next one waits its turn, and only the newest of them comes", () => {
    const first = look(new Map(), [["a", saying("Reads a")]], 1000);
    expect(first.said.get("a")).toEqual({ text: "Reads a", since: 1000 });
    const early = look(first.said, [["a", saying("Reads b")]], 1400);
    expect(early.said.get("a")).toBe(first.said.get("a"));
    expect(early.again).toBe(2500);
    const late = look(early.said, [["a", saying("Reads c")]], 2500);
    expect(late.said.get("a")).toEqual({ text: "Reads c", since: 2500 });
  });

  test("the same text again is no news", () => {
    const { said } = look(new Map(), [["a", saying("Thinks")]], 1000);
    expect(look(said, [["a", saying("Thinks")]], 9000).said.get("a")).toBe(said.get("a"));
  });

  test("who leaves takes the text along, and who has nothing more to say is quiet after a moment", () => {
    const { said } = look(new Map(), [["a", saying("Thinks")]], 1000);
    expect(look(said, [], 1100).said.size).toBe(0);
    expect(look(said, [["a", null]], 1100).said.get("a")).toBe(said.get("a"));
    expect(look(said, [["a", null]], 2500).said.size).toBe(0);
  });

  test("says when a text changes by itself", () => {
    expect(look(new Map(), [["a", saying("Reads a", 7000)]], 1000).again).toBe(7000);
    expect(look(new Map(), [["a", saying("Thinks")]], 1000).again).toBe(Infinity);
    expect(look(new Map(), [["a", null]], 1000)).toEqual({ said: new Map(), again: Infinity });
  });
});

describe("asking the server", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  test("a busy agent causes one question a second, and the last event is not missed", async () => {
    const ask = vi.fn(async () => {});
    const news = createAsker(ask, () => true);
    for (let at = 0; at < 10_000; at += 50) {
      news();
      await vi.advanceTimersByTimeAsync(50);
    }
    expect(ask.mock.calls.length).toBeGreaterThanOrEqual(9);
    expect(ask.mock.calls.length).toBeLessThanOrEqual(11);
    const { length } = ask.mock.calls;
    news();
    await vi.advanceTimersByTimeAsync(5000);
    expect(ask.mock.calls.length).toBe(length + 1);
  });

  test("the first event is answered soon", async () => {
    const ask = vi.fn(async () => {});
    createAsker(ask, () => true)();
    await vi.advanceTimersByTimeAsync(100);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  test("a slow server is not asked twice at the same time, but again after its answer", async () => {
    let answer = () => {};
    const ask = vi.fn(() => new Promise<void>((resolve) => (answer = resolve)));
    const news = createAsker(ask, () => true);
    news();
    await vi.advanceTimersByTimeAsync(100);
    news();
    await vi.advanceTimersByTimeAsync(8000);
    expect(ask).toHaveBeenCalledTimes(1);
    answer();
    await vi.advanceTimersByTimeAsync(1000);
    expect(ask).toHaveBeenCalledTimes(2);
  });

  test("nobody is asked while nobody sees it", async () => {
    let isSeen = false;
    const ask = vi.fn(async () => {});
    const news = createAsker(ask, () => isSeen);
    news();
    await vi.advanceTimersByTimeAsync(5000);
    isSeen = true;
    news();
    isSeen = false; // the user went to another page before it was asked
    await vi.advanceTimersByTimeAsync(5000);
    expect(ask).not.toHaveBeenCalled();
  });
});
