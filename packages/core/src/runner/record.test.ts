import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createLineSplitter, type ClaudeEvent } from "../stream.ts";
import { readInit, toLogEvents } from "./record.ts";

// fixtures/real-read.jsonl is a real capture, trimmed: the init line keeps only a few fields,
// the thinking signature and credential_expires_at were removed. Everything else is as recorded.
const ctx = { agentId: "agent-1", taskId: "task-1" };

function load(name: string): ClaudeEvent[] {
  const splitter = createLineSplitter();
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed fixture names from this file
  const text = readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
  return [...splitter.push(text), ...splitter.flush()];
}

const mapAll = (name: string) => load(name).flatMap((e) => toLogEvents(e, ctx));

describe("toLogEvents", () => {
  it("maps the real Read capture to the expected events in order", () => {
    const events = mapAll("real-read.jsonl");
    expect(events.map((e) => e.type)).toEqual(["tool_called", "agent_message", "usage_recorded"]);
    expect(events[0]?.payload).toMatchObject({ tool: "Read", toolUseId: expect.any(String) });
    expect(events[1]?.payload).toEqual({ text: "pineapple" });
    expect(events[2]?.payload).toMatchObject({ isError: false, numTurns: expect.any(Number) });
    expect(events.every((e) => e.taskId === "task-1" && e.agentId === "agent-1")).toBe(true);
  });

  it("does not report a file change for a read-only tool", () => {
    expect(mapAll("real-read.jsonl").some((e) => e.type === "file_changed")).toBe(false);
  });

  it("maps Write and Edit to tool_called plus file_changed", () => {
    const events = mapAll("write-file.jsonl");
    expect(events.map((e) => e.type)).toEqual([
      "agent_message",
      "tool_called",
      "file_changed",
      "tool_called",
      "file_changed",
      "usage_recorded",
    ]);
    expect(events[2]?.payload).toEqual({ path: "src/hello.ts", tool: "Write" });
    expect(events[4]?.payload).toEqual({ path: "src/hello.ts", tool: "Edit" });
  });

  it("maps an errored tool result to an error event", () => {
    const errors = mapAll("tool-error.jsonl").filter((e) => e.type === "error");
    expect(errors).toHaveLength(1);
    expect(errors[0]?.payload).toEqual({
      kind: "tool",
      toolUseId: "toolu_r1",
      message: "File does not exist.",
    });
  });

  it("maps an error result to usage_recorded plus error", () => {
    const events = mapAll("error-result.jsonl");
    expect(events.map((e) => e.type)).toEqual(["usage_recorded", "error"]);
    expect(events[0]?.payload).toMatchObject({
      isError: true,
      costUsd: 0.05,
      durationMs: 9000,
      numTurns: 10,
    });
    expect(events[1]?.payload).toEqual({ kind: "result", message: "Reached max turns" });
  });

  it("redacts and truncates payload strings", () => {
    const event = {
      type: "assistant",
      message: { content: [{ type: "text", text: "key sk-ant-api03-abcdefghijkl " + "z".repeat(5000) }] },
    };
    const text = String(toLogEvents(event, ctx)[0]?.payload?.text);
    expect(text).not.toContain("sk-ant");
    expect(text).toContain("[truncated");
  });

  it("returns nothing for system events and for malformed input, without throwing", () => {
    const bad: unknown[] = [
      { type: "system", subtype: "init" },
      {},
      { type: "assistant" },
      { type: "assistant", message: null },
      { type: "assistant", message: { content: "text" } },
      {
        type: "assistant",
        message: { content: [null, 5, "x", { type: "tool_use" }, { type: "text", text: 3 }] },
      },
      { type: "user", message: { content: [{ type: "tool_result", is_error: "yes" }] } },
      null,
      "string",
      [],
    ];
    for (const event of bad) {
      expect(() => toLogEvents(event as ClaudeEvent, ctx)).not.toThrow();
      expect(toLogEvents(event as ClaudeEvent, ctx)).toEqual([]);
    }
  });

  it("does not throw on odd tool input", () => {
    const event = {
      type: "assistant",
      message: { content: [{ type: "tool_use", id: 7, name: "Write", input: "not an object" }] },
    };
    expect(toLogEvents(event, ctx).map((e) => e.type)).toEqual(["tool_called"]);
  });

  it("stores an odd tool-use or session id as null and counts it", () => {
    const longId = "a".repeat(101);
    const tool = toLogEvents(
      {
        type: "assistant",
        message: { content: [{ type: "tool_use", id: "<b>x</b>\n## fake", name: "Read", input: {} }] },
      },
      ctx,
    );
    expect(tool[0]?.payload).toMatchObject({ toolUseId: null, invalidIds: 1 });
    const failed = toLogEvents(
      { type: "user", message: { content: [{ type: "tool_result", is_error: true, tool_use_id: longId }] } },
      ctx,
    );
    expect(failed[0]?.payload).toMatchObject({ toolUseId: null, invalidIds: 1 });
    const result = toLogEvents({ type: "result", session_id: "id with spaces" }, ctx);
    expect(result[0]?.payload).toMatchObject({ sessionId: null, invalidIds: 1 });
    // Good ids pass and add no count.
    const good = toLogEvents({ type: "result", session_id: "003cd1d5-6a16-4a21-8f2f-a3e2640a1c49" }, ctx);
    expect(good[0]?.payload?.sessionId).toBe("003cd1d5-6a16-4a21-8f2f-a3e2640a1c49");
    expect(good[0]?.payload).not.toHaveProperty("invalidIds");
  });

  it("caps long arrays in tool input", () => {
    const input = { paths: Array.from({ length: 1000 }, (_, i) => `f${i}`) };
    const events = toLogEvents(
      { type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Glob", input }] } },
      ctx,
    );
    const paths = (events[0]?.payload?.input as { paths: unknown[] }).paths;
    expect(paths).toHaveLength(201);
  });
});

describe("readInit", () => {
  it("reads the tools and the number of MCP servers from the init event", () => {
    const init = { type: "system", subtype: "init", tools: ["Read", "Grep"], mcp_servers: [{ name: "x" }] };
    expect(readInit(init)).toEqual({ tools: ["Read", "Grep"], mcpServers: 1 });
  });

  it("gives null for missing or odd fields, and for events that are not init", () => {
    expect(readInit({ type: "system", subtype: "init" })).toEqual({ tools: null, mcpServers: null });
    expect(readInit({ type: "system", subtype: "init", tools: ["Read", 5], mcp_servers: "none" })).toEqual({
      tools: null,
      mcpServers: null,
    });
    expect(readInit({ type: "system", subtype: "thinking_tokens" })).toBeNull();
    expect(readInit(null)).toBeNull();
    expect(readInit(undefined)).toBeNull();
  });
});
