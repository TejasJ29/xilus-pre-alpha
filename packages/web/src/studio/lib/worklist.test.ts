import { expect, test } from "vitest";
import { aRun, aTask } from "./test-plans.ts";
import { workList } from "./worklist.ts";

const chat = (id: string, createdAt: string, planIds: string[] = []) => ({
  ...{ id, title: `chat ${id}`, template: "web-dev", createdAt, planIds },
});

test("what waits for the user comes first, then the newest", () => {
  const run = aRun([aTask("a", { status: "review", review: "waiting_for_approval" })]);
  const old = { ...aRun([aTask("a", { status: "done" })]), id: "old" };
  const talk = { id: "t", title: "a talk", createdAt: "2026-01-04T00:00:00Z" };
  const list = workList(
    [chat("new", "2026-01-03T00:00:00Z"), chat("mine", "2026-01-02T00:00:00Z", ["plan-1"])],
    [run, old],
    [talk],
    Date.parse("2026-01-05T00:00:00Z"),
  );
  expect(list.map(({ key }) => key)).toEqual(["mine", "t", "new", "old"]);
  expect(list[0]).toMatchObject({ mood: "you", route: { screen: "chat", id: "mine" }, when: "3d ago" });
  expect(list[2]).toMatchObject({ text: "Talking with the Lead" });
  expect(list[3]).toMatchObject({ route: { screen: "run", id: "old" } });
});

test("a chat is about its earlier plan while the newest one failed", () => {
  const ready = { ...aRun([], null, { status: "proposed" }), id: "p1" };
  const failed = { ...aRun([], null, { status: "failed" }), id: "p2" };
  const [item] = workList([chat("c", "2026-01-02T00:00:00Z", ["p1", "p2"])], [ready, failed], []);
  expect(item).toMatchObject({ mood: "you", text: "Ready to start" });
});

test("a chat that was put away says so, and its plan does not come back alone", () => {
  const run = { ...aRun([], null, { status: "proposed" }), id: "p1" };
  const list = workList([{ ...chat("c", "2026-01-02T00:00:00Z", ["p1"]), archived: true }], [run], []);
  expect(list.map(({ key, isArchived }) => [key, isArchived])).toEqual([["c", true]]);
});
