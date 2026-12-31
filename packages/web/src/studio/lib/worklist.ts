// The list "Your work" on Home and the history in the settings: chats with the Lead, plans from before there
// were chats, and plain talks.
import { currentPlanId, runsWithoutChat, type ChatSummary } from "../../tessera/chat.ts";
import { timeAgo, type Run } from "../../tessera/runs.ts";
import type { Route } from "./route.ts";
import type { TalkSummary } from "../../tessera/just-chat.ts";
import { workState, type Mood } from "./work.ts";

export type WorkItem = {
  key: string;
  title: string;
  mood: Mood;
  text: string;
  when: string;
  route: Route;
  isArchived?: boolean; // the user put it away, in Tessera: only the history still shows it
};

type Dated = WorkItem & { createdAt: string };

export function workList(
  chats: ChatSummary[],
  runs: Run[],
  talks: TalkSummary[],
  now = Date.now(),
): WorkItem[] {
  const about = (run: Run | undefined, isPlanned: boolean) => {
    if (run === undefined) {
      return { mood: "quiet" as const, text: isPlanned ? "Older work" : "Talking with the Lead" };
    }
    const { mood, headline, text, waiting } = workState(run);
    return { mood, text: waiting === null ? headline : text };
  };
  const items: Dated[] = [
    ...chats.map((chat) => ({
      ...{ key: chat.id, title: chat.title, createdAt: chat.createdAt, when: "" },
      ...about(
        runs.find(({ id }) => id === currentPlanId(chat.planIds, runs)),
        chat.planIds.length > 0,
      ),
      route: { screen: "chat" as const, id: chat.id },
      ...(chat.archived ? { isArchived: true } : {}),
    })),
    ...runsWithoutChat(chats, runs).map((run) => ({
      ...{ key: run.id, title: run.title, createdAt: run.plan.createdAt, when: "" },
      ...about(run, true),
      route: { screen: "run" as const, id: run.id },
    })),
    ...talks.map((talk) => ({
      ...{ key: talk.id, title: talk.title, createdAt: talk.createdAt, when: "" },
      ...{ mood: "quiet" as const, text: "Just talk" },
      route: { screen: "talk" as const, id: talk.id },
    })),
  ];
  const isYours = ({ mood }: WorkItem) => (mood === "you" || mood === "problem" ? 1 : 0);
  return items
    .toSorted((a, b) => isYours(b) - isYours(a) || b.createdAt.localeCompare(a.createdAt))
    .map(({ createdAt, ...item }) => ({ ...item, when: timeAgo(createdAt, now) }));
}
