import { describe, expect, it } from "vitest";
import { readDecision } from "./lead-decision.ts";
import { readAnswer } from "./answer-question.ts";
import { findNotes, findQuestion, MAX_MESSAGE_CHARS, MAX_NOTES } from "./read-messages.ts";

describe("findQuestion", () => {
  it("reads who it is for, over several lines", () => {
    expect(findQuestion("\nQUESTION TO STEP 2: Which\nname?")).toEqual({ step: 2, text: "Which\nname?" });
    expect(findQuestion("**QUESTION TO LEAD:** Why?")).toEqual({ step: null, text: "Why?" });
  });
  it("takes nothing else for one", () => {
    for (const text of ["", "Done.\nQUESTION TO LEAD: Why?", "QUESTION TO LEAD:", "QUESTION TO MAIN: x"]) {
      expect(findQuestion(text)).toBeNull();
    }
  });
  it("cuts it, and takes hidden characters out", () => {
    const found = findQuestion(`QUESTION TO LEAD: a\u200bb ${"x".repeat(5000)}`)!;
    expect(found.text.startsWith("ab ")).toBe(true);
    expect(found.text.length).toBeLessThan(MAX_MESSAGE_CHARS + 50);
  });
});

describe("the text of a message", () => {
  const TEXT = "may I use `src/**/*.ts`, **bold** and `2**3`?";
  it("stays as it was written, whatever is bold around the keyword", () => {
    for (const to of ["QUESTION TO LEAD:", "**QUESTION TO LEAD:**", "**QUESTION TO LEAD**:"]) {
      expect(findQuestion(`${to} ${TEXT}`)?.text, to).toBe(TEXT);
    }
    expect(findQuestion("QUESTION TO LEAD:**/*.ts or **/*.js?")?.text).toBe("**/*.ts or **/*.js?");
    expect(findNotes(`  **NOTE TO STEP 2:** ${TEXT}`)).toEqual([{ step: 2, text: TEXT }]);
  });
  it("has no lonely end of a bold line", () => {
    expect(findQuestion("**QUESTION TO LEAD: 2**3 or 8?**")?.text).toBe("2**3 or 8?");
    expect(findNotes("**NOTE TO TEAM: Use blue.**\nAlways.")[0]?.text).toBe("Use blue.\nAlways.");
  });
});

it("takes no message from an answer that only quotes the keyword", () => {
  const quotes = [
    "I left out the line `NOTE TO TEAM:` because nobody needs it.",
    "> NOTE TO TEAM: x",
    '"NOTE TO TEAM: x"',
    "`NOTE TO TEAM: x`",
    "The guide now says:\n```md\nNOTE TO TEAM: x\n```\nDone.",
    "The guide now says:\n~~~~\n~~~\n**NOTE TO TEAM:** x\n~~~~\nDone.",
    "The guide now says:\n\n    NOTE TO TEAM: x\n\tNOTE TO TEAM: x\n",
    "NO**TE TO TE**AM: x",
  ];
  for (const text of quotes) expect(findNotes(text), text).toEqual([]);
  for (const text of ['"QUESTION TO LEAD: x"', "> QUESTION TO LEAD: x", "QUESTION **TO** LEAD: x"]) {
    expect(findQuestion(text), text).toBeNull();
  }
  // Code inside a note belongs to it, and what comes after the code is read again.
  expect(findNotes("NOTE TO TEAM: use\n```\nNOTE TO STEP 1: x\n```\nNOTE TO STEP 3: c")).toEqual([
    { step: null, text: "use\n```\nNOTE TO STEP 1: x\n```" },
    { step: 3, text: "c" },
  ]);
  expect(findNotes("```code``` works.\nNOTE TO TEAM: x")).toHaveLength(1);
});

it("finds notes at the end of an answer, and not too many", () => {
  expect(findNotes("All done.\nNOTE TO TEAM: a\nb\nNOTE TO STEP 3: c")).toEqual([
    { step: null, text: "a\nb" },
    { step: 3, text: "c" },
  ]);
  expect(findNotes("NOTE TO TEAM: x\n".repeat(9))).toHaveLength(MAX_NOTES);
  expect(findNotes("I left a NOTE TO TEAM: no")).toEqual([]);
});

it("reads a decision only from a first line that is exact", () => {
  expect(readDecision("**APPROVE**\nGood.")).toEqual({ decision: "approve", text: "Good." });
  expect(readDecision("ASK USER")?.decision).toBe("ask");
  expect(readDecision("CHANGE\nFix it")).toEqual({ decision: "change", text: "Fix it" });
  for (const text of [null, "", "CHANGE", "approve", "APPROVE it", "Sure.\nAPPROVE"]) {
    expect(readDecision(text)).toBeNull();
  }
});

describe("what agents write to each other", () => {
  const WISH = "Password: at least 8 characters, and STORAGE_KEY = 'todos-v1'";
  const all = (text: string) => [
    findQuestion(`QUESTION TO LEAD: ${text}`)?.text,
    findNotes(`NOTE TO TEAM: ${text}`)[0]?.text,
    readAnswer(text),
    readDecision(`CHANGE\n${text}`)?.text,
  ];

  it("keeps a wish about passwords word for word", () => {
    expect(all(WISH)).toEqual([WISH, WISH, WISH, WISH]);
  });
  it("hides a real key, also one that a hidden character splits", () => {
    const [start, end] = ["hunter2", "secret"]; // not in one piece, or the secret scan finds it here
    for (const text of [`TOKEN=${start}${end}`, `TOK\u200bEN=${start}\u200b${end}`]) {
      for (const said of all(text)) expect(said).toBe("TOKEN=[REDACTED]");
    }
  });
  it("hides a password however it is written, and also where the text is cut", () => {
    const filler = "x".repeat(MAX_MESSAGE_CHARS - 20);
    const key = ["ghp", "a1B2".repeat(9)].join("_");
    const texts = [
      ...["password: hunter2", "password=hunter2", "**Password:** hunter2", "The password is hunter2."],
      ...["postgres://admin:hunter2@db/app", `Use this:\npassword: "hunter2"`, `${filler} password: hunter2`],
      ...[`${filler} ${key}`, `${filler} ${["-----BEGIN", "PRIVATE KEY-----"].join(" ")}\nhunter2`],
    ];
    for (const text of texts) {
      for (const said of all(text)) expect(said, text).not.toMatch(/hunt|ghp_|BEGIN/);
    }
  });
});
