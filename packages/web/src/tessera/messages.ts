// The lines between agents on the canvas: which cards wrote to each other, and what is in that talk.
import type { Card, Message, Run } from "./runs.ts";

export type Talk = {
  key: string; // the same for both directions
  a: Card;
  b: Card;
  messages: Message[]; // oldest first
  isWaiting: boolean; // somebody is thinking about a question
};

const cardOf = (run: Run, id: string) => run.tasks.find((card) => card.id === id && card.kind !== "final");

// A note to the whole team is drawn to the cards that come after its writer: they are the ones who use it.
function receivers(run: Run, { from, to }: Message): Card[] {
  if (to !== "team") return [cardOf(run, to)].filter((card) => card !== undefined);
  return run.tasks.filter((card) => card.kind === "task" && card.dependencies.includes(from));
}

const isSameNote = (a: Message, b: Message) =>
  a.kind === "note" && b.kind === "note" && a.from === b.from && a.text === b.text;

export function talksOf(run: Run): Talk[] {
  const talks = new Map<string, Talk>();
  for (const message of run.plan.messages ?? []) {
    const writer = cardOf(run, message.from);
    if (writer === undefined) continue;
    // With nobody after it, a note to the team is shown to the Lead, who reads all the work.
    const found = receivers(run, message);
    const lead = cardOf(run, "lead");
    const others = found.length > 0 || message.to !== "team" || lead === undefined ? found : [lead];
    for (const other of others) {
      if (other.id === writer.id) continue;
      const key = [writer.id, other.id].sort().join("~");
      const talk = talks.get(key) ?? { key, a: writer, b: other, messages: [], isWaiting: false };
      // An agent that corrects its work writes again what is still true. Only the newest is shown.
      talk.messages = [...talk.messages.filter((earlier) => !isSameNote(earlier, message)), message];
      talk.isWaiting ||= message.reply === "coming";
      talks.set(key, talk);
    }
  }
  return [...talks.values()];
}

// What stands under a question without an answer, or null.
export function replyLine({ reply }: Message): string | null {
  if (reply === "coming") return "Waiting for an answer.";
  return reply === "none" ? "No answer came. The agent has to decide this itself." : null;
}

// "Step 2 asks the Lead"
export function headline(run: Run, { kind, from, to }: Message): string {
  const tasks = run.tasks.filter((card) => card.kind === "task");
  const nameOf = (id: string) => {
    if (id === "lead") return "the Lead";
    if (id === "team") return "the team";
    const index = tasks.findIndex((card) => card.id === id);
    return index === -1 ? "an agent" : `step ${index + 1} (${tasks[index]?.role ?? "agent"})`;
  };
  const verb = { note: "tells", question: "asks", answer: "answers" }[kind];
  const text = `${nameOf(from)} ${verb} ${nameOf(to)}`;
  return text.charAt(0).toUpperCase() + text.slice(1);
}
