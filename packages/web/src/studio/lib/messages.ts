// What the agents wrote to each other: whole for the window, and as a short sign on every step.
import { replyLine, talksOf } from "../../tessera/messages.ts";
import type { Message, Run } from "../../tessera/runs.ts";
import { messagesOf } from "./server-extras.ts";
import { listWords, stepsText } from "./words.ts";

export type Said = {
  id: number;
  role: string | null; // whose figure stands beside it
  who: string; // "Step 2 asks the Lead"
  text: string;
  timestamp: string;
  reply: string | null; // under a question without an answer
};

const VERBS = { note: "tells", question: "asks", answer: "answers" };
const LEAD = "lead";
const upper = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

const talksIn = (run: Run) => talksOf({ ...run, plan: { ...run.plan, messages: messagesOf(run.plan) } });
const numberOf = (run: Run, id: string) =>
  run.tasks.filter(({ kind }) => kind === "task").findIndex((card) => card.id === id) + 1;

function nameOf(run: Run, id: string): string {
  if (id === LEAD) return "the Lead";
  if (id === "team") return "the team";
  const number = numberOf(run, id);
  return number > 0 ? `step ${number}` : "another step";
}

// Of one step, or without `taskId` of the whole work. Oldest first.
export function saidIn(run: Run, taskId: string | null = null): Said[] {
  const talks = talksIn(run).filter(({ a, b }) => taskId === null || a.id === taskId || b.id === taskId);
  // A note to the whole team is part of several talks, and is said once.
  const messages = new Map<number, Message>(
    talks.flatMap((talk) => talk.messages.map((message) => [message.id, message] as const)),
  );
  const roles = new Map((run.plan.liveTasks ?? []).map(({ id, role }) => [id, role]));
  return [...messages.values()]
    .toSorted((a, b) => a.id - b.id)
    .map((message) => ({
      id: message.id,
      role: message.from === LEAD ? LEAD : (roles.get(message.from) ?? null),
      who: upper(`${nameOf(run, message.from)} ${VERBS[message.kind]} ${nameOf(run, message.to)}`),
      text: message.text,
      timestamp: message.timestamp,
      reply: replyLine(message),
    }));
}

// The sign on a step: "Messages with step 2 and the Lead". Null: it wrote to nobody, and nobody to it.
export function talksWith(run: Run, taskId: string): string | null {
  const others = talksIn(run).flatMap(({ a, b }) =>
    a.id === taskId ? [b.id] : b.id === taskId ? [a.id] : [],
  );
  if (others.length === 0) return null;
  const numbers = others.flatMap((id) => numberOf(run, id) || []).toSorted((a, b) => a - b);
  const names = [
    ...(numbers.length > 0 ? [stepsText(numbers)] : []),
    ...(others.includes(LEAD) ? ["the Lead"] : []),
  ];
  return `Messages with ${listWords(names)}`;
}

// Whom an agent has asked something it still waits for.
export function waitsForAnswer(run: Run, taskId: string): string | null {
  const open = messagesOf(run.plan).findLast(({ from, reply }) => from === taskId && reply === "coming");
  return open ? nameOf(run, open.to) : null;
}
