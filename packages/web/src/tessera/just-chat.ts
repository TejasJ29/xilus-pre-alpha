// "Just chat": one AI to talk with. It has no tools, so nothing is built and no file is read. This turns
// what the server sends into what the page shows, in plain words. No drawing and no requests here.
import { inLocalTime } from "./allowance.ts";
import type { ChatFile, ChatItem } from "./chat.ts";
import { refusalText } from "./page-logic.ts";

// GET /api/chats
export type TalkSummary = { id: string; title: string; createdAt: string };
// GET /api/chats/:id
export type TalkTurn = {
  text: string;
  files?: ChatFile[];
  answer: string | null;
  state: "answering" | "ready" | "failed";
  reason: string | null;
  pausedUntil: string | null;
};
export type Talk = { id: string; state: TalkTurn["state"]; turns: TalkTurn[] };

// Said on the page all the time, so that nobody waits here for something to be built.
export const TALK_LIMITS =
  "You talk with one AI. Nothing is built here, and it sees no files but the ones you attach.";

const STOPPED = "You stopped this answer.";
const CLOSED = "The app was closed before the answer was done.";
const FAILURES = new Map([
  ["stopped by the user", STOPPED],
  ["the app was closed", CLOSED],
  ["no answer was saved: the run was cut off", CLOSED],
  ["the answer took too long", "This took too long, so it was stopped. Try again, or ask for less at once."],
]);
const NO_ANSWER =
  "No answer came back. Try again. If it happens again, see in the settings whether the AI that answers can still work.";
// Codex and others are switched off as a whole, and then get no question either.
const SWITCHED_OFF = /\bis switched off\b/;
// The runner throws an answer away when the run does not prove that it had no tools (chat-runner.ts).
const UNPROVEN = /^the run (?:had|used|loaded|did not)/;

export function failureText({ reason, pausedUntil }: Pick<TalkTurn, "reason" | "pausedUntil">): string {
  if (reason === null) return NO_ANSWER;
  if (pausedUntil !== null) return inLocalTime(reason);
  if (UNPROVEN.test(reason)) {
    return "This answer was thrown away: the app could not be sure that the AI had no access to anything. Try again.";
  }
  if (SWITCHED_OFF.test(reason)) {
    return "The AI that answers here is switched off. Switch it on in the settings, or choose another one there.";
  }
  return FAILURES.get(reason) ?? NO_ANSWER;
}

// Why a text was not sent. It stays in the box.
export function notSentText(reply: { status: number; error: string }): string {
  if (reply.status === 0) return refusalText(reply);
  if (reply.error === "the chat is still answering") {
    return "Not sent: the AI is still answering. Wait for it, or press Stop.";
  }
  if (/chat answers are already running$/.test(reply.error)) {
    return "Not sent: other chats are being answered right now. Try again when one of them is done.";
  }
  if (reply.error === "not found") return "Not sent: this chat is not there any more. Start a new one.";
  return `Not sent: ${reply.error}`;
}

export function talkItems({ turns }: Talk): ChatItem[] {
  return turns.flatMap((turn, index): ChatItem[] => {
    const items: ChatItem[] = [
      { kind: "user", key: `${index}-user`, text: turn.text, files: turn.files ?? [] },
    ];
    if (turn.state === "answering") items.push({ kind: "answering", key: `${index}-answering` });
    if (turn.state === "ready") {
      items.push({ kind: "lead", key: `${index}-answer`, text: turn.answer ?? "", choices: [] });
    }
    if (turn.state === "failed") {
      const again = { op: "resend", label: "Send again", main: true, taskId: null };
      const isLast = index === turns.length - 1;
      const text = failureText(turn);
      items.push({ kind: "problem", key: `${index}-problem`, text, buttons: isLast ? [again] : [] });
    }
    return items;
  });
}

// What was typed on the first page moves into the box of a new chat, below what is there already.
export const joinDrafts = (there: string, moved: string) =>
  [there.trimEnd(), moved.trim()].filter((text) => text !== "").join("\n\n");
