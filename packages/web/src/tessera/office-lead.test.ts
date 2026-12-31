import { describe, expect, test } from "vitest";
import type { Chat, ChatSummary, Turn } from "./chat.ts";
import {
  answeredIn,
  beginningOf,
  hasAnswer,
  leadWork,
  lyingAt,
  planLines,
  type Asked,
} from "./office-lead.ts";
import type { Card, CardState, Message, Plan, Run } from "./runs.ts";

const card = (id: string, state: CardState, change: Partial<Card> = {}) =>
  ({ id, state, kind: "task", step: 1, title: id, agentLabel: "Codex", ...change }) as Card;
const run = (id: string, tasks: Card[], plan: Partial<Plan> = {}): Run =>
  ({ id, title: `Plan ${id}`, tasks, plan: { status: "approved", ...plan } }) as Run;
const at = (one: Run, chatId: string | null = null) => ({ run: one, chatId });
const chat = (id: string, change: Partial<ChatSummary> = {}) =>
  ({ id, title: `Chat ${id}`, planIds: [], state: "ready", ...change }) as ChatSummary;

describe("what the three at the wall do", () => {
  test("the Lead decides, answers, plans and writes, in this order", () => {
    const question = { kind: "question", from: "Menu", to: "lead", reply: "coming" } as Message;
    const given = { ...question, reply: "given" } as Message;
    const plan = run("p1", [card("Menu\nMake it.", "Working"), card("Prices", "Reviewing", { step: 4 })], {
      messages: [given, { ...question, from: "Menu\nMake it." }],
    });
    const planning = run("p2", [], { status: "planning" });
    const chats = [chat("c1", { state: "answering" }), chat("c2", { state: "answering", archived: true })];
    expect(leadWork([plan, planning], [at(plan)], chats)).toEqual([
      { word: "Decides", text: "Decides if “Prices” is good enough." },
      { word: "Answers a question", text: "Answers a question from “Menu”." },
      { word: "Makes a plan", text: "Works out the steps for “Plan p2”." },
      { word: "Writes to you", text: "Writes you an answer in “Chat c1”." },
    ]);
  });

  test("the Lead has nothing to do while others build and check", () => {
    const plan = run("p", [card("a", "Working"), card("b", "Checking"), card("c", "Reviewing", { step: 3 })]);
    expect(leadWork([plan], [at(plan)], [chat("c")])).toEqual([]);
  });

  test("steps and whole plans lie at the checks and with the reviewer", () => {
    const one = run("p1", [card("a", "Done"), card("b", "Checking"), card("c", "Reviewing", { step: 3 })]);
    const whole = { kind: "final", id: "final" } as const;
    const two = run("p2", [card("d", "Done"), card("f", "Checking", whole)]);
    const three = run("p3", [card("g", "Done"), card("f", "Reviewing", whole)]);
    const plans = [at(one), at(two), at(three)];
    expect(lyingAt("check", plans)).toEqual([
      { key: "p1-2", title: "b", about: "Codex", state: "Checking" },
      { key: null, title: "Plan p2", about: "The whole plan", state: "Checking" },
    ]);
    expect(lyingAt("review", plans).map(({ key, title }) => [key, title])).toEqual([
      ["p1-3", "c"],
      [null, "Plan p3"],
    ]);
  });

  test("one line for each plan", () => {
    const merged = { final: { state: "merged" } } as Partial<Plan>;
    const plans = [
      at(run("p1", [card("a", "Done"), card("b", "Working"), card("c", "Cancelled")]), "c1"),
      at(run("p2", [card("a", "Waiting")], { status: "proposed" })),
      at(run("p3", [card("a", "Done")], merged)),
    ];
    expect(planLines(plans).map(({ title, chatId, text }) => [title, chatId, text])).toEqual([
      ["Plan p1", "c1", "1 of 2 done"],
      ["Plan p2", null, "Not started"],
      ["Plan p3", null, "Finished"],
    ]);
  });
});

describe("a question to the Lead", () => {
  const asked: Asked = { chatId: "c1", text: "Is it ready?", turn: 1 };
  const turn = (text: string, change: Partial<Turn> = {}): Turn => ({
    ...{ text, askedAt: "", answeredAt: null, state: "ready", reason: null, pausedUntil: null },
    answer: { message: `Answer to ${text}`, choices: [], proposal: null },
    ...change,
  });
  const open = (...turns: Turn[]): Chat => ({ id: "c1", template: "web-dev", state: "ready", turns });

  test("the list of chats tells when there is an answer", () => {
    const list = (change: Partial<ChatSummary>) => [chat("c0", { turns: 9 }), chat("c1", change)];
    expect(hasAnswer(asked, list({ turns: 1, state: "ready" }))).toBe(false); // it has not come in yet
    expect(hasAnswer(asked, list({ turns: 2, state: "answering" }))).toBe(false);
    expect(hasAnswer(asked, list({ turns: 2, state: "ready" }))).toBe(true);
    expect(hasAnswer(asked, list({ turns: 2, state: "failed" }))).toBe(true);
    expect(hasAnswer(asked, [])).toBe(false);
  });

  test("shows the answer to this question, not to one before or beside it", () => {
    const [before, other, mine] = [turn("Hello"), turn("From another window"), turn(" Is it ready? ")];
    const answer = answeredIn(open(before, other, mine), asked);
    expect(answer).toEqual({ text: "Answer to Is it ready?", more: null, isProblem: false });
    expect(answeredIn(open(before), asked)).toBeNull();
    expect(
      answeredIn(open(before, turn("Is it ready?", { state: "answering", answer: null })), asked),
    ).toBeNull();
  });

  test("says why there is none, and what waits in the chat", () => {
    const failed = turn("Is it ready?", { state: "failed", reason: "You stopped it.", answer: null });
    expect(answeredIn(open(turn("Hello"), failed), asked)).toMatchObject({
      text: "You stopped it.",
      isProblem: true,
    });
    const base = { message: "m", choices: [], proposal: null };
    const more = (change: Partial<NonNullable<Turn["answer"]>>) =>
      answeredIn(open(turn("Hello"), turn("Is it ready?", { answer: { ...base, ...change } })), asked)?.more;
    expect(more({})).toBeNull();
    expect(more({ choices: ["A", "B"] })).toMatch(/know something/);
    expect(more({ fix: { planId: "p", step: 1, note: "n" } })).toMatch(/corrected/);
    expect(more({ proposal: { summary: [], planId: "p", planProblem: null } })).toMatch(/new plan/);
  });

  test("the beginning of a long answer is plain words and ends at a word", () => {
    expect(
      beginningOf("## Yes\n\n- **Menu** is done, see [the page](http://x)\n- `prices.html` is next"),
    ).toBe("Yes. Menu is done, see the page, prices.html is next");
    expect(beginningOf("Two are\nstill built:\n\n1. The menu\n   page\n2. **Prices.**\n\nThen\nyou.")).toBe(
      "Two are still built: The menu page, Prices. Then you.",
    );
    expect(beginningOf("- One\n- Two\n\nThat is all")).toBe("One, Two. That is all");
    expect(beginningOf("Look:\n```html\n<h1>Menu</h1>\n```\nThat is all.")).toBe("Look: That is all.");
    expect(beginningOf(`See:\n\`\`\`js\n${"x();".repeat(3000)}`)).toBe("See:");
    const long = beginningOf("Every step takes a while. ".repeat(40));
    expect(long.length).toBeLessThanOrEqual(261);
    expect(long).toMatch(/[a-z]…$/);
    expect(beginningOf("x".repeat(900)).length).toBeLessThanOrEqual(261);
  });
});
