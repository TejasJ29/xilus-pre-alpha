// What the Lead, the checks and the reviewer have before them right now, and what the card of the Lead says about a
// question that was asked there. Rules only: drawn by office-cards.js.
import { inLocalTime } from "./allowance.ts";
import type { Chat, ChatSummary, Turn } from "./chat.ts";
import { placeOf, type PlanAtWork } from "./office-rules.ts";
import { headingOf, shortTitle, summaryState, type Card, type CardState, type Run } from "./runs.ts";

const nameOf = (card: Card) => headingOf(card.title).title;
const isStep = ({ kind }: Card) => kind === "task";

// ---------------------------------------------------------------------------------------------
// The three who never leave
// ---------------------------------------------------------------------------------------------
export type Work = { word: string; text: string }; // `word`: short, for above its head

// What the Lead is busy with, the most important first. `runs`: also plans that have no steps yet.
export function leadWork(runs: Run[], plans: PlanAtWork[], chats: ChatSummary[]): Work[] {
  const decides = plans.flatMap(({ run }) =>
    run.tasks
      .filter((card) => isStep(card) && placeOf(card) === "lead")
      .map((card) => ({ word: "Decides", text: `Decides if “${nameOf(card)}” is good enough.` })),
  );
  const answers = plans.flatMap(({ run }) =>
    (run.plan.messages ?? [])
      .filter(({ kind, to, reply }) => kind === "question" && to === "lead" && reply === "coming")
      .map(({ from }) => {
        const asks = run.tasks.find(({ id }) => id === from);
        const about = asks === undefined ? "a step" : `“${nameOf(asks)}”`;
        return { word: "Answers a question", text: `Answers a question from ${about}.` };
      }),
  );
  const splits = runs
    .filter(({ plan }) => plan.status === "planning")
    .map(({ title }) => ({ word: "Makes a plan", text: `Works out the steps for “${title}”.` }));
  const writes = chats
    .filter(({ state, archived }) => state === "answering" && archived !== true)
    .map(({ title }) => ({ word: "Writes to you", text: `Writes you an answer in “${shortTitle(title)}”.` }));
  return [...decides, ...answers, ...splits, ...writes];
}

export type Lying = { key: string | null; title: string; about: string; state: CardState };

// What is at the checks or with the reviewer now: steps, and whole plans before the last OK.
export function lyingAt(place: "check" | "review", plans: PlanAtWork[]): Lying[] {
  const state: CardState = place === "check" ? "Checking" : "Reviewing";
  return plans.flatMap(({ run }) => {
    const steps = run.tasks.filter(isStep).map((card, index) => ({ card, key: `${run.id}-${index + 1}` }));
    return [
      ...steps
        .filter(({ card }) => placeOf(card) === place)
        .map(({ card, key }) => ({ key, title: nameOf(card), about: card.agentLabel, state: card.state })),
      ...run.tasks
        .filter((card) => card.kind === "final" && card.state === state)
        .map(() => ({ key: null, title: run.title, about: "The whole plan", state })),
    ];
  });
}

export type PlanLine = {
  runId: string;
  chatId: string | null;
  title: string;
  text: string;
  state: CardState;
};

// Every plan that goes on, in one line.
export function planLines(plans: PlanAtWork[]): PlanLine[] {
  return plans.map(({ run, chatId }) => {
    const steps = run.tasks.filter((card) => isStep(card) && card.state !== "Cancelled");
    const done = steps.filter(({ state }) => state === "Done").length;
    const isIn = run.plan.final?.state === "merged";
    const text =
      run.plan.status === "proposed" ? "Not started" : isIn ? "Finished" : `${done} of ${steps.length} done`;
    return { runId: run.id, chatId, title: run.title, text, state: summaryState(run) };
  });
}

// ---------------------------------------------------------------------------------------------
// A question to the Lead
// ---------------------------------------------------------------------------------------------
// `turn`: its place in the chat, once the server has it.
export type Asked = { chatId: string; text: string; turn: number };
export type Answered = { text: string; more: string | null; isProblem: boolean };

// The chat list tells when to look at the chat itself.
export function hasAnswer({ chatId, turn }: Asked, chats: ChatSummary[]): boolean {
  const chat = chats.find(({ id }) => id === chatId);
  return chat !== undefined && chat.state !== "answering" && (chat.turns ?? 0) > turn;
}

const MARK = /^\s{0,12}(?:#{1,6}|[-*+>]|\d{1,2}[.)])\s{1,4}/;
const ITEM = /^\s{0,12}(?:[-*+]|\d{1,2}[.)])\s/;
const HEADING = /^\s{0,3}#{1,6}\s/;

// There is no room for a list or for headings, so their lines become parts of a sentence.
function inOneLine(message: string): string {
  const lines = message.split("\n");
  let isInItem = false;
  const ended = lines.map((line, index) => {
    const text = line.replace(MARK, "").replace(/[*`]+/g, "").trim();
    if (text === "") return "";
    isInItem = ITEM.test(line) || (isInItem && lines[index - 1]?.trim() !== "");
    const next = lines[index + 1] ?? "";
    const goesOn = next.trim() !== "" && ![ITEM, HEADING].some((mark) => mark.test(next));
    const after = lines.slice(index + 1).find((one) => one.trim() !== "");
    if ((goesOn && !HEADING.test(line)) || after === undefined || /[.,:;!?…]$/.test(text)) return text;
    return isInItem && ITEM.test(after) ? `${text},` : `${text}.`;
  });
  return ended.join(" ");
}

const LOOKED_AT = 4000; // more is never shown
const MOST = 260;
// The beginning of an answer in plain words. The chat shows all of it, with its lists and its code.
export function beginningOf(message: string): string {
  const plain = message
    .slice(0, LOOKED_AT)
    .replace(/```[^`]*(?:```|$)/g, "\n")
    .replace(/\[([^\]]{1,200})\]\([^)]{1,500}\)/g, "$1");
  const text = inOneLine(plain).replace(/\s+/g, " ").trim();
  if (text.length <= MOST) return text;
  const cut = text.slice(0, MOST);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), MOST / 2)).replace(/[,.;:\s]+$/, "")}…`;
}

// What it wants from the user besides reading, which is done in the chat.
function moreOf({ proposal, choices, fix }: NonNullable<Turn["answer"]>): string | null {
  if (proposal) return "It has a new plan for you.";
  if (fix) return "It can have this corrected for you.";
  return choices.length > 0 ? "It would like to know something from you." : null;
}

// What became of the question. Null: it is still thought about.
export function answeredIn(chat: Chat, { text, turn }: Asked): Answered | null {
  // Something else can have come first, from another window.
  const found = chat.turns.slice(turn).find((one) => one.text.trim() === text) ?? chat.turns.at(turn);
  if (found === undefined || found.state === "answering") return null;
  if (found.answer === null) {
    return { text: inLocalTime(found.reason ?? "There is no answer."), more: null, isProblem: true };
  }
  return { text: beginningOf(found.answer.message), more: moreOf(found.answer), isProblem: false };
}
