import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createPace, lookAgainIn } from "./pace.ts";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

test("many wishes are one, and the most urgent one counts", () => {
  const work = vi.fn();
  const soon = createPace(work);
  for (let at = 0; at < 10; at += 1) soon(3000);
  vi.advanceTimersByTime(1000);
  soon(250);
  soon(3000);
  vi.advanceTimersByTime(249);
  expect(work).toHaveBeenCalledTimes(0);
  vi.advanceTimersByTime(1);
  expect(work).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(10_000);
  expect(work).toHaveBeenCalledTimes(1);
});

test("without an end of the news it is still done again and again", () => {
  const work = vi.fn();
  const soon = createPace(work);
  for (let at = 0; at < 9000; at += 100) {
    soon(3000);
    vi.advanceTimersByTime(100);
  }
  expect(work).toHaveBeenCalledTimes(3);
});

test("what an agent does inside its step can wait, everything else is looked at soon", () => {
  const [read, wrote] = [{ type: "tool_called" }, { type: "file_changed" }];
  expect(lookAgainIn([read, wrote])).toBe(3000);
  expect(lookAgainIn([read, { type: "task_submitted" }])).toBe(250);
  expect(lookAgainIn([{ type: "agent_message" }])).toBe(250); // it can be an answer in a chat
  expect(lookAgainIn([])).toBe(250);
  expect(lookAgainIn()).toBe(250); // connected again
});
