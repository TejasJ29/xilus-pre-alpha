// The lines are as the real Codex 0.180.0 printed them, cut to what matters.
import { describe, expect, it } from "vitest";
import { createCodexReader } from "./codex-reader.ts";

const THREAD = {
  id: 5,
  result: {
    isolatedDynamicTools: true,
    thread: { id: "t-1", environments: [], ephemeral: true },
    ...{ instructionSources: [], runtimeWorkspaceRoots: [], approvalPolicy: "never" },
    sandbox: { type: "readOnly", networkAccess: false },
  },
};
const news = (method: string, params: object = {}) => ({ method, params: { threadId: "t-1", ...params } });
const BEGIN = [THREAD, news("thread/started", { thread: { id: "t-1" } }), news("turn/started")];
// What Codex asks the app for, and what it says about it afterwards.
const askApp = (tool: string, more: object = {}) => ({
  id: 0,
  ...news("item/tool/call", { callId: "c1", namespace: null, tool, arguments: {}, ...more }),
});
const didIt = (tool: string, more: object = {}) =>
  done({ type: "dynamicToolCall", id: "c1", tool, arguments: { path: "a" }, success: true, ...more });
const done = (item: object) => news("item/completed", { item });
const raw = (item: object) => news("rawResponseItem/completed", { item });
const say = (text: string) => done({ type: "agentMessage", id: "m", text });
const end = (turn: object = { status: "completed" }) => news("turn/completed", { turn });

function read(...lines: object[]) {
  const reader = createCodexReader();
  const events = lines.flatMap((line) => reader.read(line as Record<string, unknown>));
  return { events, ...reader.outcome(), limits: reader.limits() };
}
const run = (...lines: object[]) => read(...BEGIN, ...lines);

describe("createCodexReader", () => {
  it("gives the last words as the answer, and everything it said as events", () => {
    const { events, limits, ...outcome } = run(
      ...[
        news("item/started", { item: { type: "userMessage" } }),
        done({ type: "reasoning" }),
        say("I begin"),
      ],
      ...[askApp("write_file"), didIt("write_file")],
      ...[say("almost"), say("all done"), end()],
    );
    expect(limits).toEqual({ kind: "kept" });
    expect(outcome).toEqual({ sessionId: "t-1", resultText: "all done", isError: false });
    expect(events.map(({ type }) => type)).toEqual([
      // The app logs its own work with files.
      ...["agent_message", "agent_message", "agent_message", "usage_recorded"],
    ]);
  });

  it("has no answer when it stopped after a tool, said nothing, or did not end", () => {
    const [tool, answer] = [askApp("read_file"), didIt("read_file")];
    for (const lines of [
      [say("I begin"), tool, answer, end()],
      [say("I begin"), tool, end()],
      [end()],
      [say("  "), end()],
      [say("done")],
      [],
    ]) {
      expect(run(...lines).resultText).toBeNull();
    }
  });

  it("is an error when it says so, and never a good end after that", () => {
    const wrong: [object[], string][] = [
      [[say("x"), end({ status: "failed", error: { message: "limit reached" } })], "limit reached"],
      [[say("x"), end({ status: "interrupted" })], "the answer ended: interrupted"],
      [[say("x"), end({})], "the answer ended: unknown"],
      [[news("error", { error: { message: "bad" }, willRetry: false }), say("x"), end()], "bad"],
      [[news("error", {}), end({ status: "failed", error: { message: "second" } })], "unknown error"],
      [[{ id: 6, error: { message: "private" } }], "Codex did not take the task"],
    ];
    for (const [lines, message] of wrong) {
      const { events, resultText, isError } = run(...lines);
      expect({ resultText, isError }).toEqual({ resultText: null, isError: true });
      expect(events.filter(({ type }) => type === "error").map(({ payload }) => payload.message)).toEqual([
        message,
      ]);
    }
    const again = run(news("error", { error: { message: "wait" }, willRetry: true }), say("x"), end());
    expect(again).toMatchObject({ resultText: "x", isError: false });
  });

  it("counts what was used once, in the words of the app", () => {
    const total = (inputTokens: number) =>
      news("thread/tokenUsage/updated", {
        tokenUsage: {
          total: { inputTokens, cachedInputTokens: 30, cacheWriteInputTokens: 10, outputTokens: 7 },
        },
      });
    const usageOf = (...lines: object[]) =>
      run(...lines, end())
        .events.filter(({ type }) => type === "usage_recorded")
        .map(({ payload }) => payload);
    expect(usageOf(total(50), total(100))).toEqual([
      {
        ...{ sessionId: "t-1", costUsd: null, durationMs: null, numTurns: 2, isError: false },
        usage: {
          ...{ input_tokens: 60, output_tokens: 7 },
          ...{ cache_read_input_tokens: 30, cache_creation_input_tokens: 10 },
        },
      },
    ]);
    expect(usageOf()).toMatchObject([{ usage: null }]); // not known, and not nothing
  });

  it("notes every call that Codex refused, and does not mind it", () => {
    const { events, limits } = run(
      raw({ type: "function_call", name: "exec_command", arguments: '{"cmd":"x"}', call_id: "c1" }),
      raw({ type: "function_call_output", call_id: "c1", output: "unsupported call: exec_command" }),
      raw({ type: "custom_tool_call", name: "exec", input: "code", call_id: "c2" }),
      raw({ type: "custom_tool_call_output", call_id: "c2", output: "unsupported custom tool call: exec" }),
      raw({ type: "function_call", name: "read_file", arguments: "{}", call_id: "c3" }),
      { ...askApp("read_file", { callId: "c3" }) },
      raw({ type: "function_call_output", call_id: "c3", output: "text" }),
      // Nobody can read what it wants, so Codex says no and the app never hears of it.
      raw({ type: "function_call", name: "write_file", arguments: "{oops", call_id: "c4" }),
      raw({
        ...{ type: "function_call_output", call_id: "c4" },
        output: "failed to parse function arguments: x",
      }),
      raw({ type: "function_call", name: "write_file", namespace: "mcp__m", arguments: "{}", call_id: "c5" }),
      raw({ type: "function_call_output", call_id: "c5", output: "unsupported call: mcp__mwrite_file" }),
    );
    expect(limits).toEqual({ kind: "kept" });
    expect(events.map(({ type, payload }) => [type, payload.tool ?? payload.message])).toEqual([
      ["tool_called", "exec_command"],
      ["error", "unsupported call: exec_command"],
      ["tool_called", "exec"],
      ["error", "unsupported custom tool call: exec"],
      ["tool_called", "write_file"],
      ["error", "failed to parse function arguments: x"],
      ["tool_called", "mcp__m.write_file"],
      ["error", "unsupported call: mcp__mwrite_file"],
    ]);
  });

  const tools = (...list: object[]) =>
    raw({ type: "additional_tools", tools: [{ type: "namespace", name: "functions", tools: list }] });
  const asked = raw({ type: "function_call", name: "exec_command", arguments: "{}", call_id: "c1" });
  const result = (output: unknown) => raw({ type: "function_call_output", call_id: "c1", output });
  const forbidden: [string, object[], string][] = [
    ["a command", [news("item/started", { item: { type: "commandExecution" } })], "commandExecution"],
    ["a changed file", [done({ type: "fileChange" })], "fileChange"],
    ["a tool of another program", [done({ type: "mcpToolCall" })], "mcpToolCall"],
    ["another agent", [done({ type: "collabAgentToolCall" })], "collabAgentToolCall"],
    ["a web search", [done({ type: "webSearch" })], "webSearch"],
    ["a web search of the service", [raw({ type: "web_search_call" })], "web_search_call"],
    ["a kind of work nobody knows", [done({ type: "new <b>thing" })], "unknown"],
    ["work without a kind", [done({})], "unknown"],
    ["a tool that is not ours", [done({ type: "dynamicToolCall", tool: "other", success: true })], "other"],
    ["a call that gave something", [asked, result("root")], "exec_command"],
    [
      "a call that gave a list",
      [asked, result([{ text: "unsupported call: exec_command" }])],
      "exec_command",
    ],
    ["a refusal with more in it", [asked, result("unsupported call: exec_command\nroot")], "exec_command"],
    ["a call without an end", [asked], "exec_command"],
    [
      "more tools",
      [tools({ type: "function", name: "read_file" }, { type: "function", name: "shell" })],
      "shell",
    ],
    ["a tool of the service", [tools({ type: "web_search" })], "web_search"],
    ["a hook", [news("hook/started")], "hook"],
    ["words of a command", [news("item/commandExecution/outputDelta")], "commandExecution"],
    ["a program that ended", [news("process/exited")], "process"],
    ["another conversation", [news("thread/started", { thread: { id: "t-2" } })], "another conversation"],
    [
      "a question for a permission",
      [{ id: 1, ...news("item/permissions/requestApproval") }],
      "requestApproval",
    ],
    ["a call the app cannot do", [askApp("shell")], "shell"],
    ["a call for another program", [askApp("write_file", { namespace: "mcp__m" })], "mcp__m.write_file"],
    ["a call of another conversation", [askApp("write_file", { threadId: "t-2" })], "another conversation"],
    ["words of another conversation", [news("item/completed", { threadId: "t-2" })], "another conversation"],
    [
      "the end of another conversation",
      [news("turn/completed", { threadId: "t-2" })],
      "another conversation",
    ],
    ["work of no conversation", [news("item/started", { threadId: null })], "another conversation"],
    [
      "a tool of ours that did something by itself",
      [
        raw({ type: "function_call", name: "write_file", arguments: "{}", call_id: "c9" }),
        raw({ type: "function_call_output", call_id: "c9", output: "written" }),
      ],
      "write_file",
    ],
    [
      "tools of ours in another group",
      [
        raw({
          type: "additional_tools",
          tools: [{ type: "namespace", name: "mcp__m", tools: [{ type: "function", name: "read_file" }] }],
        }),
      ],
      "mcp__m.read_file",
    ],
  ];
  it.each(forbidden)("does not accept a run with %s", (_name, lines, what) => {
    expect(run(...lines, say("done"), end()).limits).toEqual({
      kind: "broken",
      reason: `the builder used something it must not have: ${what}`,
    });
  });

  it("uses nothing of another conversation", () => {
    const { resultText, events } = run(
      say("mine"),
      news("item/completed", { threadId: "t-2", item: { type: "agentMessage", text: "theirs" } }),
      news("turn/completed", { threadId: "t-2", turn: { status: "completed" } }),
    );
    expect(resultText).toBeNull();
    expect(JSON.stringify(events)).not.toContain("theirs");
  });

  const after = "the builder went on after it had said that it was done";
  it.each<[string, object[], string]>([
    ["a call after its end", [end(), askApp("write_file")], after],
    ["words after its end", [end(), say("more")], after],
    ["a second end", [end(), end({ status: "failed" })], after],
    [
      "work the app never did",
      [didIt("write_file"), end()],
      "the builder says it did work that this app did not do: write_file",
    ],
    [
      "other work than it asked for",
      [askApp("read_file"), didIt("write_file"), end()],
      "the builder says it did work that this app did not do: write_file",
    ],
    [
      "another model",
      [end(), news("model/rerouted", { fromModel: "gpt-5.5", toModel: "gpt-<b>x</b>" })],
      "the work went to another model than the one you said yes to: a model without a clear name instead of gpt-5.5",
    ],
    [
      "somebody else at the controls",
      [news("remoteControl/status/changed", { status: "connected" }), end()],
      "Codex can be controlled from another computer now, which this app never asks for",
    ],
  ])("does not accept a run with %s", (_name, lines, reason) => {
    expect(run(say("done"), ...lines).limits).toEqual({ kind: "broken", reason });
  });

  it("hides whose account it is in the messages of Codex", () => {
    const message = "Usage limit for somebody@example.com (org-abc) in /home/somebody/.codex";
    const { events } = run(news("error", { error: { message } }), end());
    expect(events[0]!.payload.message).toBe("Usage limit for [e-mail] ([id]) in [home]/.codex");
  });

  it("accepts the tools it was given, and news it does not know", () => {
    const { limits } = run(
      tools({ type: "function", name: "read_file" }),
      news("new/thing"),
      { odd: 1 },
      say("x"),
      end(),
    );
    expect(limits).toEqual({ kind: "kept" });
  });

  it("does not accept a run that did not show its limits, or never began", () => {
    const missing = { kind: "missing", reason: "the builder did not show its limits" };
    const loose = { ...THREAD, result: { ...THREAD.result, isolatedDynamicTools: false } };
    expect(read(news("turn/started"), say("x"), end()).limits).toEqual(missing);
    expect(read(loose, news("turn/started"), say("x"), end()).limits).toEqual(missing);
    expect(read(THREAD, say("x"), end()).limits).toEqual(missing);
    expect(read().limits).toEqual(missing);
  });

  it("logs none of the answers to the app, and no odd ids", () => {
    const { events, sessionId } = read(
      { id: 4, result: { account: { email: "somebody@example.com" } } },
      { ...THREAD, result: { ...THREAD.result, thread: { ...THREAD.result.thread, id: "<b>" } } },
      done({
        type: "dynamicToolCall",
        id: "<b>",
        tool: "read_file",
        success: false,
        contentItems: [{ text: "no" }],
      }),
    );
    expect(sessionId).toBeNull();
    expect(events).toEqual([
      { type: "tool_called", payload: { tool: "read_file", toolUseId: null, input: {} } },
      { type: "error", payload: { kind: "tool", toolUseId: null, message: "no" } },
    ]);
  });
});
