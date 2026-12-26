import { expect, test } from "vitest";
import { checksOf, mayStillRun, messagesOf } from "./server-extras.ts";
import { aRun, aTask } from "./test-plans.ts";

test("an older server sends no results, and an unknown one is never a pass", () => {
  expect(checksOf(aTask("a"))).toBeNull();
  const odd = checksOf(aTask("a", { checks: { project: "great", reviewer: "passed" } }));
  expect(odd).toEqual({ project: "unclear", reviewer: "passed", from: null, findings: null });
  expect(mayStillRun(aTask("a", { mayStillRun: "yes" }))).toBe(false);
});

test("findings that were held back keep who wrote them", () => {
  const held = aTask("a", {
    checks: { project: "failed", reviewer: "not_run", from: "checks", findings: null },
  });
  expect(checksOf(held)).toMatchObject({ from: "checks", findings: null });
});

test("only messages of the agreed kind and shape are shown", () => {
  const { plan } = aRun([]);
  const good = { id: 1, kind: "note", from: "a", to: "b", text: "hello", timestamp: "" };
  const messages = [good, { ...good, kind: "order" }, { ...good, text: 3 }, { ...good, id: "1" }, null];
  expect(messagesOf({ ...plan, messages } as typeof plan)).toEqual([good]);
  expect(messagesOf(plan)).toEqual([]);
});
