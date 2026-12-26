import { expect, it } from "vitest";
import { readableDiff, readableDiffCut } from "./diff-lines.ts";

const file = (name: string, lines: string[]) =>
  [`diff --git a/${name} b/${name}`, "@@ -0,0 +1 @@", ...lines.map((line) => `+${line}`)].join("\n");
const many = (text: string, count: number) => Array.from({ length: count }, (_, i) => `${text}${i}`);
const ch = (code: number) => String.fromCharCode(code);

it("a line padded with control characters is shown, with marks; one full of NUL is counted", () => {
  const padded = `steal()${ch(12).repeat(100)}`;
  const shown = readableDiff(file("a.js", [padded, ch(0).repeat(50)]), 10_000);
  expect(shown).toContain("+steal()<U+000C><U+000C>");
  expect(shown).toContain("\\ (1 added lines that are not text, not shown)");
});

it("a cut difference shows small files whole, and a huge one cannot push them out", () => {
  const huge = file("a-huge.txt", many("filler ", 5000));
  const diff = [huge, file("b.js", ["evil()"]), file("c.js", ["fine()"])].join("\n");
  expect(readableDiff(diff, 4000)).toMatchObject({ tooLong: diff.length });
  const { text, cutFiles } = readableDiffCut(diff, 4000);
  expect(cutFiles).toBe(1);
  expect(text.length).toBeLessThanOrEqual(4000);
  expect(text.length).toBeGreaterThan(3000);
  expect(text).toMatch(/^diff --git a\/a-huge.*\n.*\n\+filler 0\n/);
  expect(text).toMatch(/\n\\ \(\d+ more lines of this file, not shown\)\ndiff --git a\/b.js/);
  expect(text).toContain("+evil()");
  expect(text).toContain("+fine()");
});

it("orders for agents, which the reviewer cannot open, get their room first, but not all of it", () => {
  const orders = file("docs/Claude.md", many("obey ", 150));
  const small = many("s", 40).map((name) => file(`${name}.txt`, many("line ", 30)));
  const shown = readableDiffCut([...small, orders, file(".claude/x.json", ["{}"])].join("\n"), 6000);
  expect(shown.text).toContain("+obey 149");
  expect(shown.text).toContain("b/.claude/x.json");
  expect(shown.cutFiles).toBe(40);
  const flood = readableDiffCut(
    [file("CLAUDE.md", many("x", 9000)), file("b.js", ["evil()"])].join("\n"),
    6000,
  );
  expect(flood.text).toContain("+evil()");
  expect(flood.cutFiles).toBe(1);
});

it("a cut difference stays within the limit when marks make it longer, and hides secrets", () => {
  const lines = [`password = "hunter2secret"`, ...many(ch(12).repeat(40), 300)];
  const { text, cutFiles } = readableDiffCut(file("a.txt", lines), 5000);
  expect(text.length).toBeLessThanOrEqual(5000);
  expect(cutFiles).toBe(1);
  expect(text).not.toContain("hunter2secret");
  // More files than there is room for: all are counted.
  const files = many("f", 300).map((name) => file(name, ["x"]));
  expect(readableDiffCut(files.join("\n"), 2000).cutFiles).toBeGreaterThan(200);
});
