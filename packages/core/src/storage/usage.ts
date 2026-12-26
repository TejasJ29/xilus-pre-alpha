// Counts the usage already saved in usage_recorded events. Read-only: it stops nothing and sets no
// limit. The raw SQL stays in this storage folder, as the rest of the app requires.
import type { Database } from "./db.ts";

export type UsageTotals = {
  // Runs that reported their usage, which they do at their end. A run that was stopped, ran out of
  // time or crashed reports nothing, so real use can be higher than these numbers.
  reportedRuns: number;
  failedRuns: number;
  // Runs with no usable token number: the usage was missing, broken, or cut because it was too big.
  runsWithoutUsage: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  // The CLI's own estimate, not a bill: it is what Claude Code reported for the run.
  costUsd: number;
};

export type AgentUsage = UsageTotals & { agentId: string | null };
export type TaskUsage = UsageTotals & { taskId: string };

export type UsageSummary = UsageTotals & { byAgent: AgentUsage[]; byTask: TaskUsage[] };

export type UsageWindow = { since: string; until: string }; // ISO 8601, UTC

// The per-task list shows only the heaviest tasks, so it stays small for a long window.
const MAX_TASKS = 50;

function emptyTotals(): UsageTotals {
  return {
    reportedRuns: 0,
    failedRuns: 0,
    runsWithoutUsage: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0,
  };
}

// Payloads are untrusted: only a sensible number counts, anything else counts as 0. The upper limits
// are far above any real run; without them a few huge numbers could make every total useless.
const MAX_TOKENS = 1e12;
const MAX_COST_USD = 1e6;

function isTokens(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 0 && (value as number) <= MAX_TOKENS;
}

const tokensOf = (value: unknown) => (isTokens(value) ? value : 0);
const costOf = (value: unknown) =>
  typeof value === "number" && value >= 0 && value <= MAX_COST_USD ? value : 0;

// Chats and planning runs are logged under "chat:<id>" and "plan:<id>". They are not tasks: they
// count in the totals and per agent only.
const isTaskId = (id: string) => !/^(?:chat|plan):/.test(id);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// A row whose text is not JSON counts as a run without usage, rather than failing the whole count.
function parsePayload(text: unknown): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(String(text));
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

// Adds one run to a total. A run saves its usage once; if a run ever reported twice, it would count
// twice (no agent of this app does that today). The token field names are the ones Claude Code reports.
function addRun(total: UsageTotals, payload: Record<string, unknown>): void {
  total.reportedRuns++;
  if (payload.isError === true) total.failedRuns++;
  const usage = isRecord(payload.usage) ? payload.usage : {};
  const tokenFields = [
    usage.input_tokens,
    usage.output_tokens,
    usage.cache_read_input_tokens,
    usage.cache_creation_input_tokens,
  ];
  if (!tokenFields.some(isTokens)) total.runsWithoutUsage++;
  total.inputTokens += tokensOf(usage.input_tokens);
  total.outputTokens += tokensOf(usage.output_tokens);
  total.cacheReadTokens += tokensOf(usage.cache_read_input_tokens);
  total.cacheWriteTokens += tokensOf(usage.cache_creation_input_tokens);
  total.costUsd += costOf(payload.costUsd);
}

// The entry for a key, made on first use.
function entryFor<K>(map: Map<K, UsageTotals>, key: K): UsageTotals {
  let entry = map.get(key);
  if (entry === undefined) {
    entry = emptyTotals();
    map.set(key, entry);
  }
  return entry;
}

// Heaviest output first; ties go by id, so the order is always the same.
function heaviestFirst<T extends UsageTotals>(list: T[], idOf: (item: T) => string): T[] {
  return list.sort((a, b) => {
    if (b.outputTokens !== a.outputTokens) return b.outputTokens - a.outputTokens;
    const x = idOf(a);
    const y = idOf(b);
    return x < y ? -1 : x > y ? 1 : 0;
  });
}

// The usage of every run whose usage was saved (at its end) in [since, until). The window is half-open, so a run at
// exactly `until` belongs to the next window.
export function usageSummary(db: Database, window: UsageWindow): UsageSummary {
  const rows = db
    .prepare(
      `SELECT agent_id, task_id, payload FROM events
       WHERE type = 'usage_recorded' AND timestamp >= ? AND timestamp < ?
       ORDER BY id`,
    )
    .all(window.since, window.until);

  const total = emptyTotals();
  const agents = new Map<string | null, UsageTotals>();
  const tasks = new Map<string, UsageTotals>();
  for (const row of rows) {
    const agentId = row.agent_id === null ? null : String(row.agent_id);
    const taskId = row.task_id === null ? null : String(row.task_id);
    const payload = parsePayload(row.payload);
    addRun(total, payload);
    addRun(entryFor(agents, agentId), payload);
    if (taskId !== null && isTaskId(taskId)) addRun(entryFor(tasks, taskId), payload);
  }

  const byAgent = heaviestFirst(
    [...agents].map(([agentId, totals]) => ({ agentId, ...totals })),
    (agent) => agent.agentId ?? "",
  );
  const byTask = heaviestFirst(
    [...tasks].map(([taskId, totals]) => ({ taskId, ...totals })),
    (task) => task.taskId,
  ).slice(0, MAX_TASKS);
  return { ...total, byAgent, byTask };
}
