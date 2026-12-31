import { expect, test } from "vitest";
// @ts-expect-error: a plain JavaScript drawing file
import { sidebarGroups } from "./sidebar.js";

const entry = (id: string, state: string | null, change = {}) => ({ id, state, ...change });
const ids = (entries: { id: string }[]) => entries.map(({ id }) => id);

test("every chat stands in one group, and what needs the user is first", () => {
  const view = {
    chats: [
      entry("works", "Working"),
      entry("stuck", "Blocked", { pinned: true }),
      entry("kept", "Done", { pinned: true }),
      entry("away", "Blocked", { isArchived: true }),
    ],
    talks: [entry("talk", null)],
    runs: [entry("old", "Waiting for approval"), entry("older", "Done")],
  };
  const { needs, pinned, archived, open } = sidebarGroups(view);
  expect(ids(needs)).toEqual(["stuck", "old"]);
  expect(ids(pinned)).toEqual(["kept"]);
  expect(ids(archived)).toEqual(["away"]);
  expect([open(view.chats), open(view.talks), open(view.runs)].map(ids)).toEqual([
    ["works"],
    ["talk"],
    ["older"],
  ]);
});
