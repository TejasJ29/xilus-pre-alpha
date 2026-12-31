import { expect, it } from "vitest";
// @ts-expect-error a plain script of the page, without types
import { chatCommands, chatMarks } from "./chat-menu.js";

it("puts pinned chats first in the search, and finds archived ones only by searching", () => {
  const items = [
    { label: "a", group: "Chats" },
    { label: "b", group: "Chats", archived: true, pinned: true },
    { label: "c", group: "Just talk", pinned: true },
  ];
  const shown = (query: string) =>
    (chatCommands(items, query) as typeof items).map((item) => `${item.group} ${item.label}`);
  expect(shown("")).toEqual(["Pinned c", "Chats a"]);
  expect(shown("b")).toEqual(["Pinned c", "Chats a", "Archived b"]);
});

it("offers no archive while something works for the chat", () => {
  expect(chatMarks("lead", { title: "x", state: "ready" })).toMatchObject({ canArchive: true });
  expect(chatMarks("lead", { title: "x", state: "answering" })).toMatchObject({ canArchive: false });
  expect(chatMarks("lead", { title: "x", state: "ready" }, true)).toMatchObject({ canArchive: false });
});
