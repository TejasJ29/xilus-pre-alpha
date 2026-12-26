import { describe, expect, it } from "vitest";
import type { Conversation, Reply } from "../agents/adapter.ts";
import { startProgram } from "../claude.ts";
import { holdConversation } from "./conversation.ts";
import type { DoFileWork, FileAnswer } from "./file-tools.ts";

const idle = () => new Promise((resolve) => setTimeout(resolve, 5));

function hold(next: Conversation["next"], doFileWork?: DoFileWork, whyNotNow?: () => string | null) {
  const refusals: string[] = [];
  const rules = { whyNotNow, onRefusal: (reason: string) => void refusals.push(reason) };
  const sent: string[] = [];
  let ended = 0;
  const out = { write: (text: string) => void sent.push(text), end: () => void ended++ };
  const held = holdConversation({ opening: [{ hello: 1 }], next }, out, doFileWork, rules);
  return { ...held, sent, refusals, ended: () => ended };
}

const work = (tool: string): Reply => ({
  work: { tool, input: {}, answer: ({ ok, text }) => ({ tool, ok, text }) },
});

describe("holdConversation", () => {
  it("opens it, sends each answer as one line, and ends it once", () => {
    const { sent, hear, ended } = hold((line) =>
      line.bye ? { send: [{ bye: 1 }], isOver: true } : { send: [{ a: "x\ny" }] },
    );
    hear({ n: 1 });
    expect(ended()).toBe(0);
    hear({ bye: 1 });
    hear({ n: 2 });
    expect(sent).toEqual(['{"hello":1}\n', '{"a":"x\\ny"}\n', '{"bye":1}\n']);
    expect(ended()).toBe(1);
  });

  it("does the work one after the other, and answers in that order", async () => {
    const answers: ((answer: FileAnswer) => void)[] = [];
    const begun: string[] = [];
    const { sent, hear } = hold(
      (line) => work(String(line.tool)),
      ({ tool }) => {
        begun.push(tool);
        return new Promise((resolve) => answers.push(resolve));
      },
    );
    hear({ tool: "one" });
    hear({ tool: "two" });
    await idle();
    expect(begun).toEqual(["one"]);
    answers[0]!({ ok: true, text: "1" });
    await idle();
    expect(begun).toEqual(["one", "two"]);
    answers[1]!({ ok: false, text: "2" });
    await idle();
    expect(sent.slice(1)).toEqual([
      '{"tool":"one","ok":true,"text":"1"}\n',
      '{"tool":"two","ok":false,"text":"2"}\n',
    ]);
  });

  it("does no work after it was ended, also not what was asked for before", async () => {
    const begun: string[] = [];
    let answer: (answer: FileAnswer) => void = () => {};
    const { sent, hear, hangUp, ended } = hold(
      (line) => work(String(line.tool)),
      ({ tool }) => {
        begun.push(tool);
        return new Promise((resolve) => (answer = resolve));
      },
    );
    hear({ tool: "one" });
    hear({ tool: "two" });
    await idle();
    hangUp();
    answer({ ok: true, text: "late" });
    await idle();
    hear({ tool: "three" });
    await idle();
    expect(begun).toEqual(["one"]);
    expect(sent).toHaveLength(1);
    expect(ended()).toBe(1);
  });

  it("ends it when the adapter refuses or fails, and has no files unless they were given", async () => {
    const refusing = hold(() => ({ refusal: "no", send: [], work: work("x").work }));
    refusing.hear({});
    refusing.hear({});
    expect(refusing.ended()).toBe(1);
    expect(refusing.refusals).toEqual(["no"]);
    const failing = hold(() => {
      throw new Error("x");
    });
    failing.hear({});
    expect(failing.ended()).toBe(1);
    const broken = hold(
      () => work("x"),
      () => Promise.reject(new Error("x")),
    );
    broken.hear({});
    await idle();
    expect(broken.ended()).toBe(1);
    const without = hold(() => work("read_file"));
    without.hear({});
    await idle();
    expect(without.sent.at(-1)).toContain('"ok":false');
  });
});

describe("rules for every conversation", () => {
  const done = () => Promise.resolve({ ok: true, text: "" });

  it("lets the rest of the app work between two calls, so that a stop comes at once", async () => {
    let calls = 0;
    const slow: DoFileWork = () => {
      calls++;
      for (const end = performance.now() + 10; performance.now() < end;);
      return done();
    };
    const { hear, hangUp } = hold(() => work("read_file"), slow);
    for (let i = 0; i < 100; i++) hear({});
    setTimeout(hangUp, 30);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(calls).toBeLessThan(30);
  });

  it("does not take more than 200 calls at once, but as many as it likes one after the other", async () => {
    const one = hold(() => work("read_file"), done);
    for (let i = 0; i < 300; i++) {
      one.hear({});
      await new Promise((resolve) => setImmediate(resolve));
    }
    await idle();
    expect(one.sent).toHaveLength(301);
    const many = hold(() => work("read_file"), done);
    for (let i = 0; i < 201; i++) many.hear({});
    await idle();
    expect(many.refusals).toEqual(["the builder asked for more than 200 files at once"]);
    expect(many.sent).toHaveLength(1);
  });

  it("refuses an end while a call still waits, but not a good one", async () => {
    const next = (line: Record<string, unknown>) => (line.end === true ? { isOver: true } : work("x"));
    const early = hold(next, done);
    early.hear({});
    early.hear({ end: true });
    expect(early.refusals).toEqual(["the builder ended before it had got all the files it asked for"]);
    const good = hold(next, done);
    good.hear({});
    await idle();
    good.hear({ end: true });
    expect([good.refusals, good.ended()]).toEqual([[], 1]);
  });

  it("asks once more right before the task is sent", () => {
    let why: string | null = null;
    const next = (line: Record<string, unknown>) => ({ send: [line], givesTask: line.task === true });
    const talk = () => hold(next, undefined, () => why);
    const good = talk();
    good.hear({ task: true });
    expect(good.sent).toHaveLength(2);
    why = "it is switched off";
    const off = talk();
    off.hear({ a: 1 });
    off.hear({ task: true });
    expect(off.sent).toHaveLength(2);
    expect([off.refusals, off.ended()]).toEqual([["it is switched off"], 1]);
  });
});

describe("a conversation with a program", () => {
  const talk = (program: string, next: Conversation["next"]) => {
    const heard: unknown[] = [];
    const launch = () => ({
      args: ["-e", program],
      conversation: {
        opening: [{ n: 0 }],
        next: (line: Record<string, unknown>) => (heard.push(line), next(line)),
      },
    });
    return { heard, ...startProgram({ cwd: process.cwd(), launch }, process.execPath) };
  };
  const ECHO = `require("readline").createInterface({input: process.stdin}).on("line", (l) => console.log(JSON.stringify({n: JSON.parse(l).n + 1})))`;

  it("goes back and forth until one says that it is over", async () => {
    const run = talk(ECHO, ({ n }) => (n === 5 ? { isOver: true } : { send: [{ n }] }));
    expect(await run.done).toMatchObject({ code: 0 });
    expect(run.heard).toEqual([1, 2, 3, 4, 5].map((n) => ({ n })));
  });

  it("ends when a line was too long to be read: nobody would ever answer it", async () => {
    const run = talk(`process.stdin.resume(); console.log("x".repeat(1024 * 1024 + 1))`, () => ({}));
    expect(await run.done).toMatchObject({ code: 0 });
    expect(run.droppedLines()).toBe(1);
  });

  it("does not mind a program that ends by itself", async () => {
    const run = talk("process.exit(3)", () => ({ send: [{}] }));
    expect(await run.done).toMatchObject({ code: 3 });
  });
});
