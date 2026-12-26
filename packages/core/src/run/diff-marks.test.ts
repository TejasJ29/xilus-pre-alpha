import { expect, it } from "vitest";
import { marksBroughtIn } from "./diff-marks.ts";

const diff = (hunk: string, ...lines: string[]) =>
  ["diff --git a/x b/x", "--- a/x", "+++ b/x", hunk, ...lines].join("\n");

it.each([
  ["a new line", diff("@@ -4,2 +4,3 @@", " a", "+b<U+202E>", "+c<U+200B><U+202E>"), ["<U+202E>", "<U+200B>"]],
  ["lines that were there, or go away", diff("@@ -4,2 +4,1 @@ f<U+202E>", " a<U+202E>", "-b<U+200B>"), []],
  ["the start of a new file", diff("@@ -0,0 +1,2 @@", "+<U+FEFF>a", "+b"), []],
  ["the start of a file with one line", diff("@@ -0,0 +1 @@", "+<U+FEFF>a"), []],
  [
    "a new first line in place of the old one",
    diff("@@ -1 +1 @@", "-a", "\\ No newline at end of file", "+<U+FEFF>b"),
    [],
  ],
  ["two at the start", diff("@@ -0,0 +1 @@", "+<U+FEFF><U+FEFF>a"), ["<U+FEFF>"]],
  ["the start, and something else in that line", diff("@@ -0,0 +1 @@", "+<U+FEFF>a<U+202E>"), ["<U+202E>"]],
  ["the second line", diff("@@ -0,0 +1,2 @@", "+a", "+<U+FEFF>b"), ["<U+FEFF>"]],
  ["behind a first line that stays", diff("@@ -1,1 +1,2 @@", " a", "+<U+FEFF>b"), ["<U+FEFF>"]],
  ["the first line of a later part", diff("@@ -9,0 +10,1 @@", "+<U+FEFF>b"), ["<U+FEFF>"]],
])("hidden characters in %s", (_, text, marks) => {
  expect(marksBroughtIn(text)).toEqual(marks);
});
