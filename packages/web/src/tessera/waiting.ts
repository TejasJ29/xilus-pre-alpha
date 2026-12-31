// What the user wrote while the Lead was still answering. It goes out by itself once the answer is there, and until
// then it can be taken back. Kept for this tab, so that a reload does not lose it.
import { readTab, writeTab } from "../studio/lib/saved.ts";
import { MAX_CHAT_TEXT, type ChatFile, type ChatSummary } from "./chat.ts";
import { joinDrafts } from "./just-chat.ts";
import { MAX_FILES } from "./models.ts";

export type Waiting = { text: string; files: ChatFile[]; planMode: boolean };

const KEY = "tessera-waiting";

// One message per chat: what is written after it is added to it. Null: together it is too much for the server.
export function joinWaiting(there: Waiting | undefined, more: Waiting): Waiting | null {
  const text = joinDrafts(there?.text ?? "", more.text);
  const files = [...(there?.files ?? []), ...more.files];
  return text.length > MAX_CHAT_TEXT || files.length > MAX_FILES ? null : { ...more, text, files };
}

// Without an answer, or when the user stopped it, the message may no longer fit: then it is the user's again.
export function nextFor(state: ChatSummary["state"]): "wait" | "send" | "give-back" {
  if (state === "ready") return "send";
  return state === "failed" ? "give-back" : "wait";
}

function readAll(): Map<string, Waiting> {
  try {
    const value: unknown = JSON.parse(readTab(KEY) ?? "[]");
    return new Map(Array.isArray(value) ? (value as [string, Waiting][]) : []);
  } catch {
    return new Map();
  }
}

export function createWaiting() {
  const all = readAll();
  const save = () => writeTab(KEY, JSON.stringify([...all]));
  return {
    get: (id: string | null) => (id === null ? undefined : all.get(id)),
    ids: () => [...all.keys()],
    put(id: string, message: Waiting) {
      all.set(id, message);
      save();
    },
    // Gone from here before it is sent, so that nothing can be sent twice.
    take(id: string): Waiting | undefined {
      const message = all.get(id);
      all.delete(id);
      save();
      return message;
    },
  };
}

// The arrow keys in the box: from an empty box, or from an earlier message that is unchanged, to the one before or
// after it. Null: the arrow only moves the cursor.
export function recall(sent: string[], shown: string, key: string): string | null {
  const step = key === "ArrowUp" ? -1 : key === "ArrowDown" ? 1 : 0;
  const at = shown === "" ? sent.length : sent.lastIndexOf(shown);
  if (step === 0 || at < 0 || (shown === "" && step === 1)) return null;
  const to = at + step;
  if (to < 0) return null;
  return sent.at(to >= sent.length ? sent.length : to) ?? "";
}
