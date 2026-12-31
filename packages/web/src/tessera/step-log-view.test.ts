import { expect, it } from "vitest";
import { rowsOf } from "./step-log.ts";
// @ts-expect-error: a plain JavaScript drawing file
import { rowHtml } from "./step-log-view.js";

const BAD = `<img src=x onerror="alert('1')">`;
const at = "2026-12-30T10:00:00.000Z";

it("words and names of an agent never become a part of the page", () => {
  const lines = [
    { id: 1, at, kind: "says", text: `${BAD}\n${"long ".repeat(200)}` },
    { id: 2, at, kind: "writes", file: BAD },
    { id: 3, at, kind: "searches", text: BAD },
    { id: 4, at, kind: "other", text: BAD },
    { id: 5, at, kind: "failed", text: BAD },
  ];
  const rows = rowsOf(lines);
  expect(rows).toHaveLength(5);
  for (const row of rows) {
    for (const isOpen of [true, false]) {
      const html: string = rowHtml(row, isOpen);
      expect(html).not.toContain("<img");
      expect(html).toContain("&lt;img src=x onerror=&quot;");
    }
  }
  expect(rowHtml(rows[0], false)).toContain('aria-expanded="false"');
  expect(rowHtml(rows[1], false)).not.toContain("log-more");
});
