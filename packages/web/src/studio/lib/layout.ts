// The three parts of the work screen (talk, work, preview): how wide they are, and where they are when they
// float. Pure sums, so they can be tested without a browser. The sizes are kept in the browser.

export type Rect = { left: number; top: number; width: number; height: number };
export type Side = "chat" | "preview";
export type Layout = {
  chat: number; // wished width in pixels
  preview: number;
  floats: { chat: Rect | null; preview: Rect | null }; // null: it has its place in the row
};
export type Room = { width: number; height: number };

export const DIVIDER = 13; // the line between two parts, with room to grab it
const MIN = { chat: 280, work: 340, preview: 300 };
const MIN_FLOAT = { width: 280, height: 240 };
const KEEP = 80; // of a floating window that must stay on the screen, so it can always be grabbed

export const FIRST_LAYOUT: Layout = { chat: 400, preview: 480, floats: { chat: null, preview: null } };

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), Math.max(min, max));

export type Widths = { chat: number; work: number; preview: number };

// What each part really gets. The work keeps its smallest width first, then the talk, then the preview.
export function widthsFor(layout: Layout, room: number, isPreviewOpen: boolean): Widths {
  const hasChat = layout.floats.chat === null;
  const hasPreview = isPreviewOpen && layout.floats.preview === null;
  const lines = (hasChat ? DIVIDER : 0) + (hasPreview ? DIVIDER : 0);
  const space = room - lines - MIN.work;
  const chat = hasChat ? clamp(layout.chat, MIN.chat, space - (hasPreview ? MIN.preview : 0)) : 0;
  const preview = hasPreview ? clamp(layout.preview, MIN.preview, space - chat) : 0;
  return { chat, preview, work: Math.max(MIN.work, room - lines - chat - preview) };
}

// `by`: how far the divider was moved to the right.
export function moveDivider(
  layout: Layout,
  side: Side,
  by: number,
  room: number,
  isPreviewOpen: boolean,
): Layout {
  // Starts from what is on the screen, not from a wish that did not fit.
  const now = widthsFor(layout, room, isPreviewOpen);
  const wished =
    side === "chat" ? { ...layout, chat: now.chat + by } : { ...layout, preview: now.preview - by };
  const fitted = widthsFor(wished, room, isPreviewOpen);
  return side === "chat" ? { ...wished, chat: fitted.chat } : { ...wished, preview: fitted.preview };
}

// The smallest and largest width a divider can give, for people who cannot see it.
export function dividerRange(layout: Layout, side: Side, room: number, isPreviewOpen: boolean) {
  const at = (value: number) => widthsFor({ ...layout, [side]: value }, room, isPreviewOpen);
  const read = (widths: Widths) => (side === "chat" ? widths.chat : widths.preview);
  return {
    min: read(at(0)),
    max: read(at(Number.MAX_SAFE_INTEGER)),
    now: read(widthsFor(layout, room, isPreviewOpen)),
  };
}

export function keepInside(rect: Rect, room: Room): Rect {
  const width = clamp(rect.width, MIN_FLOAT.width, room.width);
  const height = clamp(rect.height, MIN_FLOAT.height, room.height);
  return {
    ...{ width, height },
    left: clamp(rect.left, KEEP - width, room.width - KEEP),
    top: clamp(rect.top, 0, room.height - KEEP / 2), // the bar at its top is what it is grabbed by
  };
}

export const moveFloat = (rect: Rect, x: number, y: number, room: Room): Rect =>
  keepInside({ ...rect, left: rect.left + x, top: rect.top + y }, room);
export const sizeFloat = (rect: Rect, x: number, y: number, room: Room): Rect =>
  keepInside({ ...rect, width: rect.width + x, height: rect.height + y }, room);

// Where a part goes when it starts to float: the talk at the left, the preview at the right.
export function firstFloat(side: Side, room: Room): Rect {
  const width = Math.min(side === "chat" ? 400 : 560, room.width - 48);
  const height = Math.min(620, room.height - 120);
  return keepInside({ width, height, left: side === "chat" ? 32 : room.width - width - 32, top: 88 }, room);
}

const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
function readRect(value: unknown): Rect | null {
  const { left, top, width, height } = (value ?? {}) as Record<string, unknown>;
  return isNumber(left) && isNumber(top) && isNumber(width) && isNumber(height)
    ? { left, top, width, height }
    : null;
}

// What was kept may come from an older version of the page, or be damaged.
export function readLayout(saved: string | null): Layout {
  try {
    const value = JSON.parse(saved ?? "null") as Partial<Layout> | null;
    return {
      chat: isNumber(value?.chat) ? value.chat : FIRST_LAYOUT.chat,
      preview: isNumber(value?.preview) ? value.preview : FIRST_LAYOUT.preview,
      floats: { chat: readRect(value?.floats?.chat), preview: readRect(value?.floats?.preview) },
    };
  } catch {
    return FIRST_LAYOUT;
  }
}
