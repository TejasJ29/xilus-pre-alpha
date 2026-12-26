import { describe, expect, it } from "vitest";
import { MAX_ARGV_PROMPT_CHARS } from "../claude.ts";
import { claudeAdapter } from "./claude-adapter.ts";

describe("claudeAdapter", () => {
  // Written out in full on purpose: any change to what a Claude builder is started with must show here.
  const FLAGS = (model: string) => [
    "-p",
    "--output-format",
    "stream-json",
    "--verbose",
    "--settings",
    '{"crossSessionInbound":"refuse","permissions":{"deny":["SendMessage","ListAgents"]}}',
    "--disallowedTools",
    "SendMessage,ListAgents",
    "--model",
    model,
    "--tools",
    "Read,Edit,Write,Grep,Glob",
    "--restricted",
    "--strict-mcp-config",
    "--no-session-persistence",
    "--permission-mode",
    "acceptEdits",
  ];

  it("starts Claude with exactly these arguments", () => {
    expect(claudeAdapter.agents.map(({ id, model }) => [id, model])).toEqual([
      ["claude-opus", "opus"],
      ["claude-sonnet", "sonnet"],
      ["claude-haiku", "haiku"],
    ]);
    for (const { model } of claudeAdapter.agents) {
      const { args, stdin } = claudeAdapter.launch({ prompt: "--evil", cwd: ".", model });
      expect(args).toEqual([...FLAGS(model), "--", "--evil"]);
      expect(stdin).toBeUndefined();
    }
  });

  it("sends a long prompt on stdin", () => {
    const prompt = "y".repeat(MAX_ARGV_PROMPT_CHARS + 1);
    const launch = claudeAdapter.launch({ prompt, cwd: ".", model: "opus" });
    expect(launch).toEqual({ args: FLAGS("opus"), stdin: prompt });
  });

  it("proves its limits from the first init event only", () => {
    const init = (tools: unknown, mcp_servers: unknown = []) => ({
      type: "system",
      subtype: "init",
      tools,
      mcp_servers,
    });
    const limits = (...lines: Record<string, unknown>[]) => {
      const reader = claudeAdapter.createReader();
      for (const line of lines) reader.read(line);
      return reader.limits();
    };
    expect(limits(init(["Read", "Edit"]))).toEqual({ kind: "kept" });
    expect(limits()).toEqual({ kind: "missing", reason: "the builder did not report its tools" });
    const broken = (reason: string) => ({ kind: "broken", reason });
    expect(limits(init(undefined))).toEqual(broken("the builder did not report its tools"));
    expect(limits(init(["Read"], "none"))).toEqual(broken("the builder did not report its MCP servers"));
    expect(limits(init(["Read"], [{}]))).toEqual(broken("the builder had MCP servers"));
    expect(limits(init(["Bash"]), init(["Read"]))).toEqual(
      broken("the builder had tools it must not have: Bash"),
    );
  });
});
