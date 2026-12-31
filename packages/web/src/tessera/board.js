/* global document, ResizeObserver */
// The steps of a plan, one under the other, with a line beside them that shows what builds on what (rail.ts).
// A step that waits or is done is one line. One that is at work or needs the user is open by itself.
// Everything that comes from the server is escaped.
import { draw } from "./draw.js";
import { escapeHtml, isActiveState, MOODS, renderPixelMascot } from "./design.js";
import { flash, growFrom, pop, scrollTo } from "./motion.js";
import { edgePath, pathOf, railOf } from "./rail.ts";
import { headingOf } from "./runs.ts";
import {
  actionsHtml,
  asideOf,
  bodyHtml,
  callHtml,
  countHtml,
  edgeLook,
  isDone,
  isOver,
  keysOf,
  needsUser,
  stateWord,
  stepsOf,
  viewOf,
} from "./step-parts.js";
import { mosaicRow, signOf, tileSign } from "./tiles.js";

const EDGE_GAP = 15; // from the middle of a sign to where a line begins
const LANE = 26; // from one lane to the next
const ALL_LANES = 104; // with many of them they move together, so that the names keep their room
const laneX = (lane, count) => 13 + lane * Math.min(LANE, ALL_LANES / Math.max(count - 1, 1));

const isOpen = (card, selectedId) =>
  card.id === selectedId ||
  isActiveState(card.state) ||
  needsUser(card) ||
  card.isPaused === true ||
  card.actions.some(({ main }) => main);

function stepHtml(card, view) {
  const { rail, selectedId, lit, numbers, talks } = view;
  const isSelected = card.id === selectedId;
  const isWide = isOpen(card, selectedId);
  const isWorking = isActiveState(card.state);
  const { title } = headingOf(card.title);
  const number = numbers.get(card.id);
  const asking = talks.some(({ a, b, isWaiting }) => isWaiting && (a.id === card.id || b.id === card.id));
  const id = escapeHtml(card.id);
  const looks = [
    `step-${signOf(card.state)}`,
    isWide ? "is-open" : "",
    isSelected ? "is-selected" : "",
    isOver(card) ? "is-over" : "",
    // What is at work or needs the user is never put in the shade.
    lit !== null && !lit.has(card.id) && !isWorking && !needsUser(card) ? "is-dim" : "",
  ];
  const aside = isWide
    ? `<span class="step-state">${escapeHtml(stateWord(card))}</span>`
    : `<span class="step-aside ${asideOf(card, view) === card.agentLabel ? "is-spare" : ""}" title="${escapeHtml(card.state === "Waiting" ? card.statusLine : "")}">${escapeHtml(asideOf(card, view))}</span>`;
  return `<li data-key="${escapeHtml(view.keys.get(card.id))}" data-move data-enter class="step ${looks.join(" ")}" data-style="padding-left:${laneX(rail.count - 1, rail.count) + 24}px">
    <span class="step-sign" data-sign="${id}" data-style="left:${laneX(rail.lanes.get(card.id) ?? 0, rail.count) - 9.5}px">${tileSign(signOf(card.state), { size: 19, label: stateWord(card) })}</span>
    <div data-node-card="true" data-action="select-task" data-task-id="${id}" class="step-card">
      <div class="step-head">
        ${isWorking ? `<span class="step-figure" data-key="figure">${renderPixelMascot(card.agent, MOODS[card.state], 30)}</span>` : ""}
        <button type="button" data-action="select-task" data-task-id="${id}" aria-expanded="${isWide}" class="step-title">${number === undefined ? "" : `<span class="step-number">${number}</span>`}<span class="step-name">${escapeHtml(title)}</span></button>
        ${asking ? '<span class="step-asking" title="The agents are talking"><i data-lucide="message-square"></i><span class="sr-only">The agents are talking.</span></span>' : ""}
        ${isWide ? "" : `<span class="step-hover">${actionsHtml(card, { ...view, isSelected: true })}</span>`}${aside}
      </div>
      ${
        isWide
          ? `<div class="step-body">
        ${bodyHtml(card, { ...view, isSelected })}
      </div>`
          : ""
      }
    </div>
  </li>`;
}

// What stands above the steps: how far it is, and what is waiting for the user.
function headHtml(run, { approvalHtml, why }) {
  const tiles = stepsOf(run).map(({ id, state, title }) => ({ id, state, title: headingOf(title).title }));
  const progress = tiles.length === 0 ? "" : mosaicRow(tiles, "show-task") + countHtml(run, why);
  return `<header class="board-head">
    ${progress}${callHtml(run)}<span class="grow"></span>${approvalHtml}
  </header>`;
}

// `selectedId`: the step whose details are open. `canChange`: the plan has not started, so its steps can still be
// changed by hand. `approvalHtml`: the choice who accepts finished steps.
function boardHtml(run, { selectedId, busy, talks, canChange, approvalHtml, why }) {
  const rail = railOf(run.tasks);
  const byId = new Map(run.tasks.map((card) => [card.id, card]));
  const view = { ...viewOf(run, { selectedId, busy, talks, canChange }), rail };
  const cards = rail.order.map((id) => byId.get(id));
  return `<div class="board">
    ${headHtml(run, { approvalHtml, why })}
    ${run.plan.basicCheck ? '<p class="board-note" data-key="basic-check">Xilus added a basic check, because the project had none.</p>' : ""}
    <div class="board-scroll" data-key="scroll"><div class="board-steps">
      <div class="rail" data-own aria-hidden="true"></div>
      <ol>${cards.map((card) => stepHtml(card, view)).join("")}</ol>
    </div></div>
  </div>`;
}

const GHOSTS = [72, 54, 63];
const ghostsHtml = `<div class="board-ghosts" aria-hidden="true">${GHOSTS.map((width) => `<span data-style="width:${width}%"></span>`).join("")}</div>`;
// `picture`: what will be here, only hinted at.
export const emptyBoardHtml = ({ title, text, button }, picture = ghostsHtml) => `<div class="board-empty">
    ${picture}
    <h2>${escapeHtml(title)}</h2>
    <p>${escapeHtml(text)}</p>
    ${button ?? ""}
  </div>`;

function drawRail(mount, run, selectedId) {
  const holder = mount.querySelector(".rail");
  if (holder === null) return;
  // Where they are in the end, also while a step is still moving there.
  const signs = new Map(
    [...mount.querySelectorAll("[data-sign]")].map((el) => [
      el.dataset.sign,
      Math.round(el.closest(".step").offsetTop + el.offsetTop + el.offsetHeight / 2),
    ]),
  );
  const rail = railOf(run.tasks);
  const cards = new Map(run.tasks.map((card) => [card.id, card]));
  const lit = cards.has(selectedId) ? pathOf(run.tasks, selectedId) : null;
  const keys = keysOf(run);
  const lines = rail.edges.map(({ from, to, lane }) => {
    const ends = [from, to].map((id) => ({
      x: laneX(rail.lanes.get(id) ?? 0, rail.count),
      y: signs.get(id) ?? 0,
    }));
    const d = edgePath(ends[0], ends[1], laneX(lane, rail.count), EDGE_GAP);
    const dim = lit !== null && !(lit.has(from) && lit.has(to)) ? "is-dim" : "";
    const key = escapeHtml(`${keys.get(from)}/${keys.get(to)}`);
    return `<g data-key="${key}" class="edge ${edgeLook(cards.get(from), cards.get(to))} ${dim}"><path class="edge-plan" d="${d}" /><path class="edge-done" pathLength="1" d="${d}" /><path class="edge-tile" d="${d}" /></g>`;
  });
  draw(
    holder,
    `<svg width="${laneX(rail.count - 1, rail.count) + 14}" height="100%">${lines.join("")}</svg>`,
  );
}

const states = new WeakMap(); // the board: {runId, done}, the steps that were done when it was drawn the last time

// A step that was just finished is greeted; with the last one, the whole row.
function greet(mount, run) {
  const done = new Set(run.tasks.filter(isDone).map(({ id }) => id));
  const last = states.get(mount);
  states.set(mount, { runId: run.id, done });
  if (last?.runId !== run.id) return;
  const news = run.tasks.filter(({ id }) => done.has(id) && !last.done.has(id));
  const tiles = [...mount.querySelectorAll(".mosaic-tile")];
  if (news.some(({ kind }) => kind === "final")) return tiles.forEach((el, index) => pop(el, index * 60));
  for (const { id } of news) pop(tiles.find(({ dataset }) => dataset.taskId === id));
}

const watched = new WeakMap(); // the board: what draws its line again when a step grows

const heightsOf = (mount) =>
  new Map([...mount.querySelectorAll(".step")].map((el) => [el.dataset.key, el.offsetHeight]));

export function drawBoard(mount, run, options) {
  const before = heightsOf(mount);
  const isOther = states.get(mount)?.runId !== run.id;
  draw(mount, boardHtml(run, options));
  if (isOther) mount.querySelector(".board-scroll").scrollTop = 0;
  for (const el of mount.querySelectorAll(".step")) {
    const height = before.get(el.dataset.key);
    if (height !== undefined) growFrom(el, height);
  }
  greet(mount, run);
  const redraw = () => drawRail(mount, run, options.selectedId);
  redraw();
  watched.get(mount)?.disconnect();
  const observer = new ResizeObserver(redraw);
  for (const el of mount.querySelectorAll(".step")) observer.observe(el);
  watched.set(mount, observer);
}

// Brings the user to a step.
export function showStep(id) {
  const card = [...document.querySelectorAll(".step-card")].find(({ dataset }) => dataset.taskId === id);
  if (card === undefined) return;
  scrollTo(card.closest(".step"));
  flash(card);
}
