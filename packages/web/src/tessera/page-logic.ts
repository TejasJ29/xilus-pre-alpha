// Small rules of the Tessera page that need no browser, so they can be tested.

import { OLD_LINK_TEXT } from "../token.ts";
import { inLocalTime } from "./allowance.ts";
import type { Connection } from "./api.ts";

type Extras = {
  queued?: unknown;
  waitsFor?: unknown;
  leftover?: unknown;
  folderLeftBehind?: unknown;
  maybeInMain?: unknown;
};

const SHOWN_FILES = 3;

// What the start of the app picked up again (GET /api/pickup).
type PickedUp = { steps?: unknown; checks?: unknown; plans?: unknown; answers?: unknown };

// One short line, or null if nothing was picked up. What could not go on says so where it is.
export function pickedUpText(data: unknown): string | null {
  const { steps, checks, plans, answers } = (data ?? {}) as PickedUp;
  const parts = [
    [steps, "step", "steps"],
    [checks, "check", "checks"],
    [plans, "plan", "plans"],
    [answers, "chat answer", "chat answers"],
  ].flatMap(([n, one, many]) => (typeof n === "number" && n > 0 ? [`${n} ${n === 1 ? one : many}`] : []));
  if (parts.length === 0) return null;
  const last = parts.pop()!;
  const list = parts.length === 0 ? last : `${parts.join(", ")} and ${last}`;
  return `Picked up where you left off: ${list}.`;
}

// What a reply that says "done" still has to tell the user, or null if there is nothing.
export function replyWarning(data: unknown): string | null {
  const { queued, waitsFor, leftover, folderLeftBehind, maybeInMain } = (data ?? {}) as Extras;
  const warnings: string[] = [];
  if (typeof waitsFor === "string" && waitsFor !== "") warnings.push(`Waits: ${inLocalTime(waitsFor)}`);
  // Without a word it would look as if the press did nothing.
  else if (queued === true) {
    warnings.push("Waiting for a free place. It starts by itself as soon as another agent has finished.");
  }
  if (Array.isArray(leftover) && leftover.length > 0) {
    const names = leftover.slice(0, SHOWN_FILES).join(", ");
    const more = leftover.length > SHOWN_FILES ? ` and ${leftover.length - SHOWN_FILES} more` : "";
    warnings.push(
      `Done, but some files that should be gone are still on your computer: ${names}${more}. A program may be using them. You can delete them yourself.`,
    );
  }
  if (folderLeftBehind === true) {
    warnings.push("Done, but a work folder could not be removed. A program may still be using it.");
  }
  if (maybeInMain === true) {
    warnings.push(
      "The plan was given up, but Xilus could not check whether its work had already reached your main branch. Look at your project to be sure.",
    );
  }
  return warnings.length > 0 ? warnings.join(" ") : null;
}

// The page keeps showing the last state it knew, with agents that seem to work. `isLost`: for longer than
// a moment, so that a short gap does not make the page jump.
export function connectionNote(connection: Connection, isLost: boolean): string | null {
  if (connection === "rejected") return `${OLD_LINK_TEXT} What this page shows is out of date.`;
  if (connection === "connected" || !isLost) return null;
  return "The app does not answer. Is it still running? What this page shows may be out of date.";
}

const NO_ANSWER = "No answer. It may still have worked. Look at the current state before you try again.";

// Why a press did not work. Status 0 is no answer at all: the server may have done it anyway.
export const refusalText = ({ status, error }: { status: number; error: string }) =>
  status === 0 ? NO_ANSWER : error;

// Why a question from a window did not reach the Lead. The text stays in the window, so it can be sent again.
export const notAskedText = (reply: { status: number; error: string }) => {
  if (reply.status === 0) return NO_ANSWER;
  return reply.error === "the chat is still answering"
    ? "Not sent: the Lead is still answering. Press Ask the Lead again in a moment."
    : `Not sent: ${reply.error}`;
};

type Focusable = {
  id: string;
  tagName: string;
  dataset: Record<string, string | undefined>;
  getAttribute: (name: string) => string | null;
};

// Names a control so that the one drawn in its place can be found again. `style` is left out: it is only
// there until the page has applied it.
export function focusKey(el: Focusable): string {
  if (el.id !== "") return `#${el.id}`;
  const data = Object.entries(el.dataset)
    .filter(([name]) => name !== "style")
    .sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify([el.tagName, data, el.getAttribute("aria-label")]);
}
