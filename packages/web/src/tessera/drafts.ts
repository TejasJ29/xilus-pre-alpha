// What is typed in a message box and not sent, kept so that a reload of the page does not lose it. Only for
// this tab, and gone when it is closed: it can hold anything, so it is not left on the disk for good.
import { readTab, writeTab } from "../studio/lib/saved.ts";

const KEY = "tessera-drafts";
const MAX_DRAFTS = 30;

export type Drafts = {
  get: (id: string) => string | undefined;
  set: (id: string, text: string) => void;
  delete: (id: string) => void;
};

function readAll(): [string, string][] {
  try {
    const value: unknown = JSON.parse(readTab(KEY) ?? "[]");
    if (!Array.isArray(value)) return [];
    return value.filter(
      (one): one is [string, string] =>
        Array.isArray(one) && typeof one[0] === "string" && typeof one[1] === "string",
    );
  } catch {
    return [];
  }
}

// `group` keeps the boxes of different screens apart.
export function createDrafts(group: string): Drafts {
  const keyOf = (id: string) => `${group}:${id}`;
  // The newest last. An empty text is no draft.
  function change(id: string, text: string): void {
    const rest = readAll().filter(([key]) => key !== keyOf(id));
    const all = text === "" ? rest : [...rest, [keyOf(id), text]];
    writeTab(KEY, JSON.stringify(all.slice(-MAX_DRAFTS)));
  }
  return {
    get: (id) => readAll().find(([key]) => key === keyOf(id))?.[1],
    set: change,
    delete: (id) => change(id, ""),
  };
}
