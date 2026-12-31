/* global document, window, requestAnimationFrame */
// The window where the user picks a template card and shapes the team. openTeamPicker is all the page needs.
//
// The flip: the clicked card is covered by a copy (the "flyer") that already lies at its place on the left.
// It is measured once and then only moved with transform and opacity, so the browser can draw the
// movement without laying out the page again. Going back runs the same animations in reverse, also from
// the middle. The page's Content-Security-Policy blocks inline styles, so styles are set by script.
import { ArrowLeft, ArrowRight, createElement, Lock, Plus, Sparkles, Undo2, X } from "lucide";
import { escapeHtml, isReducedMotion, renderPixelMascot } from "../design.js";
import { draw } from "../draw.js";
import { TEMPLATE_LOOKS } from "../templates.js";
import { modalHandles, modalStyle } from "../windows.js";
import {
  activeMembers,
  addAgent,
  createTeam,
  MAX_JOB,
  MAX_NAME,
  putBack,
  removeAgent,
  removedMembers,
  setAutoAgents,
  teamResult,
  whyLocked,
} from "./team.ts";
import { isShaped, savedTeam } from "./saved-teams.ts";
import "./team.css";

const ICONS = new Map([
  ["arrow-left", ArrowLeft],
  ["arrow-right", ArrowRight],
  ["lock", Lock],
  ["plus", Plus],
  ["sparkles", Sparkles],
  ["undo", Undo2],
  ["x", X],
]);

// Plain words for the cards. A template that is new on the server shows the server's own text.
const CARD_TEXTS = new Map([
  ["web-dev", { line: "Websites and web apps", examples: ["A to-do list", "A page for a small shop"] }],
  ["data-science", { line: "Answers from your data", examples: ["Sales per month", "A chart of a survey"] }],
  [
    "security-tool",
    { line: "Tools that keep things safe", examples: ["A password checker", "A log scanner"] },
  ],
  ["mobile", { line: "Apps for phones", examples: ["A habit tracker", "A shopping list"] }],
  ["custom", { line: "Start with one builder", examples: ["Anything else", "Your own mix of agents"] }],
  ["just-chat", { line: "Talk, without building", examples: ["Ask a question", "Think out loud"] }],
]);

const FLIGHT_MS = 480;
const FADE_MS = 140;
const LIFT_PX = 90;
// Leaves softly and lands softly, so it also feels right when it runs backwards.
const GLIDE = "cubic-bezier(0.5, 0, 0.25, 1)";

const icon = (name) => `<i data-team-icon="${name}"></i>`;

const ANY_LOOK = TEMPLATE_LOOKS.find((t) => t.id === "custom"); // for a template that is new on the server

function cardOf(template) {
  const look = TEMPLATE_LOOKS.find((t) => t.id === template.id);
  const text = CARD_TEXTS.get(template.id) ?? { line: template.description, examples: [] };
  const own = savedTeam(template);
  const count = `${activeMembers(own).length} agents`;
  return {
    ...text,
    id: template.id,
    name: look?.label ?? template.name,
    picture: (look ?? ANY_LOOK).picture,
    foot: template.kind === "chat" ? "Nothing is built" : isShaped(own) ? `${count}, yours` : count,
  };
}

const TILE = 10;
const STEP = 13; // a tile and the gap after it
const WAVE_MS = 260; // from the first tile that changes to the last one
const colourOf = (letter) => (letter === "." ? "transparent" : `var(--tile-${letter})`); // team.css

// The mosaic of a template (templates.js). A tile that changes when the card is pointed at also knows its next
// tone, and how long it waits: the change goes over the picture from left to right, and a little downwards.
function pictureOf(rows) {
  const tiles = rows.flatMap((row, y) => {
    const [rest, next] = row.split("  ");
    return [...rest].map((tone, x) => ({ x, y, tone, next: next.at(x), order: x + y / 3 }));
  });
  const orders = tiles.filter((t) => t.next !== t.tone).map((t) => t.order);
  const [first, last] = [Math.min(...orders), Math.max(...orders)];
  const styleOf = ({ tone, next, order }) => {
    if (next === tone || isReducedMotion()) return `--tone:${colourOf(tone)}`;
    const wait = Math.round(((order - first) / (last - first || 1)) * WAVE_MS);
    return `--tone:${colourOf(tone)};--next:${colourOf(next)};--wait:${wait}ms`;
  };
  const isSeen = ({ tone, next }) => tone !== "." || next !== ".";
  const [width, height] = [rows[0].split("  ")[0].length, rows.length].map((n) => n * STEP - (STEP - TILE));
  return `<svg class="tp-picture" viewBox="0 0 ${width} ${height}" aria-hidden="true">${tiles
    .filter(isSeen)
    .map(
      (t) =>
        `<rect x="${t.x * STEP}" y="${t.y * STEP}" width="${TILE}" height="${TILE}" class="tp-tile" data-style="${styleOf(t)}" />`,
    )
    .join("")}</svg>`;
}

const frontFace = (card) => `
  <span class="tp-face tp-front">
    ${pictureOf(card.picture)}
    <span class="tp-top"><span class="tp-name">${escapeHtml(card.name)}</span><span class="tp-foot">${escapeHtml(card.foot)}</span></span>
    <span class="tp-line">${escapeHtml(card.line)}</span>
  </span>`;

const backFace = (card) => `
  <span class="tp-face tp-back">
    ${pictureOf(card.picture)}
    <span class="tp-name">${escapeHtml(card.name)}</span>
    <span class="tp-line">${escapeHtml(card.line)}</span>
    ${card.examples.length > 0 ? `<span class="tp-examples"><span>For example</span>${card.examples.map((e) => `<span>${escapeHtml(e)}</span>`).join("")}</span>` : ""}
  </span>`;

function gridCard(card) {
  return `
    <button type="button" class="tp-card" data-team-action="pick" data-id="${escapeHtml(card.id)}"
      aria-label="${escapeHtml(`${card.name}: ${card.line}. ${card.foot}`)}">${frontFace(card)}</button>`;
}

function memberRow(team, m) {
  const locked = whyLocked(team, m);
  const figure = { lead: "Lead", reviewer: "Reviewer" }[m.kind] ?? "Claude";
  const name = escapeHtml(m.name);
  // Not disabled but aria-disabled: the keyboard can still reach it and hear why it cannot be removed.
  const button =
    locked === null
      ? `<button type="button" class="btn btn-sm btn-quiet" data-team-action="remove" data-key="${escapeHtml(m.key)}" aria-label="Remove ${name}">Remove</button>`
      : `<button type="button" class="btn btn-sm btn-quiet tp-locked" data-team-action="locked" data-key="${escapeHtml(m.key)}" aria-disabled="true" aria-label="${name} cannot be removed. ${escapeHtml(locked)}" title="${escapeHtml(locked)}">${icon("lock")}Stays</button>`;
  return `
    <li class="tp-member" data-key="${escapeHtml(m.key)}" data-member="${escapeHtml(m.key)}" data-enter data-move>
      ${renderPixelMascot(figure, "idle", 32)}
      <div class="tp-who"><strong>${name}</strong><span>${escapeHtml(m.job)}</span></div>
      ${button}
    </li>`;
}

// Stands in the list for the agents that do not exist yet.
const AUTO_ROW = `
  <li class="tp-member" data-key="auto" data-member="auto" data-enter data-move>
    <span class="tp-auto-icon">${icon("sparkles")}</span>
    <div class="tp-who"><strong>Automatic agents</strong><span>Up to 3 helpers that fit your project. The Lead creates them with the plan.</span></div>
    <button type="button" class="btn btn-sm btn-quiet" data-team-action="auto-off" aria-label="Remove automatic agents">Remove</button>
  </li>`;

const removedChip = (m) => `
  <button type="button" class="btn btn-sm btn-quiet" data-enter data-team-action="put-back" data-key="${escapeHtml(m.key)}" aria-label="Put back ${escapeHtml(m.name)}">${icon("undo")}Put back ${escapeHtml(m.name)}</button>`;

// Takes back all that the user changed about this team, now or an earlier time.
const USUAL_CHIP = `
  <button type="button" class="btn btn-sm btn-quiet" data-key="usual" data-team-action="usual">${icon("undo")}The usual team</button>`;

const windowHtml = (cards) => `
  <div class="tp-backdrop backdrop">
    <div class="tp-window window" data-window="team" role="dialog" aria-modal="true" aria-labelledby="tp-title" tabindex="-1">${modalHandles("team")}
      <header class="tp-head window-head">
        <button type="button" class="icon-btn" data-team-action="back" aria-label="Back to the templates" hidden>${icon("arrow-left")}</button>
        <div><h2 id="tp-title"></h2><p id="tp-sub"></p></div>
        <button type="button" class="icon-btn" data-team-action="close" aria-label="Close">${icon("x")}</button>
      </header>
      <div class="tp-stage">
        <div class="tp-grid" role="group" aria-labelledby="tp-title">${cards.map(gridCard).join("")}</div>
        <div class="tp-flyer" hidden><div class="tp-turner"></div></div>
        <section class="tp-team" aria-label="Your team" hidden>
          <div class="tp-scroll">
            <ul class="tp-members"></ul>
            <div class="tp-removed"></div>
            <p class="tp-help"><strong>Add agent</strong> puts one more helper on the team. You give it a name and say in a sentence what it is good at, and the Lead gives it the work that fits. It may only change the files of its own task, and its work is checked like everyone else's.</p>
            <form class="tp-form" hidden novalidate>
              <div class="tp-auto">
                <span class="tp-auto-icon">${icon("sparkles")}</span>
                <div class="tp-who"><strong>Create agents for me</strong><span>The Lead looks at your project and creates up to 3 helpers that fit it. You see them before anything starts.</span></div>
                <button type="button" class="btn btn-sm" data-team-action="auto-on">Turn on</button>
              </div>
              <p class="tp-or">Or make one yourself</p>
              <label for="tp-new-name">Name</label>
              <input id="tp-new-name" class="field" maxlength="${MAX_NAME}" autocomplete="off" placeholder="Text writer" aria-describedby="tp-name-problem" />
              <p id="tp-name-problem" class="tp-problem" role="alert"></p>
              <label for="tp-new-job">What should this agent do?</label>
              <textarea id="tp-new-job" class="field" rows="2" maxlength="${MAX_JOB}" placeholder="Writes friendly texts for every page." aria-describedby="tp-job-problem"></textarea>
              <p id="tp-job-problem" class="tp-problem" role="alert"></p>
              <div class="tp-form-end">
                <button type="button" class="btn btn-quiet" data-team-action="cancel-add">Cancel</button>
                <button type="submit" class="btn btn-main">Add to the team</button>
              </div>
            </form>
          </div>
          <p class="tp-problem" id="tp-team-problem" role="alert"></p>
          <footer class="tp-end window-foot">
            <button type="button" class="btn" data-team-action="add">${icon("plus")}Add agent</button>
            <button type="button" class="btn btn-main" data-team-action="continue">Continue${icon("arrow-right")}</button>
          </footer>
        </section>
      </div>
      <p class="tp-sr" role="status" id="tp-news"></p>
    </div>
  </div>`;

function finishDrawing(root) {
  for (const el of root.querySelectorAll("[data-style]")) {
    el.style.cssText = el.dataset.style;
    el.removeAttribute("data-style");
  }
  for (const el of root.querySelectorAll("[data-team-icon]")) {
    const svg = createElement(ICONS.get(el.dataset.teamIcon));
    svg.setAttribute("aria-hidden", "true");
    el.replaceWith(svg);
  }
}

// `templates`: the answer of GET /api/templates. `team`: one that was made here earlier, to go on with.
// `onDone` gets the TeamResult of team.ts and the team itself, `onClose` nothing:
// exactly one of them is called, once, after the window is gone. Returns a function that closes the window
// without calling either.
export function openTeamPicker({
  templates,
  team: earlier = null,
  onDone,
  onClose = () => {},
  onTalk = () => {}, // the card for just talking was picked
  mount = document.body,
}) {
  const before = document.activeElement;
  const root = document.createElement("div");
  root.className = isReducedMotion() ? "tp-root" : "tp-root is-opening"; // the movement of all windows
  root.innerHTML = windowHtml(templates.map(cardOf));
  finishDrawing(root);
  mount.append(root);
  const find = (selector) => root.querySelector(selector);
  const [dialog, stage, grid, flyer, turner, panel, form] = [
    ...[".tp-window", ".tp-stage", ".tp-grid", ".tp-flyer", ".tp-turner", ".tp-team", ".tp-form"],
  ].map(find);

  dialog.style.cssText = modalStyle("team");

  // Behind an open window nothing can be clicked or reached with the keyboard.
  const behind = [...document.body.children].filter((el) => !el.contains(root) && !el.inert);
  for (const el of behind) el.inert = true;

  const teams = new Map(earlier === null ? [] : [[earlier.templateId, earlier]]); // by template, so that going back and picking the card again loses nothing
  let picked = null; // the id of the card that is or was on the left
  let isForward = false; // where the movement goes: to the team (true) or to the cards
  let flight = []; // the animations of the current movement, kept until it is back at the cards
  let isOpen = true;

  const team = () => teams.get(picked);
  const cardButton = (id) => [...grid.children].find((el) => el.dataset.id === id);

  // Measured from the layout, which a running animation does not change.
  function placeOf(el) {
    return { x: el.offsetLeft, y: el.offsetTop, width: el.offsetWidth, height: el.offsetHeight };
  }

  function makeFlight() {
    const from = placeOf(cardButton(picked));
    const to = placeOf(flyer);
    const dx = from.x - grid.scrollLeft + grid.offsetLeft - to.x;
    const dy = from.y - grid.scrollTop + grid.offsetTop - to.y;
    const start = `translate3d(${dx}px, ${dy}px, 0) scale(${from.width / to.width})`;
    const home = "translate3d(0, 0, 0) scale(1)";
    const isCalm = isReducedMotion();
    const timing = {
      duration: isCalm ? FADE_MS : FLIGHT_MS,
      easing: isCalm ? "linear" : GLIDE,
      fill: "both",
    };
    // Lands where the layout has it anyway. Nothing holds it there, so its text is drawn sharp again.
    const lands = { fill: "backwards" };
    const fade = (el, frames, more) => el.animate(frames, { ...timing, ...more });
    if (isCalm) {
      return [
        fade(flyer, { opacity: [0, 1], transform: [home, home] }),
        fade(turner, { transform: ["rotateY(180deg)", "rotateY(180deg)"] }),
        fade(grid, { opacity: [1, 0] }),
        fade(panel, { opacity: [0, 1] }),
      ];
    }
    return [
      fade(flyer, { transform: [start, home] }, lands),
      // Comes towards the user in an arc, like a card that is picked up and put down.
      fade(turner, {
        transform: [0, 0.25, 0.5, 0.75, 1].map(
          (part) =>
            `translateZ(${Math.round(Math.sin(part * Math.PI) * LIFT_PX)}px) rotateY(${part * 180}deg)`,
        ),
      }),
      // The cards are gone before the team comes. All take equally long with their waiting, so on the way back
      // it is the same the other way round.
      fade(
        grid,
        { opacity: [1, 0] },
        { duration: FLIGHT_MS * 0.4, endDelay: FLIGHT_MS * 0.6, easing: "ease" },
      ),
      fade(
        panel,
        { opacity: [0, 1], transform: ["translateX(20px)", "none"] },
        { ...lands, duration: FLIGHT_MS * 0.65, delay: FLIGHT_MS * 0.35, easing: "ease" },
      ),
    ];
  }

  function showHead() {
    const card = isForward ? templates.map(cardOf).find((c) => c.id === picked) : null;
    find("#tp-title").textContent = card ? "Your team" : "What do you want to make?";
    find("#tp-sub").textContent = card ? "" : "Pick a card. You can change the team next.";
    find('[data-team-action="back"]').hidden = !card;
    if (card) showCount();
  }

  function showCount() {
    const count = activeMembers(team()).length;
    find("#tp-sub").textContent =
      `${count} agents${team().autoAgents ? ", and automatic ones" : ""}. Who has no free place waits for its turn.`;
  }

  function showTeam() {
    const rows = activeMembers(team()).map((m) => memberRow(team(), m));
    if (team().autoAgents) rows.splice(-1, 0, AUTO_ROW); // the Reviewer stays last
    draw(find(".tp-members"), rows.join(""));
    const usual = isShaped(team()) ? USUAL_CHIP : "";
    draw(find(".tp-removed"), removedMembers(team()).map(removedChip).join("") + usual);
    finishDrawing(panel);
    showCount();
  }

  function showForm(isShown) {
    form.hidden = !isShown;
    find(".tp-help").hidden = isShown;
    for (const el of form.querySelectorAll(".tp-auto, .tp-or")) el.hidden = team().autoAgents;
    find('[data-team-action="add"]').hidden = isShown;
    // Only one main button at a time: while the form is open it is the one that adds the agent.
    find('[data-team-action="continue"]').classList.toggle("btn-main", !isShown);
    showProblem(null, "");
    if (!isShown) form.reset();
  }

  function showProblem(field, text) {
    for (const [name, id] of [
      ["name", "#tp-name-problem"],
      ["job", "#tp-job-problem"],
      [null, "#tp-team-problem"],
    ]) {
      find(id).textContent = name === field ? text : "";
    }
    find("#tp-new-name").setAttribute("aria-invalid", String(field === "name"));
    find("#tp-new-job").setAttribute("aria-invalid", String(field === "job"));
  }

  const say = (text) => (find("#tp-news").textContent = text);

  function drop(animations) {
    for (const animation of animations) {
      animation.onfinish = null;
      animation.cancel();
    }
  }

  // The longest one ends last in both directions. Asking all of them covers every case.
  function watchLanding() {
    for (const animation of flight) {
      animation.onfinish = () => {
        if (flight.every((a) => a.playState === "finished")) landed();
      };
    }
  }

  function landed() {
    if (!isForward) {
      drop(flight);
      flight = [];
      flyer.hidden = true;
      panel.hidden = true;
      cardButton(picked)?.classList.remove("tp-away");
    }
    dialog.dataset.moving = "false";
  }

  function turn() {
    dialog.dataset.moving = "true";
    grid.inert = isForward;
    panel.inert = !isForward;
    // The front of the copy looks like the card it lies on: pointed at when it leaves, at rest when it lands.
    flyer.classList.toggle("is-alive", isForward);
    showHead();
  }

  function pick(id) {
    // A second click, or a click on another card while one is still on its way.
    if (isForward || flight.length > 0) return;
    const template = templates.find((t) => t.id === id);
    if (template === undefined) return;
    if (template.kind === "chat") return close(onTalk); // there is no team to shape
    picked = id;
    isForward = true;
    if (!teams.has(id)) teams.set(id, savedTeam(template));
    const card = cardOf(template);
    turner.innerHTML = frontFace(card) + backFace(card);
    finishDrawing(turner);
    flyer.dataset.id = id;
    flyer.hidden = false;
    panel.hidden = false;
    showForm(false);
    for (const list of [".tp-members", ".tp-removed"]) draw(find(list), ""); // a new team is there at once
    showTeam();
    turn();
    flight = makeFlight();
    watchLanding();
    if (!isReducedMotion()) cardButton(id).classList.add("tp-away"); // the flyer lies exactly over it
    find('[data-team-action="back"]').focus({ preventScroll: true });
    say(`${card.name}. Your team has ${activeMembers(team()).length} agents.`);
  }

  function back() {
    if (!isForward) return;
    isForward = false;
    const id = picked;
    turn();
    for (const animation of flight) animation.reverse(); // from where they are now
    cardButton(id)?.focus({ preventScroll: true });
    say("The templates.");
  }

  // The places have changed: go straight to where the movement was going, with new measurements.
  function settle() {
    if (flight.length === 0) return;
    drop(flight);
    if (isForward) {
      flight = makeFlight();
      for (const animation of flight) animation.finish();
      watchLanding();
    }
    landed();
  }

  function apply(change, news) {
    if (!change.ok) {
      showProblem(change.field, change.error);
      return false;
    }
    showProblem(null, "");
    teams.set(picked, change.team);
    showTeam();
    say(news);
    return true;
  }

  function remove(key) {
    const members = activeMembers(team());
    const at = members.findIndex((m) => m.key === key);
    if (!apply(removeAgent(team(), key), `${members[at]?.name} removed.`)) return;
    // The pressed button is gone, so the keyboard goes on at the agent that took its place.
    find(".tp-members").children[at]?.querySelector("button").focus();
  }

  function close(callBack) {
    if (!isOpen) return;
    isOpen = false;
    window.removeEventListener("resize", settle);
    document.removeEventListener("keydown", onKey, true);
    drop(flight);
    root.remove();
    for (const el of behind) el.inert = false;
    if (before instanceof window.HTMLElement && before.isConnected) before.focus({ preventScroll: true });
    callBack();
  }

  const escape = () => {
    if (!isForward) return close(onClose);
    if (form.hidden) return back();
    showForm(false);
    find('[data-team-action="add"]').focus();
  };

  const actions = new Map([
    ["pick", (el) => pick(el.dataset.id)],
    ["back", back],
    ["close", () => close(onClose)],
    ["remove", (el) => remove(el.dataset.key)],
    ["locked", (el) => apply(removeAgent(team(), el.dataset.key))],
    [
      "put-back",
      (el) => {
        const { key } = el.dataset;
        const { name } = removedMembers(team()).find((m) => m.key === key);
        if (apply(putBack(team(), key), `${name} is back.`)) {
          find(`[data-member="${key}"] button`)?.focus();
        }
      },
    ],
    [
      "usual",
      () => {
        const template = templates.find(({ id }) => id === picked);
        apply({ ok: true, team: createTeam(template) }, "The usual team is back.");
        find('[data-team-action="add"]').focus({ preventScroll: true });
      },
    ],
    [
      "add",
      () => {
        showForm(true);
        find(team().autoAgents ? "#tp-new-name" : '[data-team-action="auto-on"]').focus({
          preventScroll: true,
        });
        form.scrollIntoView({ block: "nearest" });
      },
    ],
    ["cancel-add", escape],
    [
      "auto-on",
      () => {
        if (!apply(setAutoAgents(team(), true), "The Lead will create agents that fit your project.")) return;
        showForm(false);
        find('[data-team-action="add"]').focus({ preventScroll: true });
        find('[data-member="auto"]').scrollIntoView({ block: "nearest" });
      },
    ],
    [
      "auto-off",
      () => {
        apply(setAutoAgents(team(), false), "No automatic agents.");
        find('[data-team-action="add"]').focus({ preventScroll: true });
      },
    ],
    [
      "continue",
      () => {
        // Text that was typed but not added would silently be lost.
        const isTyped = [...form.querySelectorAll("input, textarea")].some((el) => el.value.trim() !== "");
        if (!form.hidden && isTyped) {
          return showProblem(null, "Press “Add to the team” or “Cancel” first.");
        }
        const result = teamResult(team());
        const shaped = team();
        close(() => onDone(result, shaped));
      },
    ],
  ]);

  root.addEventListener("click", (e) => {
    const el = e.target.closest("[data-team-action]");
    if (el !== null) actions.get(el.dataset.teamAction)?.(el);
  });

  // Someone who is already repairing it does not need the message any more.
  form.addEventListener("input", () => showProblem(null, ""));
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const [name, job] = [find("#tp-new-name"), find("#tp-new-job")];
    const change = addAgent(team(), name.value, job.value);
    if (!apply(change, `${name.value.trim()} added.`)) {
      if (change.field !== null) (change.field === "name" ? name : job).focus();
      return;
    }
    showForm(false);
    find('[data-team-action="add"]').focus({ preventScroll: true });
    [...find(".tp-members").children].at(-2)?.scrollIntoView({ block: "nearest" });
  });

  // On the document and before anybody else: the keys must also work after a click beside the window, and
  // the page's own keys (Escape, Ctrl+K) are not meant while this is open.
  function onKey(e) {
    e.stopPropagation();
    if (e.key === "Escape") {
      e.preventDefault();
      escape();
    } else if (e.key === "Tab") keepFocus(e);
  }

  function keepFocus(e) {
    const all = [...root.querySelectorAll("button, input, textarea")].filter(
      (el) => !el.disabled && el.closest("[inert], [hidden]") === null,
    );
    const at = all.indexOf(document.activeElement);
    const isLeaving = e.shiftKey ? at <= 0 : at === all.length - 1;
    if (!isLeaving) return;
    e.preventDefault();
    all.at(e.shiftKey ? -1 : 0)?.focus();
  }

  window.addEventListener("resize", settle);
  document.addEventListener("keydown", onKey, true);
  dialog.dataset.moving = "false";
  showHead();
  requestAnimationFrame(() => {
    if (isOpen && !stage.contains(document.activeElement)) {
      grid.querySelector("button:not([disabled])")?.focus({ preventScroll: true });
    }
  });
  return () => close(() => {});
}
