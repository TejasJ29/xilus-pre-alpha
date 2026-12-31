// What an agent is told about its team: who does the other steps, what they wrote for it, and what it
// already asked. Read from the log before every run of the agent.
import type { Database } from "../storage/db.ts";
import { hasWrittenSince } from "../storage/events.ts";
import {
  LEAD,
  planMessages,
  roundMessages,
  saveMessage,
  submittedMessages,
  TEAM,
  tryMessages,
  type Message,
} from "../storage/messages.ts";
import { getTask, listPlanTasks, type Task } from "../storage/tasks.ts";
import { agentText } from "../run/findings.ts";
import { findNotes, MAX_QUESTIONS, type FoundMessage } from "./read-messages.ts";

export type TeamView = {
  step: number;
  others: { step: number; goal: string; files: string[]; state: string }[];
  notes: { from: string; text: string }[];
  ownNotes: string[]; // what it wrote with the work that it corrects now
  asked: { to: string; question: string; answer: string }[];
  questionsLeft: number;
};

const GOAL_CHARS = 200;
const MAX_FILES_SHOWN = 8; // of each teammate
const MAX_NOTES_SHOWN = 12;
export const NO_ANSWER =
  "No answer came. Decide yourself, choose the simplest safe way, and say in your summary what you chose.";

const NOT_ASKED =
  "Nobody was asked, because you had no questions left. Decide yourself now, choose the simplest safe way, finish the work in the files, and say in your summary what you chose. If you answer with a question again, your work ends as not finished.";

const plan = (db: Database, task: Task) => (task.planId === null ? [task] : listPlanTasks(db, task.planId));
export const shortGoal = (goal: string) => agentText(goal, GOAL_CHARS).replace(/\s+/g, " ");

function stateOf({ status }: Task): string {
  if (status === "done") return "done, and its work is in your copy if it was done before you started";
  if (status === "todo" || status === "claimed") return "not started";
  if (status === "cancelled") return "cancelled";
  return status === "blocked" ? "not finished" : "being done now, at the same time as yours";
}

const isNote = ({ kind }: Message) => kind === "note";

// Notes of finished steps only: what an unfinished one says can still change. Of a step that was corrected
// only the round that was collected counts: what it said about earlier work may be wrong by now.
function notesFor(db: Database, task: Task, tasks: Task[]): TeamView["notes"] {
  if (task.planId === null) return [];
  const isForIt = ({ to }: Message) => to === TEAM || to === task.id;
  const namedFirst = (a: Message, b: Message) => Number(a.to === TEAM) - Number(b.to === TEAM);
  const nameOf = (id: string) => `Step ${tasks.findIndex((other) => other.id === id) + 1}`;
  return (
    tasks
      .filter((other) => other.status === "done" && other.id !== task.id)
      .map((other) => submittedMessages(db, other.id).filter(isNote).filter(isForIt).sort(namedFirst))
      // The first note of every writer, then the second of every one: nobody can push the others out.
      .flatMap((notes) => notes.map((note, place) => ({ ...note, place })))
      .sort((a, b) => a.place - b.place)
      .slice(0, MAX_NOTES_SHOWN)
      .sort((a, b) => a.id - b.id)
      .map(({ from, text }) => ({ from: nameOf(from), text }))
  );
}

export function teamView(db: Database, task: Task): TeamView {
  const tasks = plan(db, task);
  const messages = tryMessages(db, task.id);
  const questions = messages.filter(({ kind }) => kind === "question");
  const nameOf = (id: string) =>
    id === LEAD ? "the Lead" : `Step ${tasks.findIndex((other) => other.id === id) + 1}`;
  const asked = questions.map(({ id, to, text }, index) => {
    // A pause or a restart can come between a question and its answer.
    const next = questions.at(index + 1)?.id ?? Infinity;
    const answer = messages.find((other) => other.kind === "answer" && other.id > id && other.id < next);
    const none = index < MAX_QUESTIONS ? NO_ANSWER : NOT_ASKED;
    return { to: nameOf(to), question: text, answer: answer?.text ?? none };
  });
  return {
    step: tasks.findIndex(({ id }) => id === task.id) + 1,
    others: tasks
      .map((other, index) => ({
        id: other.id,
        step: index + 1,
        goal: shortGoal(other.goal),
        files: other.allowedFiles.slice(0, MAX_FILES_SHOWN),
        state: stateOf(other),
      }))
      .filter(({ id }) => id !== task.id)
      .map(({ step, goal, files, state }) => ({ step, goal, files, state })),
    notes: notesFor(db, task, tasks),
    ownNotes: submittedMessages(db, task.id)
      .filter(isNote)
      .map(({ text }) => text),
    asked,
    questionsLeft: Math.max(0, MAX_QUESTIONS - questions.length),
  };
}

// "coming": somebody answers it now. "none": nobody did, or nobody was asked, so the agent decides itself.
type Reply = "given" | "coming" | "none";

function replyTo(db: Database, question: Message, messages: Message[]): Reply {
  const { taskId } = question;
  const later = messages.filter((other) => other.taskId === taskId && other.id > question.id);
  const next = later.find(({ kind }) => kind !== "note");
  if (next?.kind === "answer") return "given";
  const task = getTask(db, taskId);
  if (next !== undefined || task?.status !== "working") return "none";
  const asked = tryMessages(db, taskId).filter(({ kind }) => kind === "question");
  if (asked.length > MAX_QUESTIONS || asked.at(-1)?.id !== question.id) return "none";
  return hasWrittenSince(db, taskId, task.assignedAgent, question.id) ? "none" : "coming";
}

// The messages of a plan for the page.
export function shownMessages(db: Database, planId: string): (Message & { reply?: Reply })[] {
  const messages = planMessages(db, planId);
  return messages.map((message) =>
    message.kind === "question" ? { ...message, reply: replyTo(db, message, messages) } : message,
  );
}

// The step an agent named, or null for the Lead: also when there is no such step, it is its own, or it
// was cancelled, because the plan will never hold its work.
export function teammate(db: Database, task: Task, step: number | null): Task | null {
  const found = step === null ? undefined : plan(db, task)[step - 1];
  return found === undefined || found.id === task.id || found.status === "cancelled" ? null : found;
}

// One question too many. It is not passed on, but saved: the agent is told so once, also after a pause.
export function saveUnasked(db: Database, task: Task, { step, text }: FoundMessage): void {
  const to = teammate(db, task, step)?.id ?? LEAD;
  saveMessage(db, task.id, { kind: "question", from: task.id, to, text });
}

// Saves what an agent wrote for its team at the end of its work. The same note twice in one round is saved
// once. In a later round it is saved again: only the last round counts.
export function saveNotes(db: Database, task: Task, answer: string): void {
  if (getTask(db, task.id)?.status !== "working") return; // cancelled meanwhile
  const known = new Set(roundMessages(db, task.id).map(({ to, text }) => `${to} ${text}`));
  for (const { step, text } of findNotes(answer)) {
    const to = step === null ? TEAM : (teammate(db, task, step)?.id ?? TEAM);
    if (known.has(`${to} ${text}`)) continue;
    known.add(`${to} ${text}`);
    saveMessage(db, task.id, { kind: "note", from: task.id, to, text });
  }
}
