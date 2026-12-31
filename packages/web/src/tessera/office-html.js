// The words in the office: the names at the desks, the signs on the wall, and the list in a narrow window. Where
// they stand is said by office.js. Everything that comes from the server is escaped.
import { escapeHtml, renderPixelMascot } from "./design.js";
import { headingOf } from "./runs.ts";
import { needsUser, stateWord } from "./step-parts.js";
import { signOf, tileSign } from "./tiles.js";

export const nameOf = ({ card }) => headingOf(card.title).title;
const wordOf = ({ card }) => (card.isPaused && !needsUser(card) ? "Paused" : stateWord(card));
const saysOf = (worker) => `${nameOf(worker)}. ${worker.card.agentLabel}. ${wordOf(worker)}.`;

// What both the name at a desk and its line in the list are: a button for the step's card.
const pickOf = (key, isOn) =>
  `type="button" data-action="office-pick" data-office="${escapeHtml(key)}" aria-pressed="${isOn}"`;

// At work: who it is, because what it does stands above its head. All others: how it is with the step.
const AT_WORK = ["Starting", "Working"];
const isAtWork = ({ card }) => AT_WORK.includes(card.state) && !card.isPaused;

export function tagHtml(worker, isOn, style) {
  const { card, key } = worker;
  const says = escapeHtml(saysOf(worker));
  const second = isAtWork(worker)
    ? `<span class="office-who">${escapeHtml(card.agentLabel)}</span>`
    : `<b class="office-who">${escapeHtml(wordOf(worker))}</b>`;
  return `<button data-key="tag-${escapeHtml(key)}" ${pickOf(key, isOn)} title="${says}" aria-label="${says}" class="office-tag step-${signOf(card.state)} ${isOn ? "is-on" : ""}" data-style="${style}">
    <span class="office-name">${escapeHtml(nameOf(worker))}</span>
    ${second}
  </button>`;
}

// Written on the wall behind who works there, or on the floor's edge.
export const signHtml = (text, style, look = "") =>
  `<span class="office-sign ${look}" aria-hidden="true" data-style="${style}">${text}</span>`;

// Those who never leave: a button over the desk. The mouse presses the picture itself, which also knows who stands
// before it; the button is for the keyboard, and for who hears the page.
export function stationHtml({ key, name, doing }, isOn, style) {
  const says = escapeHtml(doing === undefined ? name : `${name}. ${doing}.`);
  return `<button data-key="station-${key}" ${pickOf(key, isOn)} aria-label="${says}" class="office-station ${isOn ? "is-on" : ""}" data-style="${style}"></button>`;
}

export const leadRowHtml = (isOn, word, isCalling) =>
  `<button data-key="row-lead" ${pickOf("lead", isOn)} class="row office-row ${isCalling ? "step-needs" : ""}"><span class="office-face">${renderPixelMascot("Lead", "idle", 16)}</span><span class="min-w-0 flex-1 truncate">The Lead</span><b>${escapeHtml(word)}</b></button>`;

// `doing`: what it does right now, if that is known.
export function rowHtml(worker, isOn, doing) {
  const { card, key } = worker;
  const word = doing ?? wordOf(worker);
  return `<button data-key="row-${escapeHtml(key)}" ${pickOf(key, isOn)} class="row office-row step-${signOf(card.state)}">${tileSign(signOf(card.state))}<span class="min-w-0 flex-1 truncate">${escapeHtml(nameOf(worker))}</span><b>${escapeHtml(word)}</b></button>`;
}

export const moreHtml = (left) =>
  left === 0 ? "" : `<p class="office-more">${left} more step${left === 1 ? "" : "s"} in your plans</p>`;

export const EMPTY = `<div class="office-empty"><h2>The office is quiet</h2><p>Say what you want to build. Once you start the plan, everybody comes in and takes a desk.</p><button type="button" data-action="nav-home" class="btn btn-main">New chat</button></div>`;

export const SHELL = `<div id="office" class="office" data-own>
    <div id="office-view" class="office-view"><canvas aria-hidden="true"></canvas><div id="office-tags" role="group" aria-label="Who is in the office"></div><ul id="office-bubbles" aria-label="What everybody does now"></ul></div>
    <div id="office-list" class="office-list"></div>
    <div id="office-side"></div>
  </div>`;
