/* global document, window, Blob, URL, URLSearchParams */
// The decisions page: who decided what, when and why, the newest first. And the same about one step, in a
// window. The rules are in decisions.ts. Everything from the server is escaped.
import { emptyBoardHtml } from "./board.js";
import {
  csvOf,
  dateAndTimeOf,
  daysOf,
  fileName,
  FILTERS,
  nothingText,
  partsOf,
  placeOf,
  shortened,
  shortReason,
  timeOf,
  withNews,
  withoutName,
  withOlder,
} from "./decisions.ts";
import { escapeHtml, isReducedMotion, renderPixelMascot, renderTesseraLogo } from "./design.js";
import { draw } from "./draw.js";
import { say } from "./panel-parts.js";
import { OLD_LINK_TEXT } from "../token.ts";

const PAGE = 50;
const MOST_KEPT = 300; // rows of a page that is left open for days
const MOVING_ROWS = 15; // more than fit on a screen need not slide
const AT_TOP = 8;

// ---------------------------------------------------------------------------------------------
// One decision
// ---------------------------------------------------------------------------------------------
// In the same pixels as the figures of the Lead and the reviewer: 9 across and 8 down.
const pixels = (look, rects) =>
  `<svg width="18" height="16" viewBox="0 0 9 8" shape-rendering="crispEdges" aria-hidden="true" class="${look}">${rects.map(([x, y, width, height]) => `<rect x="${x}" y="${y}" width="${width}" height="${height}" />`).join("")}</svg>`;
const PERSON = [
  [3, 0, 3, 4],
  [2, 1, 5, 2],
  [1, 5, 7, 1],
  [0, 6, 9, 2],
];
const CHECK_LIST = [0, 3, 6].flatMap((y) => [
  [0, y, 2, 2],
  [3, y + 0.5, 6, 1],
]);
const SIGNS = {
  lead: () => renderPixelMascot("Lead", "still", 18),
  reviewer: () => renderPixelMascot("Reviewer", "still", 18),
  you: () => pixels("decision-you", PERSON),
  checks: () => pixels("decision-checks", CHECK_LIST),
  app: () => renderTesseraLogo(16),
};

const moreButton = (key, isOpen, label, look = "") =>
  `<button type="button" data-action="decision-more" data-row="${escapeHtml(key)}" aria-expanded="${isOpen}" class="decision-more ${look}">${label}</button>`;

const timeHtml = ({ at }, isSaid = false) =>
  `<time datetime="${escapeHtml(at)}" title="${escapeHtml(dateAndTimeOf(at))}" class="${isSaid ? "is-said" : ""}">${escapeHtml(timeOf(at))}</time>`;

function whyHtml({ key, all }, isOpen) {
  const [{ why }] = all;
  if (isOpen && all.length > 1) {
    const reasons = all.map(
      (one) => `<li>${timeHtml(one)}<span>${escapeHtml(one.why ?? "No reason was saved")}</span></li>`,
    );
    return `<ol class="decision-each">${reasons.join("")}</ol><p class="decision-why">${moreButton(key, true, "Less")}</p>`;
  }
  if (why === null) return "";
  const { text, isCut } = shortReason(why);
  const hasMore = isCut || all.some((one) => one.why !== null && one.why !== why);
  return `<p class="decision-why">${escapeHtml(isOpen ? why : text)}${hasMore ? ` ${moreButton(key, isOpen, isOpen ? "Less" : "More")}` : ""}</p>`;
}

const stepHtml = ({ title, agent, why }) =>
  `<li><span class="decision-step">${escapeHtml(title)}</span><span>${escapeHtml(agent)}</span>${why === null ? "" : `<span class="decision-because">${escapeHtml(why)}</span>`}</li>`;

function stepsHtml({ key, all }, isOpen) {
  const [{ steps }] = all;
  if (steps.length === 0) return "";
  const label = 'Who got which step<i data-lucide="chevron-right"></i>';
  const list = isOpen ? `<ol class="decision-steps">${steps.map(stepHtml).join("")}</ol>` : "";
  return moreButton(key, isOpen, label, "is-fold") + list;
}

// What stands in the line. Exported for its test. `isSaid`: the row above has the same time.
export function insideHtml(row, { isOpen, isLink, isSaid }) {
  const [decision] = row.all;
  const [before, name, after] = partsOf(decision);
  const again = row.all.length > 1 ? ` ${row.all.length} times` : "";
  const says = `${escapeHtml(before)}<b>${escapeHtml(name)}</b>${escapeHtml(after)}${again}`;
  const press = isLink ? pressOf(decision) : "";
  const about = decision.plan === null || decision.step === null ? "" : `In the plan “${decision.plan}”`;
  return `<span class="decision-sign">${SIGNS[decision.who]?.() ?? ""}</span>
    ${press === "" ? `<p class="decision-what">${says}</p>` : `<button type="button" ${press} title="${escapeHtml(about)}" class="decision-what">${says}</button>`}
    ${timeHtml(decision, isSaid)}
    <div class="decision-body">${whyHtml(row, isOpen)}${stepsHtml(row, isOpen)}</div>`;
}

// A press leads to what it is about, if there is something to go to.
const pressOf = (decision) =>
  placeOf(decision) === null ? "" : `data-action="decision-go" data-id="${escapeHtml(decision.id)}"`;

const lineHtml = (row, look, inside) =>
  `<li data-key="decision-${escapeHtml(row.key)}" ${look} class="decision">${inside}</li>`;

const isSaid = ({ rows }, index) =>
  index > 0 && timeOf(rows[index].all[0].at) === timeOf(rows[index - 1].all[0].at);
const insidesOf = (day, opened, isLink) =>
  day.rows.map((row, index) =>
    insideHtml(row, { isOpen: opened.has(row.key), isLink, isSaid: isSaid(day, index) }),
  );

const dayHtml = ({ key, name }, rows) =>
  `<section data-key="day-${escapeHtml(key)}" aria-label="${escapeHtml(name)}"><h2 class="decision-day">${escapeHtml(name)}</h2><ol>${rows.join("")}</ol></section>`;

// ---------------------------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------------------------
const SHELL = `<div id="decisions" class="decisions" data-own>
    <div id="decisions-head" class="decisions-head"></div>
    <div id="decisions-scroll" tabindex="-1" class="decisions-scroll"><div id="decisions-list"></div></div>
    <div id="decisions-new" role="status" class="decisions-new"></div>
  </div>`;
const NEW_CHAT = '<button type="button" data-action="nav-home" class="btn btn-main mt-4">New chat</button>';
const TRY_AGAIN = '<button type="button" data-action="decisions-again" class="btn mt-4">Try again</button>';

const find = (id) => document.getElementById(id);
const rowsIn = (el) => [...el.querySelectorAll(".decision")];

const headHtml = ({ who, list }) => `
  <div class="seg" role="group" aria-label="Whose decisions">${FILTERS.map(
    (filter) =>
      `<button type="button" data-action="decisions-by" data-who="${filter.who}" aria-pressed="${filter.who === who}">${filter.label}</button>`,
  ).join("")}</div>
  ${
    list === null || list.decisions.length === 0
      ? ""
      : `<button type="button" data-key="save" data-action="decisions-save" title="Saves what this page shows as a table, for example for Excel" aria-label="Save as a file" class="btn btn-sm btn-quiet decisions-save"><i data-lucide="download"></i><span>Save as a file</span></button>`
  }`;

// The lines are still empty here: see drawList.
function listHtml({ who, list, problem, moreProblem, opened, firstNew }, days) {
  if (problem !== null)
    return emptyBoardHtml(
      { title: "The decisions could not be loaded", text: problem, button: TRY_AGAIN },
      "",
    );
  if (list === null)
    return `<div class="decisions-wait">${emptyBoardHtml({ title: "Loading", text: "Getting the decisions." })}</div>`;
  if (list.decisions.length === 0)
    return emptyBoardHtml({ ...nothingText(who), button: who === "" ? NEW_CHAT : "" });
  let count = 0;
  const lines = (day) =>
    day.rows.map((row) => {
      const isNew = row.all[0].id >= firstNew;
      const move = `${isNew ? "data-enter" : ""} ${(count += 1) <= MOVING_ROWS ? "data-move" : ""}`;
      const isOpen = opened.has(row.key); // said here too, so that the others slide when it opens
      return lineHtml(row, `${pressOf(row.all[0])} ${move} data-open="${isOpen}" data-own`, "");
    });
  const older = `<div data-key="older" class="decisions-older">
      ${moreProblem === null ? "" : `<p role="alert" class="note note-bad">${escapeHtml(moreProblem)}</p>`}
      <button type="button" data-action="decisions-older" class="btn btn-quiet">Show more</button>
    </div>`;
  return days.map((day) => dayHtml(day, lines(day))).join("") + (list.next === null ? "" : older);
}

// Every line is a place of its own, so that only the ones that changed are drawn. A list of hundreds stays quick.
function drawList(mount, state) {
  const days = state.list === null || state.problem !== null ? [] : daysOf(state.list.decisions);
  draw(mount, listHtml(state, days));
  const lines = rowsIn(mount);
  days
    .flatMap((day) => insidesOf(day, state.opened, true))
    .forEach((html, index) => draw(lines[index], html));
}

// What is being read stays where it is, also when something comes in above it.
function keepPlace(scroller, change) {
  const { top } = scroller.getBoundingClientRect();
  const isReading = scroller.scrollTop > AT_TOP;
  const row = isReading ? rowsIn(scroller).find((el) => el.getBoundingClientRect().bottom > top + 30) : null;
  const before = row?.getBoundingClientRect().top;
  change();
  if (row?.isConnected) scroller.scrollTop += row.getBoundingClientRect().top - before;
}

const by = (who) => (who === "" ? {} : { who });

// `redraw()` draws the page if it is open, `goTo(place)` brings the user to a step. `openWindow(panel)`,
// `redrawWindow()` and `current()` are for the window about one step.
export function createDecisions({ api, redraw, goTo, openWindow, redrawWindow, current }) {
  const state = {
    who: "", // the filter that is pressed
    list: null, // with the filter it belongs to. Null: not loaded yet
    problem: api === null ? OLD_LINK_TEXT : null, // why there is no list
    moreProblem: null,
    opened: new Set(), // the rows that show all they have
    firstNew: Infinity, // from this one on, a row comes in softly
    seen: 0, // the newest one that stood at the top
    place: 0, // where the user was when they went to a step from here
  };

  // A page of the server can be without a decision although there are older ones: then it goes on. News are
  // asked for until they reach down to what is known, or are more than this page keeps.
  async function ask(query) {
    const found = { decisions: [], next: null, newest: null };
    const isEnough = () =>
      query.after === undefined ? found.decisions.length > 0 : found.decisions.length >= MOST_KEPT;
    do {
      const all = { limit: PAGE, ...query, ...(found.next === null ? {} : { before: found.next }) };
      const reply = await api.get(`/api/decisions?${new URLSearchParams(all)}`);
      if (!reply.ok) return reply;
      found.decisions.push(...reply.data.decisions);
      found.newest ??= reply.data.newest;
      found.next = reply.data.next;
    } while (found.next !== null && !isEnough());
    return { ok: true, data: found };
  }
  // One question after the other, so that no answer meets a list it does not fit.
  let turn = Promise.resolve();
  const inTurn = (work) => (turn = turn.then(work, work));

  // Another list, not news: it is there at once, and from its top. In a new place, because draw() would leave
  // an old one alone if the other list has the same rows.
  function begin(list) {
    const firstNew = (list.newest ?? 0) + 1;
    Object.assign(state, { list, firstNew, seen: 0, moreProblem: null });
    find("decisions-list")?.replaceWith(
      Object.assign(document.createElement("div"), { id: "decisions-list" }),
    );
    find("decisions-scroll")?.scrollTo(0, 0);
  }

  async function look() {
    const { who, list } = state;
    const isKnown = list?.who === who;
    const isNews = isKnown && list.newest !== null;
    const reply = await ask({ ...by(who), ...(isNews ? { after: list.newest } : {}) });
    if (who !== state.who) return; // another filter was pressed meanwhile, and has its own question
    if (!reply.ok) {
      // With its list on the page, the line at the top already says that the app does not answer.
      if (!isKnown) Object.assign(state, { list: null, problem: reply.error });
    } else {
      state.problem = null;
      if (isNews) state.list = { who, ...withNews(list, reply.data) };
      else begin({ who, ...reply.data });
      if (isAtTop()) state.list = { who, ...shortened(state.list, MOST_KEPT) };
    }
    redraw();
  }
  const follow = () => (api === null ? undefined : inTurn(look));

  const isAtTop = () => (find("decisions-scroll")?.scrollTop ?? 0) <= AT_TOP;

  async function showOlder() {
    const { who, list } = state;
    if (list?.who !== who || list.next === null) return;
    const count = rowsIn(find("decisions-list")).length;
    const reply = await ask({ ...by(who), before: list.next });
    if (who !== state.who || find("decisions") === null) return;
    state.moreProblem = reply.ok ? null : reply.error;
    if (reply.ok) state.list = { who, ...withOlder(list, reply.data) };
    redraw();
    // The button has moved away from under the keyboard, or is gone.
    const next = reply.ok ? rowsIn(find("decisions-list")).at(count) : null;
    next?.querySelector("button")?.focus({ preventScroll: true });
  }

  function drawNews() {
    if (isAtTop()) state.seen = state.list?.decisions[0]?.id ?? 0;
    const count = (state.list?.decisions ?? []).filter(({ id }) => id > state.seen).length;
    draw(
      find("decisions-new"),
      count === 0
        ? ""
        : `<button type="button" data-action="decisions-up" class="decisions-up"><i data-lucide="arrow-up"></i>${count} new</button>`,
    );
  }

  // Draws the page. When it is opened it shows what it had, and asks for the news.
  function drawPage(mount) {
    const isNew = find("decisions") === null;
    if (isNew) {
      mount.innerHTML = SHELL;
      find("decisions-scroll").addEventListener("scroll", drawNews, { passive: true });
    }
    const scroller = find("decisions-scroll");
    draw(find("decisions-head"), headHtml(state));
    keepPlace(scroller, () => drawList(find("decisions-list"), state));
    if (isNew) {
      scroller.scrollTop = state.place;
      state.place = 0;
      scroller.focus({ preventScroll: true }); // so that the keyboard can scroll at once
      void follow();
    }
    drawNews();
  }

  // The list stays until the other one is there, so nothing blinks.
  function choose(who) {
    if (who === state.who) return;
    Object.assign(state, { who, problem: null });
    draw(find("decisions-head"), headHtml(state));
    void follow();
  }

  // Made here in the browser: nothing leaves the computer.
  function save() {
    const url = URL.createObjectURL(new Blob([csvOf(state.list.decisions)], { type: "text/csv" }));
    Object.assign(document.createElement("a"), { href: url, download: fileName() }).click();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

  function open({ dataset: { id }, tagName }) {
    // Who marks a text wants to copy it.
    if (tagName !== "BUTTON" && !document.getSelection().isCollapsed) return;
    const decision = state.list?.decisions.find((one) => String(one.id) === id);
    const place = decision && placeOf(decision);
    if (!place) return;
    state.place = find("decisions-scroll").scrollTop;
    goTo(place);
  }

  function toggle({ dataset: { row } }) {
    const panel = current();
    const opened = panel?.kind === "history" ? panel.opened : state.opened;
    if (!opened.delete(row)) opened.add(row);
    if (panel?.kind === "history") redrawWindow();
    else redraw();
  }

  function goUp() {
    const scroller = find("decisions-scroll");
    const isFar = scroller.scrollTop > 3 * scroller.clientHeight;
    scroller.scrollTo({ top: 0, behavior: isFar || isReducedMotion() ? "auto" : "smooth" });
    rowsIn(scroller)[0]?.querySelector("button")?.focus({ preventScroll: true });
  }

  // ---- About one step
  async function openHistory({ dataset: { taskId, title } }) {
    openWindow({ kind: "history", title, found: null, loadProblem: null, opened: new Set() });
    const panel = current();
    const reply = await ask({ task: taskId, limit: 100 });
    if (current() !== panel) return; // closed meanwhile
    if (reply.ok) panel.found = reply.data;
    else panel.loadProblem = reply.error;
    redrawWindow();
  }

  function windowOf({ title, found, loadProblem, opened }) {
    const shown = (body) => ({ title: `Decisions about “${title}”`, body, note: "", buttons: "" });
    if (loadProblem !== null) return shown(`<p class="note note-bad">${escapeHtml(loadProblem)}</p>`);
    if (found === null) return shown(`<div class="decisions-wait">${say("Loading")}</div>`);
    if (found.decisions.length === 0) return shown(say("Nothing was decided about this step yet."));
    const days = daysOf(found.decisions.map(withoutName)).map((day) => {
      const insides = insidesOf(day, opened, false);
      return dayHtml(
        day,
        day.rows.map((row, index) => lineHtml(row, "", insides[index])),
      );
    });
    return shown(`<div class="decisions-window">${days.join("")}</div>`);
  }

  return {
    draw: drawPage,
    follow,
    windowOf,
    actions: new Map([
      ["decisions-by", (el) => choose(el.dataset.who)],
      ["decisions-older", () => void inTurn(showOlder)],
      ["decisions-up", goUp],
      ["decisions-save", save],
      [
        "decisions-again",
        () => {
          state.problem = null;
          redraw();
          void follow();
        },
      ],
      ["decision-go", open],
      ["decision-more", toggle],
      ["open-decisions", (el) => void openHistory(el)],
    ]),
  };
}
