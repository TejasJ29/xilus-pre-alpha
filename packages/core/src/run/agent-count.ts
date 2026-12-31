// How many agents may work at the same time. The user chooses a number, or leaves it to the app
// ("auto"): then it follows this computer's memory and processor, and how much of the user's Claude
// allowance is left. Fewer never stops an agent that works; it only starts no new one.
import { availableParallelism, freemem, totalmem } from "node:os";
import {
  MOST_AGENTS,
  saveAgentsSetting,
  savedAgentsSetting,
  type AgentsSetting,
} from "../storage/agents-at-once.ts";
import { readAllowance, type Allowance, type WindowName } from "../storage/allowance.ts";
import type { Database } from "../storage/db.ts";
import { shortReason } from "./findings.ts";

export type Computer = { totalMemory: number; freeMemory: number; processors: number }; // memory in bytes

export const readComputer = (): Computer => ({
  totalMemory: totalmem(),
  freeMemory: freemem(), // what programs can still get, also where the system uses it for files meanwhile
  processors: availableParallelism(),
});

// What the numbers below assume. Measured on Linux on 2026-12-25: Claude Code that has just started holds
// 0.2 GB; this project's own type check needs 0.6 GB and its lint 0.8 GB for a moment, and an agent runs
// such things itself. With a long talk in memory that makes about 1.5 GB for one agent at its peak.
const GB = 1024 ** 3;
const AGENT = 1.5 * GB;
const AGENT_AT_LEAST = 0.3 * GB; // what one that works certainly holds already
const CHECKS = 1.5 * GB; // the app runs one check of finished work at a time, next to the agents
const SYSTEM = 3 * GB; // Windows, a browser and this app
const KEEP_FREE = CHECKS + 0.5 * GB;
// An agent mostly waits for Claude's answer, but its tests can use more than one processor.
const PROCESSORS_PER_AGENT = 2;

const WITHOUT_READING = 2; // nobody knows yet how much of the allowance is left
// So many percent are left before the app pauses: at most so many agents. What runs also has to come to
// an end within them. The week is tighter, because one percent of it is much more work.
const FEWER_WHEN_LEFT: Record<WindowName, [left: number, agents: number][]> = {
  five_hour: [
    [10, 1],
    [20, 2],
    [40, 4],
  ],
  seven_day: [
    [3, 1],
    [6, 2],
    [12, 4],
  ],
};

// Small changes must not make the number jump up and down: it goes up only with this much to spare.
const SPARE_MEMORY = AGENT / 2;
const SPARE_PERCENT = 3;

// Why it is not one more.
export type CountReason =
  | "chosen" // by the user
  | "memory"
  | "free_memory" // other programs use it now
  | "processor"
  | "allowance"
  | "allowance_unknown"
  | "most"; // the app allows no more
type Count = { agents: number; why: CountReason };

const smallest = (counts: Count[]): Count => counts.reduce((a, b) => (b.agents < a.agents ? b : a));
const fits = (memory: number) => Math.max(1, Math.floor(memory / AGENT));

// What this computer is big enough for, whatever else runs on it now.
function computerFits({ totalMemory, processors }: Computer): Count {
  return smallest([
    { agents: fits(totalMemory - SYSTEM - CHECKS), why: "memory" },
    { agents: Math.max(1, Math.floor(processors / PROCESSORS_PER_AGENT)), why: "processor" },
    { agents: MOST_AGENTS, why: "most" },
  ]);
}

// The allowance limits only Claude's agents: those of other companies work beside them.
function allowanceFits({ allowance, usesClaude = true, others = 0 }: CountFacts, spare: number): Count {
  if (!usesClaude) return { agents: MOST_AGENTS, why: "most" };
  const { windows, limits } = allowance;
  // Claude does not always report both windows, so one is enough.
  const known = windows.filter(({ percent }) => percent !== null);
  if (known.length === 0) return { agents: WITHOUT_READING + others, why: "allowance_unknown" };
  const counts = known.map(({ window, percent }) => {
    // eslint-disable-next-line security/detect-object-injection -- one of two names
    const left = (limits[window] ?? 100) - percent! - spare;
    // eslint-disable-next-line security/detect-object-injection -- the same
    const step = FEWER_WHEN_LEFT[window].find(([below]) => left < below);
    return step?.[1] ?? MOST_AGENTS;
  });
  return { agents: Math.min(...counts) + others, why: "allowance" };
}

export type CountFacts = {
  computer: Computer;
  allowance: Pick<Allowance, "windows" | "limits">;
  working: number; // agents that work now
  usesClaude?: boolean; // false: its allowance does not matter
  others?: number; // agents of other companies among those that work, or are about to
};

// `toGoUp`: only what also fits with something to spare.
export function automaticCount(facts: CountFacts, toGoUp = false): Count {
  const { computer, working } = facts;
  // Free now, and what the agents that work hold of it at the least: so the number does not go up while
  // they are only starting. Never below those that work, whose tests take a lot for a moment.
  const free = computer.freeMemory + working * AGENT_AT_LEAST - KEEP_FREE - (toGoUp ? SPARE_MEMORY : 0);
  return smallest([
    computerFits(computer),
    allowanceFits(facts, toGoUp ? SPARE_PERCENT : 0),
    { agents: Math.max(working, fits(free)), why: "free_memory" },
  ]);
}

// For the screen. `fits`: what the computer is big enough for, also when the user chose another number.
export type AgentsAtOnce = {
  setting: AgentsSetting;
  now: number;
  why: CountReason;
  working: number;
  fits: number;
  most: number;
};

export type AgentCount = {
  // Works the number out anew. Never throws: without an answer the number stays as it is.
  look: (working: number) => number;
  set: (setting: AgentsSetting) => void;
  view: (working: number) => AgentsAtOnce;
};

export type AgentCountOptions = {
  usesClaude?: () => boolean;
  others?: () => number; // set by the task runner
  // Only for tests.
  setting?: AgentsSetting; // until the user chooses one, in place of "auto"
  computer?: () => Computer;
};

export function createAgentCount(db: Database, options: AgentCountOptions = {}): AgentCount {
  const computer = options.computer ?? readComputer;
  let setting = savedAgentsSetting(db) ?? options.setting ?? "auto";
  let last: Count | null = null; // of "auto"

  function lookAuto(working: number): Count {
    const usesClaude = options.usesClaude?.() ?? true;
    const others = options.others?.() ?? 0;
    const facts = { computer: computer(), allowance: readAllowance(db), working, usesClaude, others };
    const down = automaticCount(facts);
    const up = automaticCount(facts, true);
    if (last === null || last.agents >= down.agents) return down;
    // In between: it stays, and what holds it back is what is missing for more.
    return { agents: Math.max(last.agents, up.agents), why: up.why };
  }

  function look(working: number): number {
    if (setting !== "auto") return setting;
    try {
      last = lookAuto(working);
    } catch (err) {
      console.error(`could not work out how many agents can work at once: ${shortReason(err)}`);
    }
    return last?.agents ?? 1;
  }

  return {
    look,
    set(next) {
      if (next === setting) return;
      saveAgentsSetting(db, next);
      setting = next;
      last = null;
    },
    view(working) {
      const isAuto = setting === "auto";
      // While nothing works nobody has looked for a while. While something does, this is what counts now.
      const now = working === 0 || last === null ? look(working) : last.agents;
      return {
        setting,
        now: isAuto ? now : Number(setting),
        why: isAuto ? (last?.why ?? "memory") : "chosen",
        working,
        fits: computerFits(computer()).agents,
        most: MOST_AGENTS,
      };
    },
  };
}
