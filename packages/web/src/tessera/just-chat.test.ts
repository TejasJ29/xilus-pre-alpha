import { describe, expect, test } from "vitest";
import { announcement } from "./chat.ts";
import { failureText, joinDrafts, notSentText, talkItems, type TalkTurn } from "./just-chat.ts";

const turn = (change: Partial<TalkTurn> = {}): TalkTurn => ({
  ...{ text: "hello", answer: "hi", state: "ready", reason: null, pausedUntil: null },
  ...change,
});
const failed = (reason: string | null, pausedUntil: string | null = null) =>
  turn({ answer: null, state: "failed", reason, pausedUntil });
const items = (...turns: TalkTurn[]) => talkItems({ id: "c", state: "ready", turns });

describe("a chat that only talks", () => {
  test("texts and answers, in order", () => {
    expect(items(turn(), turn({ answer: null, state: "answering" }))).toEqual([
      { kind: "user", key: "0-user", text: "hello", files: [] },
      { kind: "lead", key: "0-answer", text: "hi", choices: [] },
      { kind: "user", key: "1-user", text: "hello", files: [] },
      { kind: "answering", key: "1-answering" },
    ]);
  });

  test("only the last failed one can be sent again", () => {
    const again = items(failed("x"), turn(), failed("x")).flatMap((item) =>
      item.kind === "problem" ? [item.buttons.map(({ op }) => op)] : [],
    );
    expect(again).toEqual([[], ["resend"]]);
  });

  test("a screen reader hears who speaks", () => {
    expect(announcement(items(turn()), "AI")).toBe("AI: hi");
    expect(announcement(items(turn({ answer: null, state: "answering" })), "AI")).toBe("The AI is thinking.");
  });
});

test("why there is no answer, without words of the code", () => {
  expect(failureText(failed("stopped by the user"))).toBe("You stopped this answer.");
  expect(failureText(failed("no answer was saved: the run was cut off"))).toMatch(/app was closed/);
  expect(failureText(failed("Codex is switched off, so nothing is sent to its company"))).toMatch(
    /Switch it on/,
  );
  expect(failureText(failed("the answer took too long"))).toMatch(/took too long/);
  for (const reason of [
    "the run had tools",
    "the run did not report how it started",
    "the run used a tool",
  ]) {
    expect(failureText(failed(reason))).toMatch(/thrown away/);
  }
  for (const reason of ["the agent did not finish cleanly", null]) {
    expect(failureText(failed(reason))).toMatch(/^No answer came back/);
  }
  const paused = "Paused at 90% until 2026-01-01T10:00:00.000Z";
  expect(failureText(failed(paused, "2026-01-01T10:00:00.000Z"))).toMatch(/^Paused at 90%/);
});

test("why a text was not sent", () => {
  const said = (status: number, error: string) => notSentText({ status, error });
  expect(said(0, "x")).toMatch(/may still have worked/);
  expect(said(409, "the chat is still answering")).toMatch(/press Stop/);
  expect(said(409, "2 chat answers are already running")).toMatch(/other chats are being answered/);
  expect(said(404, "not found")).toMatch(/Start a new one/);
  expect(said(409, "Paused at 90%")).toBe("Not sent: Paused at 90%");
});

test("text from the first page is added, and nothing typed is lost", () => {
  expect(joinDrafts("", " new ")).toBe("new");
  expect(joinDrafts("old\n", "new")).toBe("old\n\nnew");
  expect(joinDrafts("old", "  ")).toBe("old");
});
