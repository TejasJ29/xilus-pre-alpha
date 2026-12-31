// The words of the report about one job (GET /api/plans/:id/report), and of the guess before a job begins
// (GET /api/usual-step). Rules only: drawn by job-report-view.js.
import { shortCount } from "./usage.ts";

type RefusedBy = "checks" | "reviewer" | "lead" | "you";
export type JobReport = {
  title: string;
  end: "merged" | "undone" | "dropped" | null;
  startedAt: string | null;
  endedAt: string | null;
  steps: {
    id: string;
    title: string;
    status: string;
    agents: string[];
    tries: number;
    workedMs: number;
    written: number;
    refusals: { by: RefusedBy; times: number }[];
  }[];
  lastCheckRefusals: number;
  workers: {
    name: string;
    isBuilder: boolean;
    runs: number;
    steps: number;
    firstTry: number;
    read: number;
    written: number;
  }[];
  tokens: { read: number; written: number };
  runsWithoutUsage: number;
  limits: { window: "five_hour" | "seven_day"; used: number }[];
};
export type UsualStep = { jobs: number; workedMs: number; fiveHour: number | null };

export type Fact = { name: string; text: string; more: string | null };
export type Row = { key: string; name: string; about: string; time: string; share: number | null };

const MINUTE = 60_000;
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
const listOf = new Intl.ListFormat("en", { style: "long", type: "conjunction" });
const timesOf = (count: number) => (count === 1 ? "once" : count === 2 ? "twice" : `${count} times`);

export function lengthOf(ms: number): string {
  const minutes = Math.round(ms / MINUTE);
  if (minutes < 1) return "under a minute";
  const [hours, rest] = [Math.floor(minutes / 60), minutes % 60];
  if (hours === 0) return `${minutes} min`;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

const WHO = { checks: "the checks", reviewer: "the reviewer", lead: "the Lead", you: "you" };
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function refusalsText(refusals: JobReport["steps"][number]["refusals"]): string | null {
  if (refusals.length === 0) return null;
  const parts = refusals.map(({ by, times }) => `${WHO[by]} ${timesOf(times)}`);
  return `Sent back by ${listOf.format(parts)}`;
}

const STATES: Record<string, string> = { cancelled: "Cancelled", blocked: "Stuck", done: "" };
// In one line: who made it, and what was not smooth.
function aboutStep({ agents, status, refusals, tries }: JobReport["steps"][number]): string {
  const state = STATES[status] ?? "Not finished";
  const who = agents.length > 1 ? `${agents.slice(0, -1).join(", ")}, then ${agents.at(-1)}` : agents[0];
  const trouble = refusalsText(refusals) ?? (tries > 1 ? `Took ${tries} tries` : null);
  return [state, who, trouble].filter(Boolean).join(". ");
}

const shareOf = (part: number, all: number) => (all === 0 ? null : Math.round((part / all) * 100));

export const stepRows = ({ steps, tokens }: JobReport): Row[] =>
  steps.map((step) => ({
    key: step.id,
    name: step.title,
    about: aboutStep(step),
    time: step.workedMs === 0 ? "" : lengthOf(step.workedMs),
    share: shareOf(step.written, tokens.written),
  }));

export const workerRows = ({ workers, tokens }: JobReport): Row[] =>
  workers.map(({ name, isBuilder, steps, firstTry, runs, written }) => ({
    key: name,
    name,
    about: isBuilder
      ? `${plural(steps, "finished step")}, ${firstTry} at the first try`
      : plural(runs, "run"),
    time: "",
    share: shareOf(written, tokens.written),
  }));

const clock = (at: string) => new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const ENDS = { merged: "In your project", undone: "Taken out of your project again", dropped: "Given up" };
const WINDOWS = { five_hour: "5-hour limit", seven_day: "weekly limit" };

export function factsOf(report: JobReport): Fact[] {
  const { startedAt, endedAt, end, steps, tokens, limits, runsWithoutUsage, lastCheckRefusals } = report;
  if (startedAt === null) return [{ name: "Time", text: "It has not begun yet", more: null }];
  const built = steps.reduce((all, { workedMs }) => all + workedMs, 0);
  const facts: (Fact | null)[] = [
    {
      name: "Time",
      text:
        endedAt === null
          ? `Began at ${clock(startedAt)}, and is not over`
          : capital(lengthOf(Date.parse(endedAt) - Date.parse(startedAt))),
      more: `${capital(lengthOf(built))} of building, all steps added up`,
    },
    end === null ? null : { name: "End", text: ENDS[end], more: null },
    limits.length === 0
      ? null
      : {
          name: "Claude",
          text: limits.map(({ window, used }) => `${capital(WINDOWS[window])} up by ${used}%`).join(", "),
          more: "Whatever else you did with Claude in that time is in it too",
        },
    {
      name: "Tokens",
      text: `${shortCount(tokens.written)} written, ${shortCount(tokens.read)} read`,
      more:
        runsWithoutUsage === 0
          ? null
          : `${plural(runsWithoutUsage, "run")} did not say how much, so it was more`,
    },
    lastCheckRefusals === 0
      ? null
      : { name: "Last check", text: `Refused the whole ${timesOf(lastCheckRefusals)}`, more: null },
  ];
  return facts.filter((fact) => fact !== null);
}

// Before Start. Rounded, because it is a guess. Null: there is no job yet to judge by.
export function guessText(usual: UsualStep | null, steps: number): string | null {
  if (usual === null || steps === 0) return null;
  const minutes = (usual.workedMs * steps) / MINUTE;
  const rounded = minutes > 10 ? Math.round(minutes / 5) * 5 : Math.max(1, Math.round(minutes));
  const percent = usual.fiveHour === null ? 0 : Math.round(usual.fiveHour * steps);
  const limit =
    percent < 1
      ? ""
      : percent > 100
        ? " and more than one 5-hour limit"
        : ` and ${percent}% of your 5-hour limit`;
  const last = usual.jobs === 1 ? "last job" : `last ${usual.jobs} jobs`;
  return `Roughly ${lengthOf(rounded * MINUTE)} of building${limit}, going by your ${last}`;
}
