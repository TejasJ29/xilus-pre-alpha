import { describe, expect, test } from "vitest";
import {
  DIVIDER,
  dividerRange,
  FIRST_LAYOUT,
  firstFloat,
  keepInside,
  moveDivider,
  readLayout,
  widthsFor,
} from "./layout.ts";

const sum = ({ chat, work, preview }: ReturnType<typeof widthsFor>) => chat + work + preview;

describe("parts in a row", () => {
  test("fill the whole width", () => {
    expect(sum(widthsFor(FIRST_LAYOUT, 1440, true))).toBe(1440 - 2 * DIVIDER);
    expect(sum(widthsFor(FIRST_LAYOUT, 1440, false))).toBe(1440 - DIVIDER);
  });
  test("on a small screen all three still have a usable width", () => {
    const { chat, work, preview } = widthsFor({ ...FIRST_LAYOUT, chat: 900, preview: 900 }, 1024, true);
    expect(chat).toBeGreaterThanOrEqual(280);
    expect(work).toBeGreaterThanOrEqual(340);
    expect(preview).toBeGreaterThanOrEqual(300);
    expect(chat + work + preview + 2 * DIVIDER).toBe(1024);
  });
  test("a floating part takes no room", () => {
    const floats = { chat: firstFloat("chat", { width: 1440, height: 900 }), preview: null };
    expect(widthsFor({ ...FIRST_LAYOUT, floats }, 1440, false)).toEqual({ chat: 0, preview: 0, work: 1440 });
  });
});

describe("moving a divider", () => {
  test("to the right: the talk grows, the preview shrinks", () => {
    expect(moveDivider(FIRST_LAYOUT, "chat", 50, 1440, true).chat).toBe(450);
    expect(moveDivider(FIRST_LAYOUT, "preview", 50, 1440, true).preview).toBe(430);
  });
  test("stops at the limits, and comes back at once from there", () => {
    const wide = moveDivider(FIRST_LAYOUT, "chat", 5000, 1440, false);
    const { max, now } = dividerRange(wide, "chat", 1440, false);
    expect(now).toBe(max);
    expect(moveDivider(wide, "chat", -16, 1440, false).chat).toBe(max - 16);
  });
});

test("a floating window can always be grabbed again, also after the browser became smaller", () => {
  const room = { width: 800, height: 600 };
  const rect = keepInside({ left: 5000, top: -300, width: 9000, height: 10 }, room);
  expect(rect).toEqual({ left: 720, top: 0, width: 800, height: 240 });
});

test("damaged or missing sizes lead to the first ones", () => {
  expect(readLayout(null)).toEqual(FIRST_LAYOUT);
  expect(readLayout("{nonsense")).toEqual(FIRST_LAYOUT);
  expect(readLayout('{"chat":"wide","floats":{"chat":{"left":1}}}')).toEqual(FIRST_LAYOUT);
  const kept = { ...FIRST_LAYOUT, chat: 333 };
  expect(readLayout(JSON.stringify(kept))).toEqual(kept);
});
