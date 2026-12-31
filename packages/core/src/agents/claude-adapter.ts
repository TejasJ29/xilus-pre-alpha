// Claude Code as a builder.
import { claudeLaunch } from "../claude.ts";
import { createClaudeReader, type InitInfo } from "../runner/record.ts";
import type { AgentAdapter, LimitsCheck } from "./adapter.ts";

// File tools only. No Bash and no web: the builder can change files in its worktree, nothing else.
const BUILDER_TOOLS = ["Read", "Edit", "Write", "Grep", "Glob"];

// The builder must really have run with only its file tools and no MCP servers. If the run does not
// say what it had, that counts as a problem too.
function sandboxProblem(init: InitInfo): string | null {
  if (init.tools === null) return "the builder did not report its tools";
  const extra = init.tools.filter((tool) => !BUILDER_TOOLS.includes(tool));
  if (extra.length > 0) return `the builder had tools it must not have: ${extra.slice(0, 5).join(", ")}`;
  if (init.mcpServers === null) return "the builder did not report its MCP servers";
  return init.mcpServers > 0 ? "the builder had MCP servers" : null;
}

function checkInit(init: InitInfo | null): LimitsCheck {
  if (init === null) return { kind: "missing", reason: "the builder did not report its tools" };
  const problem = sandboxProblem(init);
  return problem === null ? { kind: "kept" } : { kind: "broken", reason: problem };
}

// Only these agents use the user's Claude allowance. Those of other companies have one of their own.
export const usesClaudeAllowance = ({ id }: Pick<AgentAdapter, "id">) => id === "claude";

export const claudeAdapter: AgentAdapter = {
  id: "claude",
  name: "Claude Code",
  program: "claude",
  versionArgs: ["--version"],
  canLead: true,
  canThink: true,
  agents: [
    { id: "claude-opus", name: "Claude Opus", bestFor: "hard design or risky work", model: "opus" },
    { id: "claude-sonnet", name: "Claude Sonnet", bestFor: "normal building", model: "sonnet" },
    { id: "claude-haiku", name: "Claude Haiku", bestFor: "small, simple changes", model: "haiku" },
  ],
  launch: ({ prompt, cwd, model }) =>
    claudeLaunch({
      prompt,
      cwd,
      model,
      tools: BUILDER_TOOLS,
      sandboxed: true,
      permissionMode: "acceptEdits",
    }),
  createReader() {
    const reader = createClaudeReader();
    return { ...reader, limits: () => checkInit(reader.init()) };
  },
};
