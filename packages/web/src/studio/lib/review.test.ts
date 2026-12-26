import { describe, expect, test } from "vitest";
import {
  carefulAnswer,
  changedText,
  checkLines,
  diffFiles,
  foundBy,
  isCurrentFinal,
  isCurrentStep,
  splitMarks,
  strangersIn,
} from "./review.ts";
import type { Checks } from "./server-extras.ts";
import { aFinal, aTask } from "./test-plans.ts";

const checks = (changes: Partial<Checks>): Checks => ({
  ...{ project: "passed", reviewer: "passed", from: null, findings: null },
  ...changes,
});

describe("was it checked?", () => {
  const tones = (...args: Parameters<typeof checkLines>) => checkLines(...args).map(({ tone }) => tone);
  test("says what each check answered", () => {
    expect(tones(checks({}), true)).toEqual(["good", "good"]);
    expect(tones(checks({ project: "failed", reviewer: "not_run" }), false)).toEqual(["bad", "open"]);
  });
  test("an unclear answer is neither a pass nor a failure", () => {
    expect(checkLines(checks({ reviewer: "unclear" }), false)[1]).toMatchObject({
      text: "gave no usable answer",
      tone: "open",
    });
  });
  test("an older server says nothing, so only a pass that the server vouches for is shown", () => {
    expect(tones(null, true)).toEqual(["good", "good"]);
    expect(checkLines(null, false)).toEqual([]);
  });
});

describe("two passes are no plain yes when there is a doubt", () => {
  const passed = checkLines(checks({}), true);
  test("nothing to add without one", () => {
    expect(carefulAnswer(passed, { changedChecks: false })).toBeNull();
    expect(carefulAnswer(passed, { changedChecks: false, hasWarning: false })).toBeNull();
  });
  test("a warning above, or changed checks", () => {
    const warned = carefulAnswer(passed, { changedChecks: false, hasWarning: true });
    expect(warned).toMatch(/^Yes, but look closer\. .*the warning above/);
    expect(carefulAnswer(passed, { changedChecks: true })).toMatch(/^Yes, but .*checks themselves/);
    // An older server says nothing about the checks, and Studio takes that as passed.
    expect(carefulAnswer(checkLines(null, true), { changedChecks: true })).not.toBeNull();
  });
  test("a check that did not pass is said as it is", () => {
    const doubt = { changedChecks: true, hasWarning: true };
    expect(carefulAnswer(checkLines(checks({ reviewer: "unclear" }), false), doubt)).toBeNull();
    expect(carefulAnswer([], doubt)).toBeNull();
  });
});

test("findings that were held back are still announced", () => {
  expect(foundBy(checks({}))).toBeNull();
  expect(foundBy(checks({ from: "checks" }))).toEqual({ title: "What the checks found", text: null });
  expect(foundBy(checks({ from: "reviewer", findings: "x" }))?.title).toBe("What the reviewer found");
  expect(foundBy(null, "old findings")?.text).toBe("old findings");
});

describe("the difference", () => {
  const text = [
    "diff --git a/new.html b/new.html",
    "new file mode 100644",
    "--- /dev/null",
    "+++ b/new.html",
    "@@ -0,0 +1,2 @@",
    "+<h1>",
    "+++ b/fake.txt",
    "diff --git a/a b/x.css b/a b/x.css",
    "--- a/a b/x.css",
    "+++ b/a b/x.css",
    "@@ -1,2 +1,2 @@",
    " body",
    "--- old",
    "+new",
    "@@ -9 +9 @@",
    "\\ (3 more lines of this file, not shown)",
  ].join("\n");
  const [first, second] = diffFiles(text);
  test("file by file, also with spaces in the name", () => {
    expect(first).toMatchObject({ path: "new.html", added: 2, isNew: true });
    expect(second).toMatchObject({ path: "a b/x.css", added: 1, removed: 1, isNew: false });
    expect(changedText(first!)).toBe("new, 2 lines");
    expect(changedText(second!)).toBe("1 added, 1 removed, and more that is not shown");
  });
  test("a line of a file that looks like git's own is still shown", () => {
    expect(first?.lines.map((line) => line.text)).toEqual(["<h1>", "++ b/fake.txt"]);
    expect(second?.lines.map(({ kind }) => kind)).toEqual(["same", "removed", "added", "place", "note"]);
  });
  test("a file that a warning is about is opened, also among many", () => {
    const needsLook = (...lines: string[]) =>
      diffFiles(["diff --git a/x.js b/x.js", "@@ -1 +1 @@", ...lines].join("\n"))[0]?.needsLook;
    expect(needsLook("+const a = 1;", "\\ No newline at end of file")).toBe(false);
    expect(needsLook("+if (user<U+202E> admin) {}")).toBe(true);
    expect(needsLook(" <U+202E>", "-<U+202E>")).toBe(false); // nothing that this change brings in
    expect(needsLook("\\ (4 added lines that are not text, not shown)")).toBe(true);
    expect(needsLook("\\ (90 more lines of this file, not shown)")).toBe(true);
    expect(splitMarks("a<U+202E>b")).toEqual(["a", "<U+202E>", "b"]);
  });
  test("other text is no file", () => {
    expect(diffFiles("(no difference)")).toEqual([]);
  });
});

test("a decision is only about what the user is looking at", () => {
  const difference = { commit: "c1", text: "", cutFiles: 0 };
  const waiting = { status: "review", review: "waiting_for_approval" };
  expect(isCurrentStep(aTask("a", { ...waiting, submittedCommit: "c1" }), difference)).toBe(true);
  expect(isCurrentStep(aTask("a", { ...waiting, submittedCommit: "c2" }), difference)).toBe(false);
  expect(isCurrentStep(aTask("a", { status: "done" }), difference)).toBe(false);
  const seen = aFinal("waiting_for_ok", { candidate: "x" });
  expect(isCurrentFinal(aFinal("waiting_for_ok", { candidate: "x" }), seen)).toBe(true);
  expect(isCurrentFinal(aFinal("waiting_for_ok", { candidate: "y" }), seen)).toBe(false);
  expect(isCurrentFinal(null, seen)).toBe(false);
});

test("work that is not from this plan is named, or at least counted", () => {
  const contents = {
    commits: [{ commit: "c1", subject: "By hand", notFromPlan: true }],
    files: [
      { path: "a.ts", notFromPlan: false },
      { path: "b.ts", notFromPlan: true },
    ],
    ...{ moreCommits: 0, moreFiles: 40, checkFiles: [], commitsNotFromPlan: 1, filesNotFromPlan: 3 },
  };
  expect(strangersIn(contents)).toEqual({ names: ["By hand", "b.ts"], more: 2 });
  const clean = { ...contents, commits: [], files: [], commitsNotFromPlan: 0, filesNotFromPlan: 0 };
  expect(strangersIn(clean)).toBeNull();
  // The lists were cut off before the ones in question.
  expect(strangersIn({ ...clean, filesNotFromPlan: 2 })).toEqual({ names: [], more: 2 });
  expect(strangersIn(null)).toBeNull();
});
