// The report about one job: how long it took, what it used, what went wrong, and who did what. Everything is
// counted from the log. What the log does not know is not guessed.
import { agentName, titleOf } from "../decisions/words.ts";
import { checksLine } from "../run/step-log.ts";
import type { Database } from "../storage/db.ts";
import type { StoredEvent } from "../storage/events.ts";
import {
  jobEvents,
  lastMergedPlans,
  limitReadings,
  type JobStep,
  type LimitReading,
} from "../storage/job-report.ts";
import { planLogId } from "../storage/plan-final.ts";

export type RefusedBy = "checks" | "reviewer" | "lead" | "you";
export type Refusals = { by: RefusedBy; times: number }[];
export type Tokens = { read: number; written: number };
export type StepReport = {
  id: string;
  title: string;
  status: string;
  agents: string[]; // the names of all that worked on it, the first one first
  tries: number; // how often work was handed in or given up
  workedMs: number; // while an agent built it, without checks and waiting
  written: number; // tokens, by everybody who worked on this step
  refusals: Refusals;
};
export type Worker = Tokens & {
  name: string;
  isBuilder: boolean;
  runs: number;
  steps: number; // done ones that it finished; for a builder only
  firstTry: number; // those that nobody sent back
};
export type LimitUse = { window: "five_hour" | "seven_day"; used: number };
export type JobReport = {
  title: string;
  end: "merged" | "undone" | "dropped" | null; // null: it is not over
  startedAt: string | null;
  endedAt: string | null;
  steps: StepReport[];
  lastCheckRefusals: number;
  workers: Worker[];
  tokens: Tokens;
  runsWithoutUsage: number; // stopped or cut off, so they are missing in the tokens
  limits: LimitUse[]; // how far Claude's limits rose meanwhile, whatever used them
};

const JOB_NAMES = new Map([
  ["lead", "The Lead"],
  ["reviewer", "The reviewer"],
  ["teammate", "Help between agents"],
  ["shadow", "The skill picker"],
]);
const nameOf = (id: string) => JOB_NAMES.get(id) ?? agentName(id);

const MAX_TOKENS = 1e12; // far above any real run: a broken number must not spoil the sum
const tokensIn = (value: unknown) =>
  typeof value === "number" && value >= 0 && value <= MAX_TOKENS ? value : null;

// Null: the run reported nothing that can be used.
function tokensOf({ usage }: Record<string, unknown>): Tokens | null {
  const said = (typeof usage === "object" && usage !== null ? usage : {}) as Record<string, unknown>;
  const written = tokensIn(said.output_tokens);
  const read = [said.input_tokens, said.cache_read_input_tokens, said.cache_creation_input_tokens].map(
    tokensIn,
  );
  if (written === null && read.every((one) => one === null)) return null;
  return { written: written ?? 0, read: read.reduce<number>((sum, one) => sum + (one ?? 0), 0) };
}

function groupsOf(events: StoredEvent[], keyOf: (event: StoredEvent) => string | null) {
  const groups = new Map<string, StoredEvent[]>();
  for (const event of events) {
    const key = keyOf(event) ?? "";
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [event]);
    else group.push(event);
  }
  return groups;
}

const sum = (list: Tokens[]): Tokens => ({
  read: list.reduce((all, { read }) => all + read, 0),
  written: list.reduce((all, { written }) => all + written, 0),
});

// The same event without a "from" only holds what the user said about a step that is stuck.
const isSentBack = ({ type, payload }: Pick<StoredEvent, "type" | "payload">) =>
  type === "rejected" && payload.from === "review";

function refusedBy({ type, payload }: StoredEvent): RefusedBy | null {
  if (type === "gate_result") return checksLine(payload)?.kind === "checks-refused" ? "checks" : null;
  if (type === "review_result") return payload.verdict === "fail" ? "reviewer" : null;
  if (type === "lead_decision") return payload.decision === "change" ? "lead" : null;
  return isSentBack({ type, payload }) ? "you" : null;
}

function refusalsOf(events: StoredEvent[]): Refusals {
  const times = new Map<RefusedBy, number>();
  for (const event of events) {
    const by = refusedBy(event);
    if (by !== null) times.set(by, (times.get(by) ?? 0) + 1);
  }
  return [...times].map(([by, count]) => ({ by, times: count }));
}

const isBegin = (event: StoredEvent) =>
  event.type === "task_started" ||
  isSentBack(event) ||
  (event.type === "review_result" && typeof event.payload.round === "number");
const ENDS = new Set(["task_submitted", "task_blocked", "task_cancelled"]);

// From each begin to the next end. A try that still goes on, or whose end was never saved, is not counted.
function triesOf(events: StoredEvent[]): { tries: number; workedMs: number } {
  let [begun, tries, workedMs]: [number | null, number, number] = [null, 0, 0];
  for (const event of events) {
    if (isBegin(event)) begun ??= Date.parse(event.timestamp);
    if (!ENDS.has(event.type) || begun === null) continue;
    // Refused once too often: it was not worked on again.
    const isNoTry = event.type === "task_blocked" && event.payload.from === "review";
    if (isNoTry) begun = null;
    if (begun === null) continue;
    tries += 1;
    workedMs += Math.max(0, Date.parse(event.timestamp) - begun);
    begun = null;
  }
  return { tries, workedMs };
}

function agentsOf({ agentId }: JobStep, events: StoredEvent[]): string[] {
  const before = events.flatMap(({ type, payload }) =>
    type === "agent_changed" && typeof payload.from === "string" ? [payload.from] : [],
  );
  return [...new Set([...before, agentId])].filter((id) => id !== "").map(nameOf);
}

function stepReport(step: JobStep, events: StoredEvent[]): StepReport {
  const used = events.flatMap(({ type, payload }) =>
    type === "usage_recorded" ? (tokensOf(payload) ?? []) : [],
  );
  return {
    id: step.id,
    title: titleOf(step.goal) ?? "A step",
    status: step.status,
    agents: agentsOf(step, events),
    ...triesOf(events),
    written: sum(used).written,
    refusals: refusalsOf(events),
  };
}

function workersOf(steps: JobStep[], reports: StepReport[], events: StoredEvent[]): Worker[] {
  const runs = groupsOf(
    events.filter(({ type }) => type === "usage_recorded"),
    ({ agentId }) => agentId,
  );
  const ids = new Set([...steps.map(({ agentId }) => agentId), ...runs.keys()]);
  return [...ids]
    .filter((id) => id !== "")
    .map((id): Worker => {
      const own = runs.get(id) ?? [];
      const finished = reports.filter(
        (_, at) => steps.at(at)?.agentId === id && steps.at(at)?.status === "done",
      );
      return {
        name: nameOf(id),
        isBuilder: !JOB_NAMES.has(id),
        runs: own.length,
        ...sum(own.flatMap(({ payload }) => tokensOf(payload) ?? [])),
        steps: finished.length,
        firstTry: finished.filter(({ tries, refusals }) => tries <= 1 && refusals.length === 0).length,
      };
    })
    .sort((a, b) => b.written - a.written);
}

const SAME_RESET_MS = 10 * 60_000; // Claude rounds these times
const isSameWindow = (a: LimitReading, b: LimitReading) =>
  Math.abs(Date.parse(a.resetsAt) - Date.parse(b.resetsAt)) <= SAME_RESET_MS;

// How far it rose. After a reset it begins at nothing again. Null: too little is known.
export function riseOf(readings: LimitReading[]): number | null {
  if (readings.length < 2) return null;
  let used = 0;
  readings.forEach((next, at) => {
    const last = readings.at(at - 1);
    if (at === 0 || last === undefined) return;
    used += isSameWindow(last, next) ? Math.max(0, next.percent - last.percent) : next.percent;
  });
  return Math.round(used * 10) / 10;
}

function limitsOf(db: Database, since: string, until: string): LimitUse[] {
  return (["five_hour", "seven_day"] as const).flatMap((window) => {
    const used = riseOf(limitReadings(db, window, { since, until }));
    return used === null ? [] : [{ window, used }];
  });
}

const END_OF = new Map([
  ["plan_merged", "merged"],
  ["plan_undone", "undone"],
  ["plan_dropped", "dropped"],
] as const);

// Null: there is no such plan.
export function readJobReport(db: Database, planId: string): JobReport | null {
  const job = jobEvents(db, planId);
  if (job === null) return null;
  const { goal, steps, events } = job;
  const byTask = groupsOf(events, ({ taskId }) => taskId);
  const ofPlan = byTask.get(planLogId(planId)) ?? [];
  const reports = steps.map((step) => stepReport(step, byTask.get(step.id) ?? []));
  const start = events.find(({ type }) => type === "plan_started" || type === "task_started") ?? null;
  // Taking it out again later is news, but the job was over when it came in.
  const closing = ofPlan.filter(({ type }) => END_OF.has(type as "plan_merged"));
  const usage = events.filter(({ type }) => type === "usage_recorded");
  const until = closing[0]?.timestamp ?? events.at(-1)?.timestamp;
  return {
    title: titleOf(goal) ?? "A job",
    end: END_OF.get(closing.at(-1)?.type as "plan_merged") ?? null,
    startedAt: start?.timestamp ?? null,
    endedAt: closing[0]?.timestamp ?? null,
    steps: reports,
    lastCheckRefusals: ofPlan.filter(
      ({ type, payload }) => type === "plan_check_failed" && typeof payload.from === "string",
    ).length,
    workers: workersOf(steps, reports, events),
    tokens: sum(usage.flatMap(({ payload }) => tokensOf(payload) ?? [])),
    runsWithoutUsage: usage.filter(({ payload }) => tokensOf(payload) === null).length,
    limits: start === null || until === undefined ? [] : limitsOf(db, start.timestamp, until),
  };
}

// What a step usually costs, judged by the last jobs. Null: there is nothing to judge by.
export type UsualStep = { jobs: number; workedMs: number; fiveHour: number | null };
const JOBS_LOOKED_AT = 5;

function middleOf(numbers: number[]): number | null {
  const sorted = numbers.toSorted((a, b) => a - b);
  const [low, high] = [sorted.at((sorted.length - 1) >> 1), sorted.at(sorted.length >> 1)];
  return low === undefined || high === undefined ? null : (low + high) / 2;
}

export function usualStep(db: Database): UsualStep | null {
  const jobs = lastMergedPlans(db, JOBS_LOOKED_AT).flatMap((planId) => {
    const report = readJobReport(db, planId);
    const done = report?.steps.filter(({ workedMs }) => workedMs > 0) ?? [];
    return report === null || done.length === 0 ? [] : [{ report, done }];
  });
  const workedMs = middleOf(jobs.flatMap(({ done }) => done.map((step) => step.workedMs)));
  if (workedMs === null) return null;
  const rises = jobs.flatMap(({ report, done }) =>
    report.limits.flatMap(({ window, used }) => (window === "five_hour" ? [used / done.length] : [])),
  );
  return { jobs: jobs.length, workedMs, fiveHour: middleOf(rises) };
}
