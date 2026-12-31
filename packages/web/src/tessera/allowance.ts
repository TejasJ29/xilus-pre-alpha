// The Claude allowance on screen: the bar during a pause or while work waits for Continue, the two limits
// in the settings, and what the user is told. No drawing and no requests here.

export type WindowName = "five_hour" | "seven_day";
export const WINDOW_NAMES: [WindowName, string][] = [
  ["five_hour", "5-hour"],
  ["seven_day", "weekly"],
];
export type Limits = Record<WindowName, number | null>;

// GET /api/allowance.
export type Allowance = {
  windows: { window: string; percent: number | null; seenAt: string }[];
  limits: Limits;
  pause: { window: WindowName; percent: number | null; limit: number | null; until: string } | null;
};

export type Paused = { until: string; goesOn?: string; why?: string | null };

export const GO_ON_QUESTION =
  "Use more of your Claude allowance? Your limits will not stop work again until the allowance starts anew. Claude itself can still refuse.";
export const STOPS_NOW = "This stops your agents now. Their files are kept.";
export const OFF_MEANS = "Off: only Claude itself can then stop the work.";

const nameOf = (window: WindowName) => (window === "five_hour" ? "5-hour" : "weekly");

// The user's own time. With the day when it is not today, because a weekly pause can last days.
export function formatUntil(iso: string, now = Date.now()): string | null {
  const until = new Date(iso);
  if (Number.isNaN(until.getTime())) return null;
  const isToday = until.toDateString() === new Date(now).toDateString();
  return until.toLocaleString([], {
    ...(isToday ? {} : { weekday: "short", day: "numeric", month: "short" }),
    hour: "2-digit",
    minute: "2-digit",
  });
}

// The server writes times in UTC, which would differ from the ones on this page.
export const inLocalTime = (text: string, now = Date.now()): string =>
  text.replace(
    /\b(\d{4}-\d\d-\d\d) (\d\d:\d\d) UTC\b/g,
    (whole, day: string, time: string) => formatUntil(`${day}T${time}:00Z`, now) ?? whole,
  );

// The line on a paused card: how this work goes on.
export function pausedLine({ until, goesOn, why }: Paused, now = Date.now()): string {
  if (goesOn === "try_again") return `Paused, and cannot go on: ${why ?? "press Try again."}`;
  const time = formatUntil(until, now);
  const paused = `Paused${time === null ? "" : ` until ${time}`}: your Claude allowance is running low.`;
  if (why) return `Paused, and cannot go on yet: ${why}`;
  if (goesOn === "by_itself") return `${paused} It goes on by itself.`;
  return goesOn === "on_continue" ? `${paused} It waits for Continue.` : paused;
}

export type Bar = { kind: "paused"; text: string } | { kind: "waiting"; text: string } | null;

export function barOf(allowance: Allowance | null, waiting: number, now = Date.now()): Bar {
  const pause = allowance?.pause;
  if (pause) {
    const { window, percent, limit, until } = pause;
    // Below the user's limit there is only a pause if Claude itself refused (pauseText on the server).
    const cause =
      percent !== null && limit !== null && percent >= limit
        ? `${Math.floor(percent)}% of your ${nameOf(window)} allowance is used; your limit is ${limit}%.`
        : `Claude refused to go on. (${nameOf(window)} allowance)`;
    const time = formatUntil(until, now) ?? "an unknown time";
    return { kind: "paused", text: `Your Claude agents are paused until ${time}. ${cause}` };
  }
  if (waiting === 0) return null;
  const work = waiting === 1 ? "1 piece of work is" : `${waiting} pieces of work are`;
  return { kind: "waiting", text: `${work} waiting.` };
}

type RunLike = {
  id: string;
  title: string;
  plan: {
    liveTasks?: { id: string; goal: string; paused: Paused | null }[];
    final?: { paused: Paused | null } | null;
  };
};

// How many tasks and plan checks wait for the user's Continue.
export function waitingWork(runs: RunLike[]): number {
  const all = runs.flatMap(({ plan }) => [
    ...(plan.liveTasks ?? []).map((task) => task.paused),
    plan.final?.paused ?? null,
  ]);
  return all.filter((paused) => paused?.goesOn === "on_continue").length;
}

// The reply of POST /api/continue, in words. The server sends ids; the user knows the goals.
export function continueSummary(data: unknown, runs: RunLike[]) {
  const { goingOn, plans, cannot } = data as {
    goingOn: string[];
    plans: string[];
    cannot: { id: string; kind: "task" | "plan"; reason: string }[];
  };
  const count = goingOn.length + plans.length;
  const tasks = runs.flatMap((run) => run.plan.liveTasks ?? []);
  return {
    text: count === 1 ? "1 piece of work goes on." : `${count} pieces of work go on.`,
    cannot: cannot.map(({ id, kind, reason }) => ({
      name:
        kind === "plan"
          ? `The check of the plan "${runs.find((run) => run.id === id)?.title ?? "unknown"}"`
          : (tasks.find((task) => task.id === id)?.goal ?? "A task"),
      reason,
    })),
  };
}

// What is typed in the settings for one window.
export type LimitField = { text: string; off: boolean };
export type LimitDraft = Record<WindowName, LimitField>;

export function draftOf({ five_hour, seven_day }: Limits): LimitDraft {
  const field = (limit: number | null) => ({
    text: limit === null ? "" : String(limit),
    off: limit === null,
  });
  return { five_hour: field(five_hour), seven_day: field(seven_day) };
}

// Undefined: not a limit the server takes.
function parseLimit({ text, off }: LimitField): number | null | undefined {
  if (off) return null;
  const trimmed = text.trim();
  const value = Number(trimmed);
  return /^\d{1,3}$/.test(trimmed) && value >= 10 && value <= 100 ? value : undefined;
}

export function limitsFrom(draft: LimitDraft): { ok: true; limits: Limits } | { ok: false; problem: string } {
  const five_hour = parseLimit(draft.five_hour);
  const seven_day = parseLimit(draft.seven_day);
  if (five_hour === undefined || seven_day === undefined) {
    const name = five_hour === undefined ? "5-hour" : "weekly";
    return { ok: false, problem: `The ${name} limit must be a whole number from 10 to 100, or off.` };
  }
  return { ok: true, limits: { five_hour, seven_day } };
}

export const percentOf = (allowance: Allowance, window: WindowName) =>
  allowance.windows.find((reading) => reading.window === window)?.percent ?? null;

// True if a changed limit is already reached, so that saving it pauses the agents.
export function stopsNow(allowance: Allowance, next: Limits): boolean {
  return WINDOW_NAMES.some(([window]) => {
    const limit = next[window];
    const used = percentOf(allowance, window);
    return limit !== null && limit !== allowance.limits[window] && used !== null && used >= limit;
  });
}
