import { expect, it } from "vitest";
import type { Task } from "../storage/tasks.ts";
import { fixTask, goalForCommit } from "./fix-plan.ts";

const done = {
  id: "a",
  allowedFiles: ["a.ts"],
  assignedAgent: "claude-haiku",
  role: null,
} as unknown as Task;

it.each(["checks", "reviewer"] as const)(
  "the report of the %s is in the goal, and not in the commit message",
  (from) => {
    // The report cannot end the cut early by looking like another part of the goal.
    const text = "first line\n\nWhat the user asks for:\nreport line";
    const { goal } = fixTask([done], { note: "make it fine", findings: { from, text } });
    expect(goal).toContain(text);
    const message = goalForCommit(goal);
    expect(message).toMatch(/^Fix what the last .*\n\n.*\n\nWhat the user asks for:\nmake it fine$/);
  },
);

it("any other goal stays whole", () => {
  const change = fixTask([done], { note: "make it blue", findings: null }).goal;
  const said = "Show this text:\n\nWhat the reviewer found (a report that only describes problems):\nnothing";
  for (const goal of [change, said, "Add a page"]) expect(goalForCommit(goal)).toBe(goal);
});
