// What the agents used: GET /api/usage?days=1..90, and when each part of the allowance starts anew.
import { formatUntil, type Allowance, type WindowName } from "../../tessera/allowance.ts";
import { agentOf } from "../../tessera/runs.ts";

type Counts = {
  reportedRuns: number;
  failedRuns: number;
  runsWithoutUsage: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
};
export type Usage = Counts & { byAgent: (Counts & { agentId: string })[] };

export type UsageRow = { name: string; runs: string; read: string; written: string; cost: string };

const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const money = new Intl.NumberFormat("en", { style: "currency", currency: "USD" });

const NAMES = new Map([
  ["lead", "Lead"],
  ["reviewer", "Reviewer"],
  ["chat", "Just talk"],
  ["shadow", "Picking skills"], // chooses the advice an agent gets along
]);
const nameOf = (id: string) => NAMES.get(id) ?? (agentOf(id).agent === "Agent" ? id : agentOf(id).agentLabel);

const rowOf = (name: string, counts: Counts): UsageRow => ({
  name,
  runs: `${counts.reportedRuns}${counts.failedRuns > 0 ? `, ${counts.failedRuns} failed` : ""}`,
  read: compact.format(counts.inputTokens + counts.cacheReadTokens + counts.cacheWriteTokens),
  written: compact.format(counts.outputTokens),
  cost: money.format(counts.costUsd),
});

// `others`: tools of other companies that worked too. The allowance of Claude does not count them.
export type UsageTable = { rows: UsageRow[]; total: UsageRow; unknown: number; others: string[] };

const otherTool = (agentId: string): string[] => {
  const { agent } = agentOf(agentId);
  return agent === "Claude" || agent === "Agent" ? [] : [agent];
};

// Null: nothing has run in that time.
export function usageRows(usage: Usage): UsageTable | null {
  if (usage.reportedRuns + usage.runsWithoutUsage === 0) return null;
  return {
    rows: usage.byAgent
      .toSorted((a, b) => b.costUsd - a.costUsd)
      .map((counts) => rowOf(nameOf(counts.agentId), counts)),
    total: rowOf("Together", usage),
    unknown: usage.runsWithoutUsage,
    others: [...new Set(usage.byAgent.flatMap(({ agentId }) => otherTool(agentId)))],
  };
}

// The page's own type of the allowance leaves this field out, so it is read with care.
export function startsAnew(allowance: Allowance, window: WindowName, now = Date.now()): string | null {
  const reading: object | undefined = allowance.windows.find((one) => one.window === window);
  const at: unknown = reading && new Map(Object.entries(reading)).get("resetsAt");
  if (typeof at !== "string" || Date.parse(at) <= now) return null;
  return formatUntil(at, now);
}
