import { expect, it } from "vitest";
import { buildAnswerPrompt, type TeammateWork } from "./answer-question.ts";

const promptFor = (work: TeammateWork | null) =>
  buildAnswerPrompt({
    ...{ planGoal: "nice", steps: ["a", "b"], asker: { goal: "a" }, question: "Which name?" },
    teammate: work === null ? null : { goal: "b", work },
  });

it("tells a stand-in how far its work is", () => {
  expect(promptFor(null)).toContain("You are the Lead");
  expect(promptFor("finished")).toContain("You did the task below");
  expect(promptFor("not_passed")).toContain("has not passed its checks");
  expect(promptFor("none")).toContain("your folder shows the project without it");
  for (const work of ["not_passed", "none"] as const) expect(promptFor(work)).not.toContain("You did");
});
