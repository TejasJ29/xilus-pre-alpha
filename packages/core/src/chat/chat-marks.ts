// What the user changes about a chat in the list: its name, pinned, archived. Each change is an event under the
// chat's own task id, so it is there again after a restart. Nothing is ever deleted.
import { holdsKey } from "../runner/redact.ts";
import type { Database } from "../storage/db.ts";
import { listEvents, saveEvent, type StoredEvent } from "../storage/events.ts";

export const MAX_TITLE_CHARS = 100;
export const KEY_IN_TEXT =
  "the text holds something that looks like a real key or password; take it out first";

export type ChatChange = { title?: string; pinned?: boolean; archived?: boolean };
export type ChatMarks = { title: string | null; pinned: boolean; archived: boolean };

const unmarked = (): ChatMarks => ({ title: null, pinned: false, archived: false });

// Only what was changed is stored, so the newest wins for each of the three by itself.
export function saveChatChange(db: Database, taskId: string, chatId: string, change: ChatChange): void {
  const { pinned, archived } = change;
  const title = change.title?.trim();
  if (title !== undefined) {
    if (title === "" || title.length > MAX_TITLE_CHARS || title.includes("\0")) {
      throw new Error(`title must be 1 to ${MAX_TITLE_CHARS} characters`);
    }
    if (holdsKey(title)) throw new Error(KEY_IN_TEXT);
  }
  saveEvent(db, { type: "chat_changed", taskId, payload: { chatId, title, pinned, archived } });
}

function apply(marks: ChatMarks, { payload }: StoredEvent): ChatMarks {
  const { title, pinned, archived } = payload;
  if (typeof title === "string") marks.title = title;
  if (typeof pinned === "boolean") marks.pinned = pinned;
  if (typeof archived === "boolean") marks.archived = archived;
  return marks;
}

// The marks of every chat that was ever changed, read in one go for the list.
export function readChatMarks(db: Database): (taskId: string) => ChatMarks {
  const all = new Map<string, ChatMarks>();
  const PAGE = 10_000; // the most listEvents gives at once
  let afterId = 0;
  let page: StoredEvent[];
  do {
    page = listEvents(db, { type: "chat_changed", afterId, limit: PAGE });
    for (const event of page) {
      const taskId = String(event.taskId);
      all.set(taskId, apply(all.get(taskId) ?? unmarked(), event));
    }
    afterId = page.at(-1)?.id ?? afterId;
  } while (page.length === PAGE);
  return (taskId) => all.get(taskId) ?? unmarked();
}

// Which chats the list shows, from all of them, newest first. A pinned one never falls out, and the archived
// ones have a room of their own, so that they cannot push the others out.
export function listedChats<T>(chats: T[], marksOf: (chat: T) => ChatMarks, limit: number): T[] {
  let open = 0;
  let archived = 0;
  return chats.filter((chat) => {
    const marks = marksOf(chat);
    if (marks.archived) return ++archived <= limit;
    return marks.pinned || ++open <= limit;
  });
}
