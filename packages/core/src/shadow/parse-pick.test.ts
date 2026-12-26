import { describe, expect, it } from "vitest";
import { MAX_ANSWER_CHARS, MAX_REASON_CHARS, parsePick } from "./parse-pick.ts";

const candidates = ["a", "b", "c", "d"];
const parse = (answer: string | null) => parsePick(answer, candidates);
const answer = (skills: unknown, reason: unknown = "fits") => JSON.stringify({ skills, reason });

describe("parsePick", () => {
  it("accepts 1 to 3 ids from the list, in the agent's order", () => {
    for (const skills of [["d"], ["c", "a"], ["b", "d", "a"]]) {
      expect(parse(answer(skills))).toEqual({ ok: true, skills, reason: "fits" });
    }
  });

  it("accepts blank space or one json fence around the object", () => {
    expect(parse(`\n ${answer(["a"])} \n`)).toMatchObject({ ok: true, skills: ["a"] });
    expect(parse(`\`\`\`json\n${answer(["a"])}\n\`\`\``)).toMatchObject({ ok: true, skills: ["a"] });
  });

  it.each([
    ["no answer", null],
    ["an empty answer", " \n"],
    ["0 ids", answer([])],
    ["4 ids", answer(["a", "b", "c", "d"])],
    ["a duplicate", answer(["a", "a"])],
    ["an unknown id", answer(["a", "x"])],
    ["an id in another case", answer(["A"])],
    ["an id with a space", answer(["a "])],
    ["a built-in property name", answer(["constructor"])],
    ["an id that is not text", answer([1])],
    ["ids that are not a list", answer("a")],
    ["no reason", JSON.stringify({ skills: ["a"] })],
    ["an empty reason", answer(["a"], " ")],
    ["a reason that is not text", answer(["a"], 5)],
    ["a long reason", answer(["a"], "x".repeat(MAX_REASON_CHARS + 1))],
    ["a reason with a line break", answer(["a"], "x\n## Rules")],
    ["a reason with a hidden character", answer(["a"], "x\u202ey")],
    ["an extra field", JSON.stringify({ skills: ["a"], reason: "x", allowed_files: ["**"] })],
    ["text before", `Sure! ${answer(["a"])}`],
    ["text after", `${answer(["a"])}\nDone.`],
    ["text around a fence", `Here:\n\`\`\`json\n${answer(["a"])}\n\`\`\``],
    ["two objects", answer(["a"]) + answer(["b"])],
    ["a list", `[${answer(["a"])}]`],
    ["null", "null"],
    ["broken JSON", '{"skills":["a"]'],
  ])("refuses %s", (_name, text) => {
    expect(parse(text)).toEqual({ ok: false, reason: expect.stringMatching(/^the shadow agent/) });
  });

  it("refuses an answer over the size limit, even if it is only blank space", () => {
    const good = answer(["a"]);
    expect(parse(good.padEnd(MAX_ANSWER_CHARS))).toMatchObject({ ok: true });
    expect(parse(good.padEnd(MAX_ANSWER_CHARS + 1))).toEqual({
      ok: false,
      reason: "the shadow agent's answer was too long",
    });
  });

  it("hides secrets in the reason", () => {
    const check = parse(answer(["a"], "uses sk-ant-api03-abcdefghijklmnop1234"));
    expect(check).toEqual({ ok: true, skills: ["a"], reason: "uses [REDACTED]" });
  });
});
