// The arithmetic behind windows that can be moved and resized. No page in here, so it can be tested.
export type Box = { x: number; y: number; w: number; h: number };
export type View = { w: number; h: number };
// Which sides follow the pointer: "e", "s", "w", "se" or "sw".
export type Side = string;

export const MIN_WINDOW = { w: 300, h: 240 };
const clamp = (value: number, min: number, max: number) => Math.round(Math.max(min, Math.min(max, value)));

// A pane beside another one: `rest` is what the other one keeps at least.
export const clampPane = (width: number, min: number, available: number, rest: number) =>
  clamp(width, min, Math.max(min, available - rest));

// Never larger than the page, and always wholly on it, so that its buttons can be reached.
export function fitBox({ x, y, w, h }: Box, view: View): Box {
  const width = clamp(w, Math.min(MIN_WINDOW.w, view.w), view.w);
  const height = clamp(h, Math.min(MIN_WINDOW.h, view.h), view.h);
  return { x: clamp(x, 0, view.w - width), y: clamp(y, 0, view.h - height), w: width, h: height };
}

export function resizeBox(box: Box, side: Side, dx: number, dy: number, view: View): Box {
  let { x, w, h } = box;
  if (side.includes("e")) w = clamp(w + dx, MIN_WINDOW.w, view.w - x);
  if (side.includes("s")) h = clamp(h + dy, MIN_WINDOW.h, view.h - box.y);
  if (side.includes("w")) {
    const right = x + w; // this side stays where it is
    x = clamp(x + dx, 0, right - MIN_WINDOW.w);
    w = right - x;
  }
  return fitBox({ x, y: box.y, w, h }, view);
}

// A window in the middle of the page grows to both sides, so the side under the pointer moves half as far.
export function resizeCentered({ w, h }: View, side: Side, dx: number, dy: number, view: View): View {
  const wide = side.includes("w") ? -dx : side.includes("e") ? dx : 0;
  const high = side.includes("s") ? dy : 0;
  return {
    w: clamp(w + 2 * wide, Math.min(MIN_WINDOW.w, view.w), view.w * 0.97),
    h: clamp(h + 2 * high, Math.min(MIN_WINDOW.h, view.h), view.h * 0.95),
  };
}
