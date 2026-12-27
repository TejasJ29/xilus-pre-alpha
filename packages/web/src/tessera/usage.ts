// What the menu "AI usage" in the sidebar says about each AI: how much of the limits of the user's plan is
// used, and the tokens of the last day. No drawing and no requests here.
import { formatUntil, type Allowance } from "./allowance.ts";
import { timeAgo } from "./runs.ts";

// GET /api/usage/tools. The server sends the AIs that can work, have a job, or worked in the last day.
export type ToolUsage = {
  id: string;
  name: string;
  limits: {
    minutes: number;
    name: string | null;
    percent: number | null; // null: the limit was reached, and no number came with it
    resetsAt: string | null;
    seenAt: string;
  }[];
  day: { read: number; written: number };
};

export type Meter = { label: string; percent: number | null; hint: string; isPaused: boolean };
export type UsageCard = { id: string; name: string; meters: Meter[]; tokens: string; note: string };

const [HOUR, DAY] = [60, 24 * 60];
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

// How long a limit lasts, in words. Tools round them, so a week need not be exactly one.
export function lengthOf(minutes: number): string {
  if (Math.abs(minutes - 7 * DAY) <= HOUR) return "Week";
  if (minutes >= 28 * DAY && minutes <= 31 * DAY) return "Month";
  if (minutes >= 2 * DAY) return plural(Math.round(minutes / DAY), "day");
  if (minutes >= HOUR) return plural(Math.round(minutes / HOUR), "hour");
  return plural(minutes, "minute");
}

export function shortCount(count: number): string {
  const inUnit = (value: number) =>
    value < 10 ? value.toFixed(1).replace(/\.0$/, "") : String(Math.floor(value));
  if (count >= 1_000_000) return `${inUnit(count / 1_000_000)}M`;
  return count >= 1000 ? `${inUnit(count / 1000)}k` : String(count);
}

// Why there is no percentage yet, or that there never will be one.
const NO_LIMITS: Record<string, string> = {
  claude: "Its limits show here once a Claude agent has run.",
  codex: "Its limits show here once Codex has worked with a ChatGPT plan. An API key has none.",
};

const HAS_RUN = "No limit is known now. With an API key there is none.";
const OLD_MS = 15 * 60_000; // so much older than the newest, and the number says it itself

const isPausedBy = (tool: string, minutes: number, pause: Allowance["pause"] | undefined) =>
  tool === "claude" && pause != null && (pause.window === "five_hour") === (minutes === 5 * HOUR);

export function usageCards(
  tools: ToolUsage[],
  pause: Allowance["pause"] | undefined,
  now = Date.now(),
): UsageCard[] {
  return tools.map(({ id, name, limits, day }) => {
    const newest = Math.max(...limits.map(({ seenAt }) => Date.parse(seenAt)));
    const hasRun = day.read + day.written > 0;
    return {
      id,
      name,
      meters: limits.map((limit) => {
        const reset = limit.resetsAt === null ? null : formatUntil(limit.resetsAt, now);
        return {
          label: `${lengthOf(limit.minutes)}${limit.name === null ? "" : ` (${limit.name})`}${newest - Date.parse(limit.seenAt) > OLD_MS ? `, ${timeAgo(limit.seenAt, now)}` : ""}`,
          percent: limit.percent === null ? null : Math.round(limit.percent),
          hint: reset === null ? "" : `Starts anew ${reset}`,
          isPaused: isPausedBy(id, limit.minutes, pause),
        };
      }),
      tokens: !hasRun
        ? "Nothing used here in the last 24 hours."
        : `Last 24 hours: ${shortCount(day.read)} tokens read, ${shortCount(day.written)} written.`,
      note: Number.isFinite(newest)
        ? `Measured ${timeAgo(new Date(newest).toISOString(), now).toLowerCase()}.`
        : Object.hasOwn(NO_LIMITS, id)
          ? hasRun
            ? HAS_RUN
            : NO_LIMITS[id]!
          : `${name} does not say how much of a limit is used.`,
    };
  });
}

// Beside the title while the menu is closed: the fullest limit of each AI.
export function usageSummary(cards: UsageCard[]): string {
  const parts = cards.flatMap(({ name, meters }) => {
    const known = meters.flatMap(({ percent }) => (percent === null ? [] : [percent]));
    return known.length === 0 ? [] : [`${name.split(" ")[0]} ${Math.max(...known)}%`];
  });
  return parts.join(" · ");
}
