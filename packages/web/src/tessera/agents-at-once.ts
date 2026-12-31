// How many agents work at the same time: the setting and what the page says about it. No drawing and no
// requests here.

// GET and PUT /api/agents-at-once. The server works everything out; the page only says it.
export type AgentsAtOnce = {
  setting: "auto" | number;
  now: number;
  why: string;
  working: number;
  fits: number; // what the computer is big enough for
  most: number;
};

const REASONS: Record<string, (view: AgentsAtOnce) => string> = {
  chosen: () => ", because you chose that.",
  memory: ({ now }) => `: your computer has memory for ${now}.`,
  free_memory: () => ": other programs use the rest of your computer's memory now.",
  processor: ({ now }) => `: your computer's processor can keep up with ${now}.`,
  allowance: () => ", so that your Claude allowance lasts longer.",
  allowance_unknown: () => ", until a Claude agent has reported how much of your Claude allowance is used.",
  most: () => ", the most this app allows.",
};

// What number counts now, and why.
export function agentsText(view: AgentsAtOnce, isPaused = false): string {
  if (isPaused) return "No Claude agent starts now: your Claude allowance is running low.";
  const { setting, now, why, fits, working } = view;
  const reason = Object.hasOwn(REASONS, why) ? REASONS[why]!(view) : ".";
  const tooMany =
    setting !== "auto" && now > fits
      ? ` Your computer is big enough for about ${fits}, so it can get slow.`
      : "";
  const more = working > now ? ` ${working} still work, and nobody is stopped.` : "";
  return `${now} at once${reason}${tooMany}${more}`;
}

// "2/4": agents that work, and how many can. Null: not known yet.
export const slotsText = (view: AgentsAtOnce | null): string =>
  view === null ? "–" : `${view.working}/${view.now}`;

// Who works right now. During a pause there is no room for more.
export function workingText({ working, now }: AgentsAtOnce, isPaused = false): string {
  if (working === 0) return "Nobody is working right now.";
  const who = `${working} ${working === 1 ? "agent is" : "agents are"} working right now`;
  return now > working && !isPaused ? `${who}, and there is room for ${now - working} more.` : `${who}.`;
}

export function upToText(view: AgentsAtOnce | null): string {
  if (view === null) return "Several agents at once";
  return view.now === 1 ? "One agent at a time" : `Up to ${view.now} agents at once`;
}

// The choices of the setting, as [value, label].
export const agentChoices = ({ most }: AgentsAtOnce): [string, string][] => [
  ["auto", "Automatic"],
  ...Array.from({ length: most }, (_, i): [string, string] => [String(i + 1), String(i + 1)]),
];

// What is sent for the picked choice.
export const settingFrom = (value: string): "auto" | number => (value === "auto" ? "auto" : Number(value));
