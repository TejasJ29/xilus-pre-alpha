// The rules of the decisions page that need no browser: days, rows, news, and the file that can be saved.
// The sentences come from the server (packages/core/src/decisions). Nothing in them is ever an instruction.

export type Decision = {
  id: number;
  at: string;
  who: "lead" | "you" | "app" | "reviewer" | "checks";
  what: string;
  why: string | null; // null: nobody has said why
  about: "step" | "plan" | "end" | "settings";
  step: string | null; // the names as they stand in `what`
  plan: string | null;
  taskId: string | null;
  planId: string | null;
  chatId: string | null;
  steps: { title: string; agent: string; why: string | null }[]; // of a plan: who got which step
};

// ---- What is loaded. `next` and `newest` are what the server is asked with for older and for newer ones.
export type Loaded = { decisions: Decision[]; next: number | null; newest: number | null };

// The news reach down to what is known already, unless a lot has happened: then the list begins anew with them.
export function withNews(list: Loaded, news: Loaded): Loaded {
  if (news.next !== null) return news;
  return {
    decisions: [...news.decisions, ...list.decisions],
    next: list.next,
    newest: news.newest ?? list.newest,
  };
}

export const withOlder = (list: Loaded, older: Loaded): Loaded => ({
  decisions: [...list.decisions, ...older.decisions],
  next: older.next,
  newest: list.newest,
});

// A page that is open for days lets go of the oldest, so that it stays quick. They can be asked for again.
export function shortened(list: Loaded, most: number): Loaded {
  const last = list.decisions[most - 1];
  if (last === undefined || list.decisions.length === most) return list;
  return { ...list, decisions: list.decisions.slice(0, most), next: last.id };
}

// ---- What is shown
// The same thing over and over, such as checks that refuse a step four times, is one row. The newest is first.
export type Row = { key: string; all: [Decision, ...Decision[]] };
export type Day = { key: string; name: string; rows: Row[] };

const isSame = (a: Decision, b: Decision) =>
  a.what === b.what && a.taskId === b.taskId && a.planId === b.planId && a.steps.length === 0;

// In the user's own time.
const dayOf = (at: string | number) => new Date(at).toDateString();
const DAY_MS = 24 * 60 * 60 * 1000;

function dayName(at: string, now: number): string {
  if (dayOf(at) === dayOf(now)) return "Today";
  // From noon, because a day can have 23 hours.
  if (dayOf(at) === dayOf(new Date(now).setHours(12) - DAY_MS)) return "Yesterday";
  const date = new Date(at);
  const isThisYear = date.getFullYear() === new Date(now).getFullYear();
  return date.toLocaleDateString("en-GB", {
    ...{ weekday: "long", day: "numeric", month: "long" },
    ...(isThisYear ? {} : { year: "numeric" }),
  });
}

// Kept, because making one takes longer than drawing a row, and a list can have hundreds of rows.
const TIME = new Intl.DateTimeFormat([], { hour: "2-digit", minute: "2-digit" });
const DATE_AND_TIME = new Intl.DateTimeFormat([], { dateStyle: "long", timeStyle: "short" });
// A date that cannot be read says nothing, and is no reason to show no page.
const written = (format: Intl.DateTimeFormat, at: string) =>
  Number.isNaN(Date.parse(at)) ? "" : format.format(new Date(at));
export const timeOf = (at: string) => written(TIME, at);
export const dateAndTimeOf = (at: string) => written(DATE_AND_TIME, at);

export function daysOf(decisions: Decision[], now = Date.now()): Day[] {
  const days: Day[] = [];
  for (const decision of decisions) {
    const key = dayOf(decision.at);
    if (days.at(-1)?.key !== key) days.push({ key, name: dayName(decision.at, now), rows: [] });
    const { rows } = days.at(-1)!;
    const above = rows.at(-1);
    if (above === undefined || !isSame(above.all[0], decision)) {
      rows.push({ key: String(decision.id), all: [decision] });
      continue;
    }
    above.all.push(decision);
    above.key = String(decision.id); // of the oldest: so it stays the same row when it happens once more
  }
  return days;
}

// Before the name, the name, and after it: so that the name can stand out.
export function partsOf({ what, step, plan }: Decision): [string, string, string] {
  const name = `“${step ?? plan ?? ""}”`;
  const at = what.indexOf(name);
  return at < 0 ? [what, "", ""] : [what.slice(0, at), name, what.slice(at + name.length)];
}

// In a window about one step, its name stands above already. A new step is only named there.
export const withoutName = (decision: Decision): Decision =>
  decision.step === null || decision.what.endsWith(`: “${decision.step}”`)
    ? decision
    : { ...decision, what: decision.what.replace(`“${decision.step}”`, () => "it") };

const MOST_SHOWN = 180;
const LINES_SHOWN = 2;

// The beginning of a reason. `isCut`: there is more to read.
export function shortReason(why: string): { text: string; isCut: boolean } {
  const lines = why.trim().split(/\s*\n\s*/);
  const all = lines.join("\n");
  const start = lines.slice(0, LINES_SHOWN).join("\n");
  const text = start.length <= MOST_SHOWN ? start : start.slice(0, MOST_SHOWN).replace(/\s+\S*$/, "");
  if (text.length === all.length) return { text, isCut: false };
  return { text: `${text.replace(/[\s.,;:]+$/, "")}…`, isCut: true };
}

export type Place = { chatId: string | null; runId: string; taskId: string };

// Where a press leads: the card of the step, of the Lead's plan, or of the finished work. Null: nowhere.
export function placeOf({ about, taskId, planId, chatId }: Decision): Place | null {
  const card = { step: taskId, plan: "lead", end: "final", settings: null }[about];
  return planId === null || card === null ? null : { chatId, runId: planId, taskId: card };
}

// ---- The filter, and what stands there without a decision
export const FILTERS = [
  { who: "", label: "Everyone" },
  { who: "lead", label: "The Lead" },
  { who: "you", label: "You" },
  { who: "app", label: "The app" }, // with its checks and the reviewer
] as const;
export type Filter = (typeof FILTERS)[number]["who"];

const NOTHING: Record<Filter, { title: string; text: string }> = {
  "": {
    title: "Nothing is decided yet",
    text: "Once the Lead makes a plan, you can read here who decided what, when, and why.",
  },
  lead: {
    title: "Nothing from the Lead yet",
    text: "The plans it makes, and the steps it accepts or sends back, will stand here with its reasons.",
  },
  you: {
    title: "Nothing from you yet",
    text: "What you approve, turn down or change will stand here.",
  },
  app: {
    title: "Nothing from the app yet",
    text: "When the checks or the reviewer refuse a step, or the app tries one again, it will stand here.",
  },
};
export const nothingText = (who: Filter) => NOTHING[who];

// ---- The file
const NAMES = {
  lead: "The Lead",
  you: "You",
  app: "The app",
  reviewer: "The reviewer",
  checks: "The checks",
};
const COLUMNS = ["Date", "Time", "Who", "What", "Why", "Plan"];

// A table program works out what begins with one of these, and that can do harm on the user's computer: the
// words come from agents. The mark before it makes it a plain text. The wide ones are read the same in Japan.
// In countries that write 1,5 a cell can also begin after a semicolon.
const WORKED_OUT = /(^|;[\s"]*)(?=[\s=+\-@＝＋－＠])/g;

function cell(text: string): string {
  const line = text.replace(/\s+/g, " ");
  return `"${line.replace(WORKED_OUT, "$1'").replaceAll('"', '""')}"`;
}

const twoDigits = (n: number) => String(n).padStart(2, "0");
export function dateIn(at: string | number): string {
  const date = new Date(at);
  return [date.getFullYear(), twoDigits(date.getMonth() + 1), twoDigits(date.getDate())].join("-");
}

// One line for each decision, and below a plan one for each of its steps.
export function csvOf(decisions: Decision[]): string {
  const lines = decisions.flatMap(({ at, who, what, why, plan, steps }) => {
    const date = new Date(at);
    const time = `${twoDigits(date.getHours())}:${twoDigits(date.getMinutes())}`;
    const line = (says: string, reason: string | null) => [
      ...[dateIn(at), time, NAMES[who], says, reason ?? "", plan ?? ""],
    ];
    return [line(what, why), ...steps.map((step) => line(`“${step.title}” goes to ${step.agent}`, step.why))];
  });
  // The first sign tells Excel that the text is UTF-8.
  return `\uFEFF${[COLUMNS, ...lines].map((cells) => `${cells.map(cell).join(",")}\r\n`).join("")}`;
}

export const fileName = (now = Date.now()) => `decisions-${dateIn(now)}.csv`;
