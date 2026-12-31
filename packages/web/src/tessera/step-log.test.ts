import { describe, expect, it } from "vitest";
import { rowsOf, withLatest, withOlder, type StepLine } from "./step-log.ts";

const at = "2026-12-30T10:00:00.000Z";
const line = (id: number, kind: string, more: Partial<StepLine> = {}): StepLine => ({
  id,
  at,
  kind,
  ...more,
});
const texts = (lines: StepLine[]) => rowsOf(lines).map(({ text, names }) => [text, ...names].join(" | "));

describe("the rows of what an agent did", () => {
  it("puts the same work in a row together, and names each file once", () => {
    const lines = [
      line(1, "started"),
      line(2, "reads", { file: "a.js" }),
      line(3, "reads", { file: "b.js" }),
      line(4, "reads", { file: "a.js" }),
      line(5, "says", { text: "I see." }),
      line(6, "reads", { file: "a.js" }),
      line(7, "writes", { file: "a.js" }),
    ];
    expect(texts(lines)).toEqual(["Began", "Read | a.js | b.js", "I see.", "Read | a.js", "Changed | a.js"]);
    expect(rowsOf(lines)[1]!.key).toBe("2"); // it stays the same row while more is added
  });

  it("never joins two sentences or two results", () => {
    const twice = (kind: string) => rowsOf([line(1, kind, { text: "x" }), line(2, kind, { text: "x" })]);
    expect(twice("says")).toHaveLength(2);
    expect(twice("checks-refused")).toHaveLength(2);
    expect(twice("failed")).toHaveLength(1);
  });

  it("says so when the server names no file, and leaves out what it does not know", () => {
    expect(texts([line(1, "reads"), line(2, "looks"), line(3, "something new")])).toEqual([
      "Read a file",
      "Looked for files",
    ]);
  });
});

describe("news", () => {
  const log = (from: number, to: number, before: number | null) => ({
    lines: Array.from({ length: to - from + 1 }, (_, i) => line(from + i, "says", { text: "x" })),
    before,
  });
  const ids = ({ lines }: { lines: StepLine[] }) => lines.map(({ id }) => id);

  it("keeps the older ones that were loaded", () => {
    const all = withOlder(log(5, 8, 5), log(1, 4, null));
    expect(ids(all)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    const news = withLatest(all, log(6, 10, 6));
    expect(ids(news)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(news.before).toBeNull();
  });

  it("begins anew rather than hiding a gap", () => {
    const news = withLatest(log(1, 4, null), log(9, 12, 9));
    expect(ids(news)).toEqual([9, 10, 11, 12]);
    expect(news.before).toBe(9);
  });
});
