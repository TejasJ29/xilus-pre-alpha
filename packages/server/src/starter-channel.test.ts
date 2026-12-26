import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { answerStarter, settingsExitCode, type Channel } from "./starter-channel.ts";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function connect(work: string[] = []) {
  const events = new EventEmitter();
  const sent: object[] = [];
  let failSend: (err: Error) => void = () => {};
  const channel: Channel = Object.assign(events, {
    send: (message: object, _handle?: unknown, _options?: unknown, done?: (err: Error | null) => void) => {
      sent.push(message);
      failSend = (err) => done?.(err);
      return true;
    },
  });
  const shutDown = vi.fn();
  answerStarter({ running: () => work, shutDown }, 4317, channel);
  return { events, sent, shutDown, fail: () => failSend(new Error("EPIPE")) };
}

test("says that it is ready, with the port and nothing else", () => {
  expect(connect().sent).toEqual([{ type: "ready", port: 4317 }]);
});

test("stop now: at once, whatever runs; stop when idle: at once if nothing runs", () => {
  for (const [when, work] of [
    ["now", ["1 task"]],
    ["idle", []],
  ] as const) {
    const { events, shutDown } = connect([...work]);
    events.emit("message", { type: "stop", when });
    expect(shutDown).toHaveBeenCalledTimes(1);
  }
});

test("stop when idle waits for the work, says for what, and can be taken back", () => {
  const work = ["2 tasks", "1 chat"];
  const { events, sent, shutDown } = connect(work);
  events.emit("message", { type: "stop", when: "idle" });
  events.emit("message", { type: "stop", when: "idle" });
  expect(sent.slice(1)).toEqual([{ type: "waiting", for: "2 tasks, 1 chat" }]);
  events.emit("message", { type: "stay" });
  work.length = 0;
  vi.advanceTimersByTime(5000);
  expect(shutDown).not.toHaveBeenCalled();

  work.push("1 plan");
  events.emit("message", { type: "stop", when: "idle" });
  vi.advanceTimersByTime(5000);
  expect(shutDown).not.toHaveBeenCalled();
  work.length = 0;
  vi.advanceTimersByTime(1000);
  expect(shutDown).toHaveBeenCalledTimes(1);
});

test("stops when the starter is gone, and ignores anything it does not know", () => {
  const { events, shutDown } = connect();
  for (const message of [null, "stop", { type: "run" }, { type: "stop", when: "later" }]) {
    events.emit("message", message);
  }
  expect(shutDown).not.toHaveBeenCalled();
  events.emit("disconnect");
  expect(shutDown).toHaveBeenCalledTimes(1);
  const other = connect();
  other.fail();
  expect(other.shutDown).toHaveBeenCalledTimes(1);
});

test("without a starter nothing happens", () => {
  const events = new EventEmitter();
  answerStarter({ running: () => [], shutDown: () => {} }, 4317, events as Channel);
  expect(events.eventNames()).toEqual([]);
});

test("settings problems have a code of their own only for the starter", () => {
  const before = process.connected;
  try {
    process.connected = false;
    expect(settingsExitCode()).toBe(1);
    process.connected = true;
    expect(settingsExitCode()).toBe(78);
  } finally {
    process.connected = before;
  }
});
