import { describe, expect, test } from "vitest";
import type { ChatSummary } from "./chat.ts";
import { callOf, knownFrom, newsOf, newsSince, titleOf, type News } from "./news.ts";
import type { Card, Run } from "./runs.ts";

const BEFORE = "2026-12-28T08:00:00.000Z";
const OPENED = "2026-12-28T09:00:00.000Z";
const LATER = "2026-12-28T10:00:00.000Z";

const card = (id: string, state: Card["state"], kind: Card["kind"] = "task") =>
  ({ id, state, kind, title: `Step ${id}` }) as Card;
const run = (id: string, tasks: Card[], change: object = {}) =>
  ({ id, title: "Snake game", tasks, plan: { status: "approved", createdAt: BEFORE, ...change } }) as Run;
const chat = (id: string, change: Partial<ChatSummary> = {}): ChatSummary => ({
  ...{ id, title: "A game", template: "web-app", createdAt: BEFORE, planIds: [], state: "ready", turns: 1 },
  ...change,
});

describe("what is news", () => {
  test("a step that waits or is stuck, not one that works", () => {
    const tasks = [card("a", "Working"), card("b", "Blocked"), card("c", "Waiting for approval")];
    expect(newsOf([run("r", tasks)], []).map(({ taskId }) => taskId)).toEqual(["b", "c"]);
  });

  test("not what was there when the page was opened, but what comes after", () => {
    const known = knownFrom([run("r", [card("a", "Working"), card("b", "Blocked")])], []);
    const now = newsOf([run("r", [card("a", "Blocked"), card("b", "Blocked")])], []);
    expect(newsSince(known, now, OPENED).map(({ taskId }) => taskId)).toEqual(["a"]);
  });

  test("an old plan that was only loaded now is no news, a new one is", () => {
    const known = knownFrom([], []);
    const stuck = [card("a", "Blocked")];
    expect(newsSince(known, newsOf([run("r", stuck)], []), OPENED)).toEqual([]);
    expect(newsSince(known, newsOf([run("r", stuck, { createdAt: LATER })], []), OPENED)).toHaveLength(1);
  });

  test("an answer is news once, and says less than the plan that came with it", () => {
    const known = knownFrom([], [chat("c", { state: "answering" })]);
    expect(newsSince(known, newsOf([], [chat("c")]), OPENED)).toMatchObject([
      { chatId: "c", text: "The Lead has answered." },
    ]);
    expect(newsSince(knownFrom([], [chat("c")]), newsOf([], [chat("c")]), OPENED)).toEqual([]);

    const plan = run("r", [card("lead", "Waiting for approval", "lead")], {
      createdAt: LATER,
      status: "ready",
    });
    const both = newsSince(known, newsOf([plan], [chat("c", { planIds: ["r"] })]), OPENED);
    expect(both).toMatchObject([{ chatId: "c", runId: "r", taskId: "lead" }]);
  });

  test("an older version of a plan calls nobody", () => {
    const old = run("r1", [card("lead", "Waiting for approval", "lead")], { status: "ready" });
    const chats = [chat("c", { planIds: ["r1", "r2"], state: "answering" })];
    expect(newsOf([old], chats)).toEqual([]);
  });

  test("a chat that was put away calls nobody", () => {
    const stuck = run("r", [card("a", "Blocked")]);
    expect(newsOf([stuck], [chat("c", { planIds: ["r"], archived: true, state: "answering" })])).toEqual([]);
  });

  test("a server that does not say how the answer is", () => {
    expect(newsOf([], [chat("c", { state: undefined })])).toEqual([]);
  });
});

describe("how it is said", () => {
  const one = (title: string, text: string) => ({ title, text }) as News;

  test("one, several of one work, several of different work", () => {
    expect(callOf([])).toBeNull();
    expect(callOf([one("Game", "a")])).toEqual({ title: "Game", body: "a" });
    expect(callOf([one("Game", "a"), one("Game", "b")])).toEqual({ title: "Game", body: "a\nb" });
    expect(callOf([one("Game", "a"), one("Shop", "b")])).toEqual({
      title: "2 things are waiting for you",
      body: "Game: a\nShop: b",
    });
  });

  test("the name of the tab counts", () => {
    expect([titleOf(0), titleOf(2)]).toEqual(["Tessera", "(2) Tessera"]);
  });
});
