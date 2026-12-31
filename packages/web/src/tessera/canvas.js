/* global document, performance, ResizeObserver, setTimeout, clearTimeout */
// The canvas: the steps of a plan as cards on a large sheet, with lines from each step to those that build on
// it. The sheet can be moved and made larger; where everything stands on it is in canvas-layout.ts. A card says
// only what a step is and how it is; the rest is beside the sheet once the card is pressed.
// Everything that comes from the server is escaped.
import { emptyBoardHtml } from "./board.js";
import {
  firstView,
  fitView,
  keepInSight,
  layoutFor,
  layoutOf,
  reveal,
  talkPath,
  zoomAt,
} from "./canvas-layout.ts";
import { draw } from "./draw.js";
import { escapeHtml, isActiveState, isReducedMotion, MOODS, renderPixelMascot } from "./design.js";
import { EASE_OUT, flash, pop } from "./motion.js";
import { headingOf } from "./runs.ts";
import { asideOf, bodyHtml, edgeLook, isDone, isOver, needsUser, stateWord, viewOf } from "./step-parts.js";
import { signOf, tileSign } from "./tiles.js";

const ZOOM_STEP = 1.25;
const KEY_MOVE = 80;
const GRID = 24;

// What the user sees of the sheet. It stays while they look at something else and come back.
let view = { x: 0, y: 0, zoom: 1 };
// "first": what is seen best at the beginning, and it goes along with the work. "all": the whole plan. "own": as
// the user has moved it.
let mode = "first";
let layout = null;
let last = null; // what was drawn: {run, options, done}

const numberHtml = (card, { numbers }) => {
  const number = numbers.get(card.id);
  return number === undefined ? "" : `<span class="step-number">${number}</span>`;
};
const nameHtml = (card, view) =>
  `${numberHtml(card, view)}<span>${escapeHtml(headingOf(card.title).title)}</span>`;

function nodeHtml(card, view) {
  const { x, y, level } = layout.spots.get(card.id);
  const isWorking = isActiveState(card.state);
  const { lit } = view;
  const isDim = lit !== null && !lit.has(card.id) && !isWorking && !needsUser(card);
  const aside = isWorking || needsUser(card) ? stateWord(card) : asideOf(card, view);
  const looks = [
    `step-${signOf(card.state)}`,
    isOver(card) ? "is-over" : "",
    card.id === view.selectedId ? "is-selected" : "",
    isDim ? "is-dim" : "",
  ];
  return `<button type="button" data-key="${escapeHtml(view.keys.get(card.id))}" data-enter data-action="select-task" data-task-id="${escapeHtml(card.id)}" data-level="${level}" aria-expanded="${card.id === view.selectedId}" class="node ${looks.join(" ")}" data-style="translate:${x}px ${y}px">
    ${isWorking ? `<span class="node-figure" data-key="figure" data-enter>${renderPixelMascot(card.agent, MOODS[card.state], 27)}</span>` : ""}
    ${tileSign(signOf(card.state), { size: 19, label: stateWord(card) })}
    <span class="node-text">
      <span class="node-name">${nameHtml(card, view)}</span>
      <span class="node-about"><span class="truncate">${escapeHtml(card.agentLabel)}</span>${messagesHtml(card, view.talks)}<span class="grow"></span>${aside === "" || aside === card.agentLabel ? "" : `<span class="step-state">${escapeHtml(aside)}</span>`}</span>
    </span>
  </button>`;
}

const tileHtml = (d) =>
  `<rect class="node-tile" x="-2.5" y="-2.5" width="5" height="5" data-style="offset-path:path('${d}')" />`;

function lineHtml({ from, to, level, d }, { cards, keys, lit }) {
  const look = edgeLook(cards.get(from), cards.get(to));
  const dim = lit !== null && !(lit.has(from) && lit.has(to)) ? "is-dim" : "";
  const key = escapeHtml(`${keys.get(from)}/${keys.get(to)}`);
  return `<g data-key="${key}" data-level="${level}" class="edge ${look} ${dim}"><path class="edge-plan" d="${d}" /><path class="edge-done" pathLength="1" d="${d}" />${look.includes("is-live") ? tileHtml(d) : ""}</g>`;
}

// Only while somebody waits for an answer. What was said before can be read beside the sheet.
function talkHtml({ key, a, b }) {
  const d = talkPath(layout, a.id, b.id);
  return `<g data-key="talk-${escapeHtml(key)}" class="node-talks"><path d="${d}" />${tileHtml(d)}</g>`;
}

function messagesHtml(card, talks) {
  const own = talks.filter(({ a, b }) => a.id === card.id || b.id === card.id);
  const count = own.reduce((sum, { messages }) => sum + messages.length, 0);
  if (count === 0) return "";
  const isLive = own.some(({ isWaiting }) => isWaiting);
  const label = `${count} message${count === 1 ? "" : "s"} with other agents${isLive ? ". One waits for an answer." : ""}`;
  return `<span class="node-talk ${isLive ? "is-live" : ""}" title="${label}"><i data-lucide="message-square"></i><span class="sr-only">${label}</span><span aria-hidden="true">${count}</span></span>`;
}

function sideHtml(card, view) {
  const name = headingOf(card.title).title;
  return `<aside data-key="side" data-enter aria-label="${escapeHtml(name)}" class="canvas-side step-${signOf(card.state)}">
    <header>
      ${tileSign(signOf(card.state), { size: 19 })}
      <h2>${nameHtml(card, view)}</h2>
      <span class="step-state">${escapeHtml(stateWord(card))}</span>
      <button type="button" data-action="close-task" title="Close" aria-label="Close" class="icon-btn"><i data-lucide="x"></i></button>
    </header>
    <div class="step-body">${bodyHtml(card, { ...view, isSelected: true })}</div>
  </aside>`;
}

const zoomButton = (how, icon, label) =>
  `<button type="button" data-action="canvas-zoom" data-how="${how}" title="${label}" aria-label="${label}" class="icon-btn"><i data-lucide="${icon}"></i></button>`;

function canvasHtml(run, options) {
  const cards = new Map(run.tasks.map((card) => [card.id, card]));
  const known = { ...viewOf(run, options), cards };
  const selected = cards.get(options.selectedId);
  const waiting = options.talks.filter(({ isWaiting }) => isWaiting);
  return `<div class="canvas-view" data-key="view" tabindex="0" role="group" aria-label="The steps as a picture. The arrow keys move it, plus and minus change its size, 0 shows all of it.">
      <div class="canvas-sheet" data-key="sheet">
        <svg width="${layout.width}" height="${layout.height}" aria-hidden="true">${waiting.map(talkHtml).join("")}${layout.lines.map((line) => lineHtml(line, known)).join("")}</svg>
        ${run.tasks.map((card) => nodeHtml(card, known)).join("")}
      </div>
    </div>
    <div class="canvas-zoom" data-key="zoom" role="group" aria-label="Size">
      ${zoomButton("out", "minus", "Smaller")}${zoomButton("in", "plus", "Larger")}${zoomButton("all", "maximize", "Show all")}
    </div>
    ${selected === undefined ? "" : sideHtml(selected, known)}`;
}

// What will be here: one step, and two that build on it.
const GHOSTS = `<svg class="canvas-ghosts" width="236" height="96" viewBox="0 0 236 96" aria-hidden="true">
    <path d="M88 48C118 48 118 20 148 20M88 48C118 48 118 76 148 76" />
    <rect x="1" y="32" width="87" height="32" rx="8" /><rect x="148" y="4" width="87" height="32" rx="8" /><rect x="148" y="60" width="87" height="32" rx="8" />
  </svg>`;

// ---------------------------------------------------------------------------------------------
// What can be seen of the sheet
// ---------------------------------------------------------------------------------------------
const find = (name) => document.querySelector(`#canvas > .canvas-${name}`);
const roomOf = (el) => ({ width: el.clientWidth, height: el.clientHeight });

// The part that nothing lies over. In a narrow window the details come from below.
function freeRoom(el) {
  const room = roomOf(el);
  const side = find("side");
  if (side === null) return room;
  return side.offsetLeft === 0 ? { ...room, height: side.offsetTop } : { ...room, width: side.offsetLeft };
}

const isSame = (a, b) => a.x === b.x && a.y === b.y && a.zoom === b.zoom;

let glideEnd;
// `isSoft`: goes there softly, when it is not the hand of the user that moves it.
function look(next, { isSoft = false, isNew = false } = {}) {
  const el = find("view");
  if (el === null || (isSame(next, view) && !isNew)) return;
  view = next;
  clearTimeout(glideEnd);
  el.classList.toggle("is-gliding", isSoft && !isReducedMotion());
  if (isSoft) glideEnd = setTimeout(() => el.classList.remove("is-gliding"), 320);
  const { x, y, zoom } = view;
  el.firstElementChild.style.transform = `translate(${x}px, ${y}px) scale(${zoom})`;
  el.style.backgroundPosition = `${x}px ${y}px`;
  el.style.backgroundSize = `${GRID * zoom}px ${GRID * zoom}px`;
}

// So that a card can be seen: `from` there, with as little movement as possible.
function withCard(id, from = view) {
  const [el, spot] = [find("view"), layout?.spots.get(id)];
  return el === null || spot === undefined ? from : reveal(from, spot, freeRoom(el));
}

// What the user did with their own hand.
function lookOwn(next, isSoft) {
  mode = "own";
  look(keepInSight(next, layout, roomOf(find("view"))), { isSoft });
}

function zoom(factor, point, isSoft) {
  const { width, height } = freeRoom(find("view"));
  lookOwn(zoomAt(view, factor, point ?? { x: width / 2, y: height / 2 }), isSoft);
}

const move = (x, y, isSoft) => lookOwn({ ...view, x: view.x + x, y: view.y + y }, isSoft);

export function changeZoom(how) {
  if (how === "all") {
    mode = "all";
    redraw();
  } else zoom(how === "in" ? ZOOM_STEP : 1 / ZOOM_STEP, undefined, true);
}

// ---------------------------------------------------------------------------------------------
// Mouse, fingers and keys
// ---------------------------------------------------------------------------------------------
const DRAG_FROM = 4; // less is a hand that is not quite still

function followFingers(canvas) {
  const points = new Map(); // one mouse, or up to two fingers
  let isDrag = false;
  const spanOf = () => {
    const [a, b = a] = [...points.values()];
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, size: Math.hypot(a.x - b.x, a.y - b.y) || 1 };
  };
  const end = ({ pointerId }) => {
    points.delete(pointerId);
    if (points.size === 0) canvas.classList.remove("is-dragging");
  };
  canvas.addEventListener("pointerdown", (e) => {
    if (points.size === 0) isDrag = false;
    if (e.button !== 0 || points.size === 2 || !e.target.closest(".canvas-view")) return;
    points.set(e.pointerId, { x: e.clientX, y: e.clientY });
  });
  canvas.addEventListener("pointermove", (e) => {
    const from = points.get(e.pointerId);
    if (from === undefined) return;
    if (e.buttons === 0) return end(e); // let go outside of the window
    if (!isDrag && Math.hypot(e.clientX - from.x, e.clientY - from.y) < DRAG_FROM) return;
    if (!isDrag) canvas.classList.add("is-dragging");
    isDrag = true;
    // Only now: with it from the start, a card could not be pressed any more.
    find("view").setPointerCapture(e.pointerId);
    const before = spanOf();
    points.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const now = spanOf();
    const { left, top } = canvas.getBoundingClientRect();
    move(now.x - before.x, now.y - before.y);
    if (points.size === 2) zoom(now.size / before.size, { x: now.x - left, y: now.y - top });
  });
  canvas.addEventListener("pointerup", end);
  canvas.addEventListener("pointercancel", end);
  // The end of a drag is no click on what is under it.
  canvas.addEventListener(
    "click",
    (e) => {
      if (isDrag && e.detail > 0) e.stopPropagation();
      isDrag = false;
    },
    true,
  );
}

const PAUSE_MS = 200;
// The wheel of a mouse makes it larger and smaller. Two fingers on a touchpad move it, and pinch it. A wheel
// goes in big steps; a touchpad begins with a small one, and one that began so stays so.
function followWheel(canvas) {
  let before = -Infinity;
  let isWheel = false;
  canvas.addEventListener(
    "wheel",
    (e) => {
      if (!e.target.closest(".canvas-view")) return;
      e.preventDefault();
      const now = performance.now();
      if (now - before > PAUSE_MS) {
        isWheel = e.deltaMode !== 0 || (e.deltaX === 0 && Math.abs(e.deltaY) >= 50);
      }
      before = now;
      const { left, top } = canvas.getBoundingClientRect();
      const point = { x: e.clientX - left, y: e.clientY - top };
      if (isWheel) zoom(e.deltaY < 0 ? 1.12 : 1 / 1.12, point, true);
      else if (e.ctrlKey) zoom(Math.exp(-e.deltaY / 100), point);
      else move(-e.deltaX, -e.deltaY);
    },
    { passive: false },
  );
}

const KEYS = new Map([
  ["ArrowLeft", () => move(KEY_MOVE, 0, true)],
  ["ArrowRight", () => move(-KEY_MOVE, 0, true)],
  ["ArrowUp", () => move(0, KEY_MOVE, true)],
  ["ArrowDown", () => move(0, -KEY_MOVE, true)],
  ["+", () => changeZoom("in")],
  ["=", () => changeZoom("in")],
  ["-", () => changeZoom("out")],
  ["0", () => changeZoom("all")],
]);

function followKeys(canvas) {
  canvas.addEventListener("keydown", (e) => {
    const act = KEYS.get(e.key);
    if (act === undefined || e.ctrlKey || e.metaKey || e.altKey || !e.target.closest(".canvas-view")) return;
    e.preventDefault();
    act();
  });
  // Who goes from card to card with the keyboard sees where they are.
  canvas.addEventListener("focusin", ({ target }) => {
    if (target.matches(".node:focus-visible")) look(withCard(target.dataset.taskId), { isSoft: true });
  });
}

// ---------------------------------------------------------------------------------------------
// Drawing
// ---------------------------------------------------------------------------------------------
// The cards are laid down one after the other, in the order of the work.
function layCards(canvas) {
  if (isReducedMotion()) return;
  for (const el of canvas.querySelectorAll("[data-level]")) {
    const isLine = el.matches(".edge");
    const delay = Math.min(Number(el.dataset.level), 8) * 70 + (isLine ? 90 : 0);
    el.animate(isLine ? [{ opacity: 0 }, {}] : [{ opacity: 0, scale: 0.96 }, {}], {
      ...{ duration: 280, delay, easing: EASE_OUT, fill: "backwards" },
    });
  }
}

// The step it is about now: the first that needs the user, is at work, or comes next.
const currentOf = ({ tasks }) =>
  tasks.find(needsUser) ??
  tasks.find(({ state }) => isActiveState(state)) ??
  tasks.find((card) => !isOver(card)) ??
  tasks.at(-1);

function redraw(isStill = false) {
  const canvas = document.getElementById("canvas");
  if (last !== null && canvas !== null) drawCanvas(canvas.parentElement, last.run, last.options, isStill);
}

function frame(mount) {
  mount.innerHTML = '<section id="canvas" aria-label="Canvas" class="canvas"></section>';
  const canvas = mount.firstElementChild;
  followFingers(canvas);
  followWheel(canvas);
  followKeys(canvas);
  new ResizeObserver(() => {
    if (mode !== "own") redraw(true);
  }).observe(canvas);
  return canvas;
}

// `options`: as for the board, or `empty`: what to say without a plan. `isStill`: only its size has changed, so
// nothing glides.
export function drawCanvas(mount, run, options, isStill = false) {
  const isNew = document.getElementById("canvas") === null;
  const canvas = isNew ? frame(mount) : mount.firstElementChild;
  if (run === undefined) {
    last = null;
    draw(canvas, emptyBoardHtml(options.empty, GHOSTS));
    return;
  }
  const isOther = last?.run.id !== run.id;
  const wasSelected = last?.options.selectedId ?? null;
  const wasDone = last?.done;
  if (isOther) mode = "first";
  const room = roomOf(canvas);
  // The last card comes when the work starts.
  const more = run.plan.status === "proposed" ? 1 : 0;
  layout = mode === "own" ? layoutOf(run.tasks, layout.isDown) : layoutFor(run.tasks, room, more);
  const done = new Set(run.tasks.filter(isDone).map(({ id }) => id));
  last = { run, options, done };
  draw(canvas, canvasHtml(run, options));

  const isFirst = isNew || isOther;
  const isPicked = options.selectedId !== wasSelected;
  if (isPicked && find("side") !== null) find("side").scrollTop = 0;
  const goals = {
    own: () => view,
    all: () => fitView(layout, room),
    first: () => firstView(layout, room, layout.spots.get(currentOf(run)?.id)),
  };
  const goal = goals[mode]();
  look(isPicked || mode === "first" ? withCard(options.selectedId, goal) : goal, {
    isSoft: !isFirst && !isStill,
    isNew: isFirst,
  });
  if (isFirst) layCards(canvas);
  else for (const id of done) if (!wasDone.has(id)) pop(nodeOf(id)?.querySelector(".sign"));
}

const nodeOf = (id) =>
  [...document.querySelectorAll("#canvas .node")].find(({ dataset }) => dataset.taskId === id);

// Brings the user to a step, also when they have moved the sheet away from it.
export function showNode(id) {
  look(withCard(id), { isSoft: true });
  const node = nodeOf(id);
  if (node !== undefined) flash(node);
}
export const focusNode = (id) => nodeOf(id)?.focus({ preventScroll: true });
