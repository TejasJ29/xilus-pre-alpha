// Changing a plan by hand, in Studio's own words. The rules are in tessera/plan-edit.ts, for both pages.
import { isDraftChanged, type PlanDraft, type PlanNews } from "../../tessera/plan-edit.ts";
import { startNote, type PlanChoices } from "../../tessera/plan-facts.ts";
import type { PlanTask } from "../../tessera/runs.ts";
import type { WorkState } from "./work.ts";
import type { ChatSummary } from "../../tessera/chat.ts";

export const SAVED = "Your changes are saved. Nothing has started yet.";
export const ALL_REMOVED =
  "Every step is removed. Put one back, or close this window and press Turn it down.";
export const NOT_CHANGED = "You have not changed anything yet.";

// Null: nothing was changed, or it was changed back.
export function unsavedDraft(drafts: ReadonlyMap<string, PlanDraft>, planId: string): PlanDraft | null {
  const draft = drafts.get(planId);
  return draft !== undefined && isDraftChanged(draft) ? draft : null;
}

// The chat a plan came from. A newer plan in it takes the place of the older ones.
export function chatAbout(chats: ChatSummary[], planId: string): { hasChat: boolean; isReplaced: boolean } {
  const chat = chats.find(({ planIds }) => planIds.includes(planId));
  return { hasChat: chat !== undefined, isReplaced: chat !== undefined && chat.planIds.at(-1) !== planId };
}

// The headline above the steps knows only the plan itself. Two things around it change what is true.
export function planWords(
  state: WorkState,
  status: string,
  about: { isUnsaved: boolean; isReplaced: boolean },
): WorkState {
  if (status === "proposed" && about.isUnsaved) return { ...state, text: "Nothing has started yet." };
  if (status === "rejected" && about.isReplaced) {
    const text = "The Lead made a newer plan in the chat. Nothing was built from this one.";
    return { ...state, headline: "Replaced", text };
  }
  return state;
}

// The one line at the bottom of the window, where it is always in sight. News comes first: nothing can be
// saved before it is settled.
export type FootLine = { text: string; tone: "you" | "problem" | "plain" };
export function footLine(
  now: { news: PlanNews | null; problem: string | null; isCarried: boolean; isSavedInPart: boolean },
  isChanged: boolean,
): FootLine | null {
  if (now.news !== null) {
    const text = isChanged ? `${now.news.text} What you typed is still here.` : now.news.text;
    return { text, tone: "you" };
  }
  if (now.problem !== null) return { text: now.problem, tone: "problem" };
  if (now.isCarried) {
    return {
      text: "This is the newest version now, with your changes on top. Look it over before you save.",
      tone: "plain",
    };
  }
  return now.isSavedInPart
    ? { text: "Saved, without what you typed after you pressed Save.", tone: "plain" }
    : null;
}

// What Start uses. `isYours`: code goes to another company, which is something to decide and no side note.
export function startWords(
  tasks: PlanTask[],
  readers?: PlanChoices["readers"],
): { text: string; isYours: boolean } {
  const text = startNote(tasks, readers);
  return { text, isYours: text !== startNote([]) };
}

// Said before Start: the plan would be refused with an agent that is switched off or gone.
export function agentWarning(agentId: string, choices: PlanChoices | null): string | null {
  if (choices === null || choices.agents.some(({ id }) => id === agentId)) return null;
  const gone = choices.unavailable.find(({ id }) => id === agentId);
  const why = gone === undefined ? "" : `: ${gone.reason}`;
  return `${gone?.name ?? agentId} cannot be used now${why}. Press Change this step and pick another agent.`;
}
