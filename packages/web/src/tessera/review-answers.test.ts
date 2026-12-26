import { describe, expect, test } from "vitest";
import { readableDiff, readableDiffCut } from "../../../core/src/run/diff-lines.ts";
import {
  changeWarnings,
  checkedAnswer,
  mainNews,
  planAnswers,
  stepAnswers,
  strangersText,
} from "./review-answers.ts";
import type { CheckResult, FinalView, LiveTask } from "./runs.ts";

const checks = (project: CheckResult, reviewer: CheckResult = "not_run") => ({ project, reviewer });
const live = (change: Partial<LiveTask> = {}): LiveTask => ({
  ...{ id: "a", goal: "Add the cart\nand more", role: null, status: "review", dependencies: [] },
  ...{ waitingFor: [], blockedReason: null, paused: null, review: "waiting_for_approval" },
  ...{ failedReviews: 0, submittedCommit: "c", checkFiles: [], checks: checks("passed", "passed") },
  ...change,
});
const file = (path: string, notFromPlan = false) => ({ path, notFromPlan });
const final = (state: string, change: Partial<FinalView> = {}): FinalView => ({
  ...{ state, branch: "main", candidate: "c", planTip: "c", reason: null, findings: null },
  ...{ mainSince: null, paused: null, checks: checks("passed", "passed") },
  contents: { commits: [], moreCommits: 0, files: [file("a"), file("b")], moreFiles: 3, checkFiles: [] },
  ...change,
});

describe("was it checked?", () => {
  test.each<[CheckResult, CheckResult, RegExp, string]>([
    ["passed", "passed", /^Yes\. .*found nothing wrong/, "good"],
    ["passed", "failed", /^Only in part\. .*found something wrong/, "careful"],
    ["passed", "unclear", /^Only in part\. .*no clear answer/, "careful"],
    ["passed", "stopped", /^Only in part\. .*was stopped/, "careful"],
    ["passed", "not_run", /^Only in part\. .*no second agent/, "careful"],
    ["failed", "not_run", /^No\. .*found a problem/, "careful"],
    ["unclear", "not_run", /^No\. .*could not be run/, "careful"],
    ["stopped", "not_run", /^No\. .*were stopped/, "careful"],
    ["not_run", "not_run", /^No\. .*have not run/, "careful"],
  ])("project %s, reviewer %s", (project, reviewer, text, tone) => {
    expect(checkedAnswer(checks(project, reviewer), false)).toMatchObject({
      ...{ text: expect.stringMatching(text), tone },
    });
  });

  test("never a plain yes when the checks were changed, or when nothing is known", () => {
    expect(checkedAnswer(checks("passed", "passed"), true)).toMatchObject({
      ...{ text: expect.stringMatching(/^Yes, but look closer/), tone: "careful" },
    });
    expect(checkedAnswer(undefined, false).text).toMatch(/does not know/);
  });
});

test("one step: three answers, and the project is not touched yet", () => {
  const [made, checked, yes] = stepAnswers(live(), 1);
  expect(made?.text).toBe("The step “Add the cart”. The agent changed 1 file.");
  expect(checked?.tone).toBe("good");
  expect(yes?.text).toMatch(/Your project stays as it is/);
  expect(stepAnswers(live({ checkFiles: ["package.json"] }), 2)[1]?.tone).toBe("careful");
});

describe("what the user must hear about a change without opening the details", () => {
  // Made by the server's own code, so that the two cannot drift apart.
  const added = (...lines: string[]) =>
    ["diff --git a/a.js b/a.js", "@@ -0,0 +1 @@ f()", ...lines.map((line) => `+${line}`)].join("\n");
  const warningsOf = (diff: string, max = 10_000) => {
    const whole = readableDiff(diff, max);
    return changeWarnings(
      typeof whole === "string" ? { text: whole, cutFiles: 0 } : readableDiffCut(diff, max),
    );
  };

  test("nothing for an ordinary change, also with another alphabet or an emoji", () => {
    expect(warningsOf(added("const a = 1;", "\tприве́т ❤️ <b>"))).toEqual([]);
  });

  test("hidden characters: what they can do, and how they are marked", () => {
    const [text, ...more] = warningsOf(added("if (user\u202e\u2066 admin) {}", "x\u200b"));
    expect(text).toMatch(/characters that a screen does not show/);
    expect(text).toContain("<U+202E>, <U+2066>, <U+200B>");
    expect(more).toEqual([]);
  });

  test("not for hidden characters that this change takes out, or that were there before", () => {
    const diff = ["diff --git a/a b/a", "@@ -1,2 +1 @@ x\u200b", " old\u200b", "-gone\u200b", "+new"].join(
      "\n",
    );
    expect(warningsOf(diff)).toEqual([]);
  });

  // The Lead's rule (core ask-for-decision.ts) uses the same marks, so both say the same.
  test("not for the byte order mark that many Windows programs write at the start of a file", () => {
    const diff = ["diff --git a/a b/a", "@@ -0,0 +1,2 @@", "+\ufefffirst", "+second"].join("\n");
    expect(warningsOf(diff)).toEqual([]);
    expect(warningsOf(diff.replace("+second", "+\ufeffsecond"))).toHaveLength(1);
  });

  test("a hidden character in the name of a file", () => {
    const change = { text: "(no marks)", cutFiles: 0, files: ["src/a<U+202E>.js"] };
    expect(changeWarnings(change)).toHaveLength(1);
  });

  test("lines that are no text, and a change that is cut off", () => {
    expect(warningsOf(added("\0".repeat(20)))).toEqual([expect.stringMatching(/not text/)]);
    const long = Array.from({ length: 900 }, (_, i) => `line ${i}`);
    expect(warningsOf(added(...long), 2000)).toEqual([
      "This change is too long to show whole. Something is missing from 1 file.",
    ]);
  });

  test("the answer is no plain yes then", () => {
    const warned = stepAnswers(live(), 1, true)[1];
    expect(warned).toMatchObject({ text: expect.stringMatching(/^Yes, but look closer/), tone: "careful" });
    expect(checkedAnswer(checks("failed"), false, true).text).toMatch(/^No\./);
  });
});

describe("the whole plan", () => {
  const plan = { goal: "A shop", liveTasks: [live({ status: "done" }), live({ status: "cancelled" })] };
  const answers = (view: FinalView) => planAnswers(plan, view, false).map(({ text }) => text);

  test("before the final OK", () => {
    const [made, checked, yes] = answers(final("waiting_for_ok"));
    expect(made).toBe("A shop. 1 finished step, 5 changed files.");
    expect(checked).toMatch(/^Yes/);
    expect(yes).toMatch(/into your project on this computer \(main\)\. Nothing is put online/);
    expect(answers(final("waiting_for_ok", { contents: null }))[0]).toBe("A shop. 1 finished step.");
  });

  test("after a failed check it says what to press; afterwards there is nothing to say yes to", () => {
    expect(answers(final("failed", { findings: "x" }))[2]).toMatch(/Press Fix these problems/);
    expect(answers(final("failed"))[2]).toMatch(/Press Ask for a change/);
    expect(answers(final("merged"))).toHaveLength(2);
  });

  test("what is new in main since the plan began is said, with the number of changes from elsewhere", () => {
    const news = (since: Partial<NonNullable<FinalView["mainSince"]>>) =>
      mainNews(final("waiting_for_ok", { mainSince: { commits: [], moreCommits: 0, ...since } }));
    const commit = { commit: "c", subject: "s" };
    expect(mainNews(final("waiting_for_ok"))).toBeNull();
    expect(news({})).toBeNull();
    expect(news({ commits: [commit], moreCommits: 2 })).toBe(
      "New in main since this plan began: 3 changes. They are listed under Technical details.",
    );
    expect(news({ commits: [commit], commitsNotByApp: 1 })).toBe(
      "New in main since this plan began: 1 change, 1 not brought in by this app. It is listed under Technical details.",
    );
    expect(news({ isRewritten: true })).toMatch(
      /^The history of main was rewritten since this plan began\.$/,
    );
  });

  test("work that is not from this plan is said", () => {
    expect(strangersText(final("waiting_for_ok"))).toBeNull();
    expect(strangersText({ contents: null })).toBeNull();
    const contents = { ...final("x").contents!, files: [file("a", true)] };
    expect(strangersText({ contents })).toMatch(/not made by this plan/);
    const cutOff = { ...final("x").contents!, commitsNotFromPlan: 1 }; // the list ends before it
    expect(strangersText({ contents: cutOff })).toMatch(/not made by this plan/);
  });
});
