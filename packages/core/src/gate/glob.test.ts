import { describe, expect, test } from "vitest";
import { matchesGlob } from "./glob.ts";

describe("matchesGlob", () => {
  const table: [string, string, boolean][] = [
    ["src/a.ts", "src/a.ts", true],
    ["src/a.ts", "src/b.ts", false],
    ["src/*.ts", "src/a.ts", true],
    ["src/*.ts", "src/deep/a.ts", false], // * stays inside one segment
    ["src/**", "src/deep/er/a.ts", true],
    ["src/**/a.ts", "src/a.ts", true],
    ["src/**/a.ts", "src/x/y/a.ts", true],
    ["**/*.test.ts", "packages/core/a.test.ts", true],
    ["**/*.test.ts", "a.test.ts", true],
    ["src/?.ts", "src/a.ts", true],
    ["src/?.ts", "src/ab.ts", false],
    ["src/", "src/a/b.ts", true], // plain directory entries
    ["src", "src/a/b.ts", true],
    ["src", "srcx/a.ts", false],
    ["src/*", "src/a/b.ts", false], // a wildcard entry is not a directory entry
    ["a.b.ts", "aXb.ts", false], // dot is a dot, not "any char"
    ["a+b(1).ts", "a+b(1).ts", true],
    ["[x].ts", "[x].ts", true],
    ["[x].ts", "x.ts", false],
    ["src/*.{ts,tsx}", "src/a.tsx", true],
    ["src/*.{ts,tsx}", "src/a.js", false],
    ["./src/a.ts", "src/a.ts", true],
    ["", "a.ts", false],
  ];
  test.each(table)("pattern %s vs %s -> %s", (pattern, file, expected) => {
    expect(matchesGlob(pattern, file, false)).toBe(expected);
  });

  test("case folding is a parameter (Windows folds, other systems do not)", () => {
    expect(matchesGlob("SRC/A.TS", "src/a.ts", true)).toBe(true);
    expect(matchesGlob("src/a.ts", "SRC/A.TS", true)).toBe(true);
    expect(matchesGlob("SRC/A.TS", "src/a.ts", false)).toBe(false);
    expect(matchesGlob("src/a.ts", "SRC/A.TS")).toBe(process.platform === "win32");
  });

  test("a long pathological pattern does not hang", () => {
    const pattern = "*a".repeat(40) + "**/".repeat(40) + "*b";
    const file = "a".repeat(200) + "/" + "a".repeat(200);
    const start = Date.now();
    expect(matchesGlob(pattern, file)).toBe(false);
    expect(Date.now() - start).toBeLessThan(1000);
  });

  test("too many brace alternatives are refused", () => {
    expect(() => matchesGlob("{a,b}".repeat(10), "a")).toThrow();
  });
});
