import { expect, it } from "vitest";
import { clampPane, fitBox, MIN_WINDOW, resizeBox, resizeCentered } from "./window-sizes.ts";

const view = { w: 1000, h: 700 };
const box = { x: 100, y: 50, w: 400, h: 500 };

it("keeps a pane wide enough, and leaves room for the other one", () => {
  expect(clampPane(100, 300, 1000, 320)).toBe(300);
  expect(clampPane(900, 300, 1000, 320)).toBe(680);
  expect(clampPane(500, 300, 400, 320)).toBe(300); // a very narrow page
});

it("keeps a window on the page", () => {
  expect(fitBox({ ...box, x: 900, y: -30 }, view)).toEqual({ ...box, x: 600, y: 0 });
  expect(fitBox({ x: 0, y: 0, w: 5000, h: 5000 }, view)).toEqual({ x: 0, y: 0, w: 1000, h: 700 });
});

it("moves only the side that is pulled", () => {
  expect(resizeBox(box, "se", 50, 20, view)).toEqual({ ...box, w: 450, h: 520 });
  expect(resizeBox(box, "w", 40, 99, view)).toEqual({ ...box, x: 140, w: 360 });
  expect(resizeBox(box, "w", 900, 0, view)).toEqual({ ...box, x: 200, w: MIN_WINDOW.w });
  expect(resizeBox(box, "e", 9000, 0, view)).toEqual({ ...box, w: 900 });
});

it("resizes a centered window on both sides", () => {
  expect(resizeCentered({ w: 500, h: 400 }, "se", 50, 30, view)).toEqual({ w: 600, h: 460 });
  expect(resizeCentered({ w: 500, h: 400 }, "sw", -50, 900, view)).toEqual({ w: 600, h: 665 });
});
