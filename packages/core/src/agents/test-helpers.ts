// Only for tests: a registry that needs no installed program, and a made-up agent that proves a
// second tool can be plugged in. Its arguments and output look nothing like Claude's.
import { fileURLToPath } from "node:url";
import type { AgentAdapter, LimitsCheck } from "./adapter.ts";
import { claudeAdapter } from "./claude-adapter.ts";
import { createOpencodeAdapter } from "./opencode-adapter.ts";
import { createAgentRegistry, type AgentRegistry, type RegistryOptions } from "./registry.ts";

export const CLAUDE_IDS = claudeAdapter.agents.map((agent) => agent.id);

// Every adapter counts as installed, unless the test passes its own check.
export async function readyRegistry(
  adapters: AgentAdapter[] = [claudeAdapter],
  options: RegistryOptions = {},
): Promise<AgentRegistry> {
  const registry = createAgentRegistry(adapters, { check: async () => null, ...options });
  await registry.checkAll();
  return registry;
}

// The same agents, but as of a tool that needs the user's yes, because it sends the code to another company.
export const ofAnotherCompany = (adapter: AgentAdapter): AgentAdapter => ({
  ...adapter,
  modelPick: createOpencodeAdapter().modelPick!,
});

// What the made-up program does; see fixtures/made-up-agent.mjs.
export type MadeUpBehaviour = {
  write?: Record<string, string>;
  abilities?: string[] | null; // null: it does not say what it can do
  say?: string;
  exit?: number;
  hang?: boolean;
  failed?: boolean;
  recordFile?: string; // gets its arguments and the names of its environment variables
};

const PROGRAM = fileURLToPath(new URL("./fixtures/made-up-agent.mjs", import.meta.url));

export function madeUpAdapter(behaviour: MadeUpBehaviour = {}): AgentAdapter {
  return {
    id: "scribble",
    name: "Scribble CLI",
    program: process.execPath,
    versionArgs: [PROGRAM, "version"],
    agents: [{ id: "scribe", name: "Scribe", bestFor: "made-up work", model: "pencil" }],
    launch: ({ prompt, model }) => ({
      args: [PROGRAM, "work", JSON.stringify(behaviour), `brain=${model}`],
      stdin: prompt,
    }),
    createReader() {
      let limits: LimitsCheck = { kind: "missing", reason: "the scribe did not say what it can do" };
      let resultText: string | null = null;
      let failed = false;
      return {
        read(line) {
          const text = typeof line.words === "string" ? line.words : "";
          switch (line.kind) {
            case "hello": {
              if (!Array.isArray(line.abilities)) return [];
              const extra = line.abilities.filter((a) => a !== "look" && a !== "scribble");
              limits =
                extra.length === 0
                  ? { kind: "kept" }
                  : { kind: "broken", reason: `the scribe could also: ${extra.join(", ")}` };
              return [];
            }
            case "say":
              return [{ type: "agent_message", payload: { text } }];
            case "did":
              return [{ type: "file_changed", payload: { path: String(line.target), tool: "scribble" } }];
            case "bye":
              resultText = text;
              failed = line.happy !== true;
              return [];
            default:
              return [];
          }
        },
        outcome: () => ({ sessionId: null, resultText, isError: failed }),
        limits: () => limits,
      };
    },
  };
}
