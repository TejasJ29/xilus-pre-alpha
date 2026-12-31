// What everybody in the office does right now, in one short line each. The facts come from the server
// (GET /api/activity) and from the state of the steps; when nobody knows, nothing is said. Rules only: drawn by
// office-bubbles.js.
import { createPace } from "./pace.ts";
import { headingOf, type Card, type Run } from "./runs.ts";

export type Activity = { taskId: string; kind: string; file?: string; at: string };

const THINKS_AFTER_MS = 12_000;

function toolText({ kind, file }: Activity): string | null {
  switch (kind) {
    case "writes":
      return `Writes ${file ?? "a file"}`;
    case "reads":
      return `Reads ${file ?? "a file"}`;
    case "searches":
      return "Runs a search";
    case "looks":
      return "Looks for files";
    case "thinks":
      return "Thinks";
    default:
      return null;
  }
}

// `until`: when the text becomes another one without any news.
export type Saying = { text: string; until: number };

// Where many sit close together there is only room for one word. The rest is shown when somebody is pointed at.
export const inOneWord = (text: string): string =>
  text === "Runs a search" ? "Searches" : (text.split(" ", 1)[0] ?? "");

const openQuestion = ({ plan }: Run, { id }: Card) =>
  plan.messages?.find((one) => one.kind === "question" && one.from === id && one.reply === "coming");
export const isAsking = (run: Run, card: Card): boolean => openQuestion(run, card) !== undefined;

// Whose answer it waits for, in a sentence. Null: it does not wait.
export function waitsLine(run: Run, card: Card): string | null {
  const question = openQuestion(run, card);
  if (question === undefined) return null;
  const asked = run.tasks.find(({ id }) => id === question.to);
  const step = asked === undefined ? "another step" : `“${headingOf(asked.title).title}”`;
  return `Waits for an answer from ${question.to === "lead" ? "the Lead" : step}.`;
}

// What somebody at its desk does. Null: nobody knows, or its sign says it already.
export function sayingOf(run: Run, card: Card, activity: Activity | undefined, now: number): Saying | null {
  if (card.state !== "Working") return null;
  if (isAsking(run, card)) return { text: "Waits for an answer", until: Infinity };
  const text = activity === undefined ? null : toolText(activity);
  if (activity === undefined || text === null) return null;
  // The tools of a builder take no time. When the last one was long ago, the AI works out what comes next.
  const until = Date.parse(activity.at) + THINKS_AFTER_MS;
  return now < until ? { text, until } : { text: "Thinks", until: Infinity };
}

// ---------------------------------------------------------------------------------------------
// Every text stays until it can be read
// ---------------------------------------------------------------------------------------------
const STAYS_MS = 1500;
export type Said = { text: string; since: number };

// What stands above everybody now. `wanted`: a line for all who are at their place, null for who has nothing to
// say. Who is not in it has left: then the text goes at once. `again`: when to look again without any news.
export function saidNow(
  before: Map<string, Said>,
  wanted: Map<string, Saying | null>,
  now: number,
): { said: Map<string, Said>; again: number } {
  const said = new Map<string, Said>();
  let again = Infinity;
  for (const [key, saying] of wanted) {
    const old = before.get(key);
    const isSame = old?.text === saying?.text;
    if (old !== undefined && !isSame && now < old.since + STAYS_MS) {
      said.set(key, old);
      again = Math.min(again, old.since + STAYS_MS);
    } else if (saying !== null) {
      said.set(key, old !== undefined && isSame ? old : { text: saying.text, since: now });
      again = Math.min(again, saying.until);
    }
  }
  return { said, again };
}

// ---------------------------------------------------------------------------------------------
// Asking the server
// ---------------------------------------------------------------------------------------------
const PAUSE_MS = 1000;
const FIRST_MS = 100; // events come in bursts

// Gives a function to call after every event. However much the agents do, the server is asked only while somebody
// can see the office, one question at a time, and at most once a second.
export function createAsker(ask: () => Promise<void>, isSeen: () => boolean): () => void {
  let isBusy = false;
  let lastAt = 0;
  const soon = createPace(() => void look());
  async function look() {
    if (!isSeen()) return;
    if (isBusy) return soon(PAUSE_MS);
    isBusy = true;
    await ask().finally(() => (isBusy = false));
    lastAt = Date.now();
  }
  return () => {
    if (isSeen()) soon(Math.max(FIRST_MS, lastAt + PAUSE_MS - Date.now()));
  };
}
