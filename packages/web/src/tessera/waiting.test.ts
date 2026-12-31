import { describe, expect, test } from "vitest";
import { MAX_CHAT_TEXT } from "./chat.ts";
import { keyNames, SHORTCUTS, shortcutOf } from "./keys.ts";
import { createWaiting, joinWaiting, nextFor, recall } from "./waiting.ts";

const message = (text: string, planMode = false) => ({ text, files: [], planMode });

describe("a message that waits for the answer", () => {
  test("what is written after it is added, and too much is refused", () => {
    expect(joinWaiting(undefined, message("a"))).toEqual(message("a"));
    expect(joinWaiting(message("a"), message("b", true))).toEqual(message("a\n\nb", true));
    expect(joinWaiting(message("a"), message("b".repeat(MAX_CHAT_TEXT)))).toBeNull();
  });

  test("goes out after an answer, and comes back when there is none", () => {
    expect([nextFor("answering"), nextFor(undefined)]).toEqual(["wait", "wait"]);
    expect([nextFor("ready"), nextFor("failed")]).toEqual(["send", "give-back"]);
  });

  test("stays over a reload, and is taken only once", () => {
    createWaiting().put("c", message("a"));
    const later = createWaiting();
    expect(later.ids()).toEqual(["c"]);
    expect(later.take("c")).toEqual(message("a"));
    expect(later.take("c")).toBeUndefined();
    expect(createWaiting().ids()).toEqual([]);
  });
});

test("the arrows go through what was sent, and leave own words alone", () => {
  const sent = ["one", "two"];
  expect(recall(sent, "", "ArrowUp")).toBe("two");
  expect(recall(sent, "two", "ArrowUp")).toBe("one");
  expect(recall(sent, "one", "ArrowUp")).toBeNull();
  expect(recall(sent, "one", "ArrowDown")).toBe("two");
  expect(recall(sent, "two", "ArrowDown")).toBe("");
  expect(recall(sent, "", "ArrowDown")).toBeNull();
  expect(recall(sent, "my own", "ArrowUp")).toBeNull();
  expect(recall([], "", "ArrowUp")).toBeNull();
});

describe("shortcuts", () => {
  const press = (change: object) => ({
    ...{ key: "", code: "", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false },
    ...change,
  });

  test("are found by their keys, on a Mac too", () => {
    expect(shortcutOf(press({ key: "k", code: "KeyK", ctrlKey: true }))).toBe("search");
    expect(shortcutOf(press({ key: "k", code: "KeyK", metaKey: true }))).toBe("search");
    expect(shortcutOf(press({ key: "˜", code: "KeyN", altKey: true }))).toBe("new");
    expect(shortcutOf(press({ key: "n", code: "KeyN" }))).toBeNull();
    expect(shortcutOf(press({ key: "n", code: "KeyN", altKey: true, ctrlKey: true }))).toBeNull();
  });

  test("no keys twice", () => {
    const all = SHORTCUTS.map(({ keys }) => keys.join("+"));
    expect(new Set(all).size).toBe(all.length);
    expect(keyNames(["Ctrl", "K"], true)).toEqual(["⌘", "K"]);
  });
});
