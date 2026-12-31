import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const FILES = [
  "tessera.css",
  "light.css",
  "parts.css",
  "canvas.css",
  "office.css",
  "decisions.css",
  "step-log.css",
  "job-report.css",
  "welcome.css",
  "windows.css",
  "diff.css",
  "box-list.css",
  "team/team.css",
];

// The names a file gives a look of its own: ".name {" at the start of a line. What is further in belongs to
// something else, such as the buttons of one window; only tessera.css has all of its names in a layer.
const namesIn = (file: string) => {
  const css = readFileSync(new URL(file, import.meta.url), "utf8");
  const own = file === "tessera.css" ? /^ {2}\.([\w-]+)(?:,| \{)$/gm : /^\.([\w-]+)(?:,| \{)$/gm;
  return new Set([...css.matchAll(own)].map(([, name]) => name ?? ""));
};

// Two parts of the page with the same name for different things get each other's look: once the steps in the
// chat were as narrow as a letter, because the plan window had steps of the same name.
it("gives every name its look in one file only", () => {
  const places = new Map<string, string[]>();
  for (const file of FILES) {
    for (const name of namesIn(file)) places.set(name, [...(places.get(name) ?? []), file]);
  }
  expect(places.size).toBeGreaterThan(100); // it did find the names
  expect([...places].filter(([, files]) => files.length > 1)).toEqual([]);
});
