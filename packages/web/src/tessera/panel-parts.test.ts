import { expect, test } from "vitest";
// @ts-expect-error: a plain JavaScript drawing file
import { fold } from "./panel-parts.js";

const isOpen = (html: string) => /<details [^>]*\bopen\b/.test(html);
const idOf = (html: string) => /data-fold="([^"]*)"/.exec(html)![1]!;

test("a part is closed at first, and stays as the user left it", () => {
  const first = fold({}, "technical", "Details", "body");
  expect(isOpen(first)).toBe(false);
  expect(isOpen(fold({ folds: new Map([[idOf(first), true]]) }, "technical", "Details", "body"))).toBe(true);
});

test("a part that was closed before there was a warning opens for the warning, and can be closed again", () => {
  const folds = new Map([[idOf(fold({}, "technical", "Details", "body")), false]]);
  const warned = fold({ folds }, "technical", "Details", "body", true);
  expect(isOpen(warned)).toBe(true);
  folds.set(idOf(warned), false);
  expect(isOpen(fold({ folds }, "technical", "Details", "body", true))).toBe(false);
});
