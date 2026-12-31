// What the user should be told while they look at something else: a step that needs them, a plan that is ready,
// an answer of the Lead. Only rules, so they are tested without a page; notices.js brings it to the user.
import type { ChatSummary } from "./chat.ts";
import { headingOf, type Card, type Run } from "./runs.ts";

export type News = {
  key: string; // the same for as long as it is the same matter
  title: string; // what the user called the work
  text: string;
  chatId: string | null;
  runId: string | null;
  taskId: string | null;
  since: string; // when its chat or plan began
};

function textOf(card: Card): string | null {
  if (card.state === "Blocked") {
    if (card.kind === "lead") return "The plan could not be made.";
    if (card.kind === "final") return "The finished work did not pass its last check.";
    return `"${headingOf(card.title).title}" is stuck.`;
  }
  if (card.state !== "Waiting for approval") return null;
  if (card.kind === "lead") return "The plan is ready. Nothing starts before you say so.";
  if (card.kind === "final") return "All steps are done. The last look is yours.";
  return `"${headingOf(card.title).title}" waits for your decision.`;
}

// Everything that there is to know now. What of it is new says newsSince.
export function newsOf(runs: Run[], chats: ChatSummary[]): News[] {
  const steps = runs.flatMap((run) => {
    const chat = chats.find(({ planIds }) => planIds.includes(run.id));
    if (chat?.archived === true) return []; // put away by the user
    // An older version of a plan wants nothing any more.
    if (chat !== undefined && chat.planIds.at(-1) !== run.id && run.plan.status !== "approved") return [];
    return run.tasks.flatMap((card): News[] => {
      const text = textOf(card);
      if (text === null) return [];
      const about = { chatId: chat?.id ?? null, runId: run.id, taskId: card.id };
      const key = `${run.id}/${card.id}/${card.state}`;
      return [{ key, title: run.title, text, ...about, since: run.plan.createdAt }];
    });
  });
  const answers = chats.flatMap(({ id, title, createdAt, state, turns }): News[] => {
    if (state === undefined || state === "answering") return [];
    const text = state === "failed" ? "The Lead could not answer." : "The Lead has answered.";
    return [
      {
        ...{ key: `${id}/answer/${turns}`, title, text },
        chatId: id,
        runId: null,
        taskId: null,
        since: createdAt,
      },
    ];
  });
  return [...steps, ...answers];
}

// `known`: the keys of all that was there the last time, and the chats and plans it was about. A plan that was only
// loaded now, because an old chat was opened, is no news, however stuck it is.
export type Known = { keys: Set<string>; places: Set<string> };
export const knownFrom = (runs: Run[], chats: ChatSummary[]): Known => ({
  keys: new Set(newsOf(runs, chats).map(({ key }) => key)),
  places: new Set([...runs, ...chats].map(({ id }) => id)),
});

export function newsSince(known: Known, news: News[], openedAt: string): News[] {
  const fresh = news.filter(
    ({ key, runId, chatId, since }) =>
      !known.keys.has(key) && (known.places.has(runId ?? chatId ?? "") || since > openedAt),
  );
  // A plan that is ready says more than that the Lead has answered.
  return fresh.filter(
    ({ taskId, chatId }) =>
      taskId !== null || !fresh.some((one) => one.taskId !== null && one.chatId === chatId),
  );
}

// Several at once are one call, not a row of them.
export function callOf(news: News[]): { title: string; body: string } | null {
  const [first] = news;
  if (first === undefined) return null;
  if (news.length === 1) return { title: first.title, body: first.text };
  const isOneWork = news.every(({ title }) => title === first.title);
  return {
    title: isOneWork ? first.title : `${news.length} things are waiting for you`,
    body: news
      .slice(0, 3)
      .map(({ title, text }) => (isOneWork ? text : `${title}: ${text}`))
      .join("\n"),
  };
}

export const titleOf = (count: number) => (count === 0 ? "Tessera" : `(${count}) Tessera`);
