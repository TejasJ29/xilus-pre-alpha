/* global document, window, localStorage */
// Windows the user can resize by dragging an edge: the sidebar, the chat beside the agents, the review and
// settings windows. The chat and the preview can also float over the page, to be moved around.
//
// An element says what dragging it does with data-drag: "pane:<name>", "move:<name>",
// "size:<name>:<side>" for a floating window, or "modal:<name>:<side>" for one in the middle.
import { clampPane, fitBox, resizeBox, resizeCentered } from "./window-sizes.ts";

const STORE = "tessera-windows"; // only sizes and places, kept in this browser
const PANES = { sidebar: { min: 200, rest: 700, start: 256 }, chat: { min: 300, rest: 320, start: 420 } };
const FLOATS = {
  chat: () => ({ x: window.innerWidth - 460, y: 70, w: 430, h: window.innerHeight - 110 }),
  preview: () => ({
    x: Math.round(window.innerWidth * 0.3),
    y: 70,
    w: Math.round(window.innerWidth * 0.6),
    h: window.innerHeight - 130,
  }),
};
const KEY_STEP = 24;

const isNumber = (value) => typeof value === "number" && Number.isFinite(value);
const allNumbers = (value, names) =>
  typeof value === "object" && value !== null && names.every((name) => isNumber(value[name]));

// What is stored can be old or broken, so only what still fits is taken.
function load() {
  const state = { panes: new Map(), boxes: new Map(), floating: new Set(), modals: new Map() };
  try {
    const saved = JSON.parse(localStorage.getItem(STORE) ?? "{}");
    for (const [name, width] of saved.panes ?? []) if (isNumber(width)) state.panes.set(name, width);
    for (const [name, box] of saved.boxes ?? [])
      if (allNumbers(box, ["x", "y", "w", "h"])) state.boxes.set(name, box);
    for (const name of saved.floating ?? []) if (Object.hasOwn(FLOATS, name)) state.floating.add(name);
    for (const [name, size] of saved.modals ?? [])
      if (allNumbers(size, ["w", "h"])) state.modals.set(name, size);
  } catch {
    // Without them every window has its first size.
  }
  return state;
}
const state = load();

function save() {
  const { panes, boxes, floating, modals } = state;
  try {
    localStorage.setItem(
      STORE,
      JSON.stringify({ panes: [...panes], boxes: [...boxes], floating: [...floating], modals: [...modals] }),
    );
  } catch {
    // Storage can be switched off; the sizes then last until the page is closed.
  }
}

const view = () => ({ w: window.innerWidth, h: window.innerHeight });
const find = (name) => document.querySelector(`[data-window="${name}"]`);

export const isFloating = (name) => state.floating.has(name);
export function setFloating(name, floats) {
  if (floats) state.floating.add(name);
  else state.floating.delete(name);
  save();
}

// How wide a pane is now. `available`: of the row it is in.
export function paneWidth(name, available) {
  const { min, rest, start } = PANES[name];
  return clampPane(state.panes.get(name) ?? start, min, available, rest);
}

const rowOf = (pane) => pane.parentElement.clientWidth;
export function drawPane(name) {
  const pane = find(name);
  if (pane !== null) pane.style.width = `${paneWidth(name, rowOf(pane))}px`;
}

const boxOf = (name) => fitBox(state.boxes.get(name) ?? FLOATS[name](), view());

// Moves only styles: a frame that moved in the page would load its page again.
export function drawFloat(name, floats) {
  const el = find(name);
  if (el === null) return;
  el.classList.toggle("tessera-float", floats);
  const { x, y, w, h } = floats ? boxOf(name) : {};
  const px = (value) => (floats ? `${value}px` : "");
  Object.assign(el.style, { left: px(x), top: px(y), width: px(w), height: px(h) });
}

const SIDES = {
  e: "top-0 right-0 h-full w-1.5 cursor-ew-resize",
  w: "top-0 left-0 h-full w-1.5 cursor-ew-resize",
  s: "bottom-0 left-0 h-1.5 w-full cursor-ns-resize",
  sw: "bottom-0 left-0 h-4 w-4 cursor-nesw-resize",
  se: "tessera-grip right-0 bottom-0 h-4 w-4 cursor-nwse-resize",
};
const sideHandles = (kind, name, more = "") =>
  Object.entries(SIDES)
    .map(
      ([side, classes]) =>
        `<div data-drag="${kind}:${name}:${side}" class="tessera-handle absolute z-20 ${classes} ${more}" aria-hidden="true"></div>`,
    )
    .join("");
export const floatHandles = (name) => sideHandles("size", name, "tessera-float-only");
export const modalHandles = (name) => sideHandles("modal", name);

// For data-style. Nothing while the user never changed it: then the window fits its text.
export function modalStyle(name) {
  const size = state.modals.get(name);
  if (size === undefined) return "";
  const { w, h } = resizeCentered(size, "", 0, 0, view());
  return `width:${w}px;height:${h}px;max-width:none;max-height:none`;
}

// What a drag that began here does with the way the pointer went.
function dragOf(handle) {
  const [kind, name, side = ""] = handle.dataset.drag.split(":");
  const el = find(name);
  if (el === null) return null;
  if (kind === "pane") {
    const width = el.offsetWidth;
    return (dx) => {
      state.panes.set(name, clampPane(width + dx, PANES[name].min, rowOf(el), PANES[name].rest));
      drawPane(name);
    };
  }
  if (kind === "modal") {
    const start = { w: el.offsetWidth, h: el.offsetHeight };
    return (dx, dy) => {
      state.modals.set(name, resizeCentered(start, side, dx, dy, view()));
      el.style.cssText = modalStyle(name);
    };
  }
  if (!isFloating(name)) return null;
  const start = boxOf(name);
  return (dx, dy) => {
    const moved = { ...start, x: start.x + dx, y: start.y + dy };
    state.boxes.set(name, kind === "move" ? fitBox(moved, view()) : resizeBox(start, side, dx, dy, view()));
    drawFloat(name, true);
  };
}

// `onEnd`: a pane has a new width, so what is beside it may want to fit itself anew.
export function listenForDrags(onEnd) {
  document.addEventListener("pointerdown", (e) => {
    const handle = e.target.closest("[data-drag]");
    if (handle === null || e.button !== 0 || e.target.closest("button, a, input, textarea")) return;
    const drag = dragOf(handle);
    if (drag === null) return;
    e.preventDefault();
    // All moves come here from now on, also those over the frame of the preview.
    handle.setPointerCapture(e.pointerId);
    const move = (now) => drag(now.clientX - e.clientX, now.clientY - e.clientY);
    const end = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("lostpointercapture", end);
      save();
      if (handle.dataset.drag.startsWith("pane:")) onEnd();
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("lostpointercapture", end);
  });
  document.addEventListener("dblclick", (e) => {
    const [kind, name] = e.target.closest("[data-drag]")?.dataset.drag.split(":") ?? [];
    if (kind !== "pane") return;
    state.panes.delete(name);
    drawPane(name);
    save();
    onEnd();
  });
  document.addEventListener("keydown", (e) => {
    const step = { ArrowLeft: -KEY_STEP, ArrowRight: KEY_STEP }[e.key];
    const handle = e.target.closest?.('[data-drag^="pane:"]');
    if (step === undefined || !handle) return;
    e.preventDefault();
    dragOf(handle)?.(step, 0);
    save();
    onEnd();
  });
  window.addEventListener("resize", () => {
    for (const name of Object.keys(PANES)) if (find(name)?.style.width && !isFloating(name)) drawPane(name);
    for (const name of Object.keys(FLOATS))
      if (find(name)?.classList.contains("tessera-float")) drawFloat(name, true);
  });
}
