import { describe, expect, test } from "vitest";
import { isTyping, listKey, placeOf } from "./box-rules.ts";

const press = (key: string, change: object = {}) => ({
  ...{ key, isComposing: false, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false },
  ...change,
});

test("only typing opens the list", () => {
  for (const kind of ["insertText", "insertCompositionText", "deleteContentBackward", "deleteWordBackward"]) {
    expect(isTyping(kind)).toBe(true);
  }
  const others = [
    "insertFromPaste",
    "insertFromDrop",
    "insertLineBreak",
    "historyUndo",
    "deleteByCut",
    undefined,
  ];
  for (const kind of others) expect(isTyping(kind)).toBe(false);
});

describe("a key while the list is there", () => {
  test("Enter and Tab choose, so nothing is sent by mistake", () => {
    expect([listKey(press("Enter"), 3), listKey(press("Tab"), 3)]).toEqual(["choose", "choose"]);
    expect(listKey(press("Enter", { ctrlKey: true }), 3)).toBe("choose");
    expect(listKey(press("Enter", { metaKey: true }), 3)).toBe("choose");
  });

  test("nor while the files are still on their way", () => {
    expect([listKey(press("Enter"), null), listKey(press("Tab"), null)]).toEqual(["wait", "wait"]);
    expect(listKey(press("ArrowDown"), null)).toBeNull();
  });

  test("with nothing to choose from, Enter sends as always", () => {
    expect([listKey(press("Enter"), 0), listKey(press("ArrowUp"), 0)]).toEqual([null, null]);
  });

  test("Escape closes it, whatever is in it", () => {
    for (const count of [null, 0, 3]) expect(listKey(press("Escape"), count)).toBe("close");
  });

  test("the arrows move, but not together with another key", () => {
    expect([listKey(press("ArrowUp"), 3), listKey(press("ArrowDown"), 3)]).toEqual(["up", "down"]);
    for (const held of ["shiftKey", "altKey", "ctrlKey", "metaKey"]) {
      expect(listKey(press("ArrowUp", { [held]: true }), 3)).toBeNull();
    }
  });

  test("a new line, leaving the box and typing stay what they are", () => {
    expect(listKey(press("Enter", { shiftKey: true }), 3)).toBeNull();
    expect(listKey(press("Tab", { shiftKey: true }), 3)).toBeNull();
    for (const key of ["a", " ", "Backspace", "Home", "ArrowLeft"]) expect(listKey(press(key), 3)).toBeNull();
  });

  test("while a word is being composed, every key is about that word", () => {
    for (const key of ["Enter", "Tab", "Escape", "ArrowUp", "ArrowDown"]) {
      expect(listKey(press(key, { isComposing: true }), 3)).toBeNull();
    }
  });
});

describe("where it stands", () => {
  const seen = { offsetTop: 0, height: 900 };
  test("above the box where there is room, even when there is more below", () => {
    expect(placeOf({ top: 700, bottom: 800 }, seen)).toEqual({ isAbove: true, room: 686 });
    expect(placeOf({ top: 300, bottom: 400 }, seen)).toEqual({ isAbove: true, room: 286 });
  });

  test("below it when it is close to the top", () => {
    expect(placeOf({ top: 60, bottom: 160 }, seen)).toEqual({ isAbove: false, room: 726 });
  });

  test("never higher than what can be seen, also above a keyboard on the screen", () => {
    expect(placeOf({ top: 760, bottom: 830 }, { offsetTop: 404, height: 440 })).toEqual({
      ...{ isAbove: true, room: 342 },
    });
    expect(placeOf({ top: 5, bottom: 195 }, { offsetTop: 0, height: 200 }).room).toBe(0);
  });
});
