// The agents this app knows, and which of them can be used now: installed and switched on. Both can
// change while the app runs, and every question is answered from the present state.
import type { AgentAdapter, AgentChoice } from "./adapter.ts";
import { checkInstalled } from "./check-installed.ts";
import { ROUTING_TABLE } from "./routing-table.ts";
import { chooseAgents, type WorkChoice } from "./routing.ts";

export type AgentStatus = { id: string; name: string; available: boolean; reason: string | null };

// What the lead may choose from: only agents that can be used now.
// `tool`: the id of its adapter; agents of one tool come from one company.
export type AgentOffer = {
  agents: (Pick<AgentChoice, "id" | "bestFor"> & { tool: string })[];
  choices: WorkChoice[];
};

export type FoundAgent =
  { ok: true; adapter: AgentAdapter; agent: AgentChoice } | { ok: false; reason: string };

export type AgentRegistry = {
  // Runs each tool's version check, once: a later call gives the newest result. Until the first
  // check is done, no agent is available.
  checkAll: () => Promise<void>;
  // Looks again. Joins a check that is already running. The last answer counts until the new one is there.
  recheck: (check?: RegistryOptions["check"]) => Promise<void>;
  // The user's choice (saved by the caller) and whether the setting holds it off, which is stronger.
  // For an agent or a whole tool; an agent of a tool that is off is off too. Null: no such id.
  switchOf: (id: string) => { chosenOn: boolean; heldOff: boolean } | null;
  setSwitch: (id: string, on: boolean) => void;
  // For a tool whose user chooses the model (ModelPick): the one its agents use from now on.
  setModel: (toolId: string, model: string) => void;
  list: () => AgentStatus[];
  availableIds: () => string[];
  offer: () => AgentOffer;
  // The agent behind a task's assigned_agent, or a reason that names it.
  // `isUnderWay`: the task has begun, so it goes on although the user has switched its agent off since. Not
  // with a tool that needs the user's yes to send code to another company: switched off means no.
  find: (agentId: string | null, options?: { isUnderWay?: boolean }) => FoundAgent;
};

export type RegistryOptions = {
  off?: string[]; // held off by the setting: adapter ids (all its agents) or agent ids
  check?: (adapter: AgentAdapter) => Promise<string | null>; // only replaced by tests
};

// Ids go into the lead's prompt, plans and reasons, so they are plain words.
const AGENT_ID = /^[a-z][a-z0-9-]{0,39}$/;

// An id must mean one thing everywhere. A tool with one agent may use the same id for both.
function checkIds(adapters: AgentAdapter[]): Set<string> {
  const known = new Set<string>();
  for (const adapter of adapters) {
    const agentIds = adapter.agents.map((agent) => agent.id);
    const own = new Set([adapter.id, ...agentIds]);
    if (new Set(agentIds).size !== agentIds.length)
      throw new Error(`${adapter.id} has two agents with one id`);
    for (const id of own) {
      if (!AGENT_ID.test(id)) throw new Error(`not a valid agent id: ${JSON.stringify(id)}`);
      if (known.has(id)) throw new Error(`agent id used twice: ${id}`);
      known.add(id);
    }
  }
  return known;
}

const TAKEN_BACK =
  "it is switched off, so no more code is sent to its company; give the step to another agent, or switch it on again first";

export function createAgentRegistry(adapters: AgentAdapter[], options: RegistryOptions = {}): AgentRegistry {
  const { off = [], check = checkInstalled } = options;
  const known = checkIds(adapters);
  // A typing mistake must not silently leave an agent on.
  const unknown = off.filter((id) => !known.has(id));
  if (unknown.length > 0) {
    throw new Error(`unknown agent ${JSON.stringify(unknown[0])}; choose from: ${[...known].join(", ")}`);
  }

  const entries = adapters.flatMap((adapter) => adapter.agents.map((agent) => ({ adapter, agent })));
  type Entry = (typeof entries)[number];
  // Per adapter: null when it works, otherwise why not.
  const problems = new Map<string, string | null>(adapters.map((a) => [a.id, "it is not checked yet"]));
  let running: Promise<void> | undefined;
  let latest: Promise<void> | undefined;
  const chosenOff = new Set<string>(); // ids of agents and of whole tools
  const models = new Map<string, string>(); // tool -> the model the user chose

  const heldOff = ({ adapter, agent }: Entry) => off.includes(adapter.id) || off.includes(agent.id);
  const isChosenOff = ({ adapter, agent }: Entry) => chosenOff.has(adapter.id) || chosenOff.has(agent.id);
  const modelOf = ({ adapter, agent }: Entry) => models.get(adapter.id) ?? agent.model;
  const problemOf = (entry: Entry, isUnderWay = false): string | null => {
    if (heldOff(entry)) return "it is switched off";
    if (isChosenOff(entry)) {
      if (!isUnderWay) return "it is switched off";
      if (entry.adapter.modelPick !== undefined) return TAKEN_BACK;
    }
    if (modelOf(entry) === "") return "no model is chosen for it";
    return problems.get(entry.adapter.id) ?? null;
  };
  const available = () => entries.filter((entry) => problemOf(entry) === null);

  async function runChecks(one: NonNullable<RegistryOptions["check"]>): Promise<void> {
    // A tool the setting holds off is not even started for its version. One the user switched off is,
    // so that switching it on works at once.
    const used = adapters.filter((a) => entries.some((e) => e.adapter === a && !heldOff(e)));
    // Until the new answer is there, the last one counts. Otherwise a task that starts just while the
    // user looks again would be blocked, although nothing is wrong with its agent.
    await Promise.all(
      used.map(async (adapter) => {
        problems.set(adapter.id, await one(adapter).catch(() => "its check failed"));
      }),
    );
  }

  function recheck(one = check): Promise<void> {
    running ??= runChecks(one).finally(() => (running = undefined));
    return (latest = running);
  }

  return {
    checkAll: () => latest ?? recheck(),
    recheck,
    switchOf(id) {
      const ofTool = entries.filter(({ adapter }) => adapter.id === id);
      if (ofTool.length > 0) return { chosenOn: !chosenOff.has(id), heldOff: ofTool.every(heldOff) };
      const entry = entries.find(({ agent }) => agent.id === id);
      return entry === undefined ? null : { chosenOn: !isChosenOff(entry), heldOff: heldOff(entry) };
    },
    setSwitch(id, on) {
      if (on) chosenOff.delete(id);
      else chosenOff.add(id);
    },
    setModel: (toolId, model) => void models.set(toolId, model),
    list: () =>
      entries.map((entry) => {
        const reason = problemOf(entry);
        return { id: entry.agent.id, name: entry.agent.name, available: reason === null, reason };
      }),
    availableIds: () => available().map(({ agent }) => agent.id),
    offer() {
      const usable = available();
      return {
        agents: usable.map(({ adapter, agent }) => ({
          id: agent.id,
          bestFor: agent.bestFor,
          tool: adapter.id,
        })),
        choices: chooseAgents(
          ROUTING_TABLE,
          usable.map(({ adapter, agent }) => ({ id: agent.id, adapterId: adapter.id })),
        ),
      };
    },
    find(agentId, { isUnderWay = false } = {}) {
      if (agentId === null || !AGENT_ID.test(agentId)) {
        return { ok: false, reason: "the task has no agent this app can start" };
      }
      const entry = entries.find(({ agent }) => agent.id === agentId);
      const problem = entry === undefined ? "it is not connected to this app" : problemOf(entry, isUnderWay);
      if (entry === undefined || problem !== null) {
        return { ok: false, reason: `the agent ${agentId} cannot be used: ${problem}` };
      }
      return { ok: true, adapter: entry.adapter, agent: { ...entry.agent, model: modelOf(entry) } };
    },
  };
}
