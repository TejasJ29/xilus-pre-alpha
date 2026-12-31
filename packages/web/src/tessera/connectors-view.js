// Draws the Connectors page of the settings and sends its switches to the server. What it says is in
// connectors.ts. Names and prices of models come from programs, so all text is escaped.
/* global document, navigator, window, setTimeout, clearTimeout */
import {
  canEverLead,
  canLeadNow,
  cardOf,
  CREW_MEANS,
  crewRows,
  INTRO,
  jobsOf,
  leadText,
  modelGroups,
  needsQuestion,
  ONE_IS_ENOUGH,
  pickOf,
  priceText,
  problemText,
  questionFor,
  SWITCHES_MEAN,
} from "./connectors.ts";
import { escapeHtml } from "./design.js";
import { BUTTON, heading, MAIN_BUTTON, PICK } from "./panel-parts.js";
import { connectList, gate, isMoving, offersConnect } from "../studio/lib/connections.ts";
import { readSaved, writeSaved } from "../studio/lib/saved.ts";
import { OLD_LINK_TEXT } from "../token.ts";

// An AI that is not here, and that has no job, is nothing the user has to do something about.
const isMissed = (tool, view) => tool.isInstalled || jobsOf(tool, view.crew).length > 0;

// How a tool is, in words. That it is ready is what one expects, so it is not said. A tile goes with it where the
// user has to do something.
function stateHtml({ text, tone }, tool, view) {
  if (tone === "good") return "";
  const look = tone === "bad" ? "is-bad" : tone === "warn" && isMissed(tool, view) ? "is-warn" : "";
  return `<span class="state ${look}">${escapeHtml(text)}</span>`;
}

const switchHtml = (action, id, name, on, isLocked) =>
  `<button type="button" role="switch" aria-checked="${on}" aria-label="${escapeHtml(name)}" data-action="${action}" data-id="${escapeHtml(id)}" ${isLocked ? "disabled" : ""} class="switch"></button>`;

const alertHtml = (text) => (text ? `<p role="alert" class="note note-bad">${escapeHtml(text)}</p>` : "");

const nameHtml = ({ name, maker }) =>
  `${escapeHtml(name)}${maker === name || !maker ? "" : ` <span class="company-maker">${escapeHtml(maker)}</span>`}`;

function stepHtml({ text, command }, copied) {
  const isCopied = command !== undefined && copied === command;
  const row = command
    ? `<div class="command"><code>${escapeHtml(command)}</code>
        <button type="button" data-action="connector-copy" data-command="${escapeHtml(command)}" class="btn btn-sm">${isCopied ? "Copied" : "Copy"}</button></div>`
    : "";
  return `<li>${escapeHtml(text)}${row}</li>`;
}

function guideHtml({ title, isOptional, steps, link }, id, { copied, opened }) {
  const list = `<ol class="guide">${steps.map((step) => stepHtml(step, copied)).join("")}</ol>
    ${link ? `<p class="mt-2"><a href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer" class="link break-all">${escapeHtml(link)}</a></p>` : ""}`;
  // What the user does not have to do stays folded.
  if (isOptional) {
    return `<div class="mt-2">
      <button type="button" data-action="connector-guide" data-id="${escapeHtml(id)}" aria-expanded="${opened.has(id)}" class="row fold-head"><i data-lucide="chevron-right"></i>${escapeHtml(title)}</button>
      ${opened.has(id) ? list : ""}</div>`;
  }
  return `<h4 class="part-title mt-3!">${escapeHtml(title)}</h4>${list}`;
}

// `role`: it is asked for this job and not for building. The model is chosen by then.
function questionHtml(tool, { picked, role, isSending }) {
  const { title, points, button, canAgree } = questionFor(tool, picked, role);
  const options = modelGroups(tool.models)
    .map(
      (group) =>
        `<optgroup label="${escapeHtml(group.title)}">${group.models.map(({ id, price }) => `<option value="${escapeHtml(id)}" ${id === picked ? "selected" : ""}>${escapeHtml(`${id} (${priceText(price)})`)}</option>`).join("")}</optgroup>`,
    )
    .join("");
  return `<div role="group" aria-label="${escapeHtml(title)}" class="ask">
    <h4 class="part-title">${escapeHtml(title)}</h4>
    ${
      role
        ? `<p>Model: <span class="font-mono text-xs break-all text-bright">${escapeHtml(picked)}</span></p>`
        : `<label for="connector-model">Model</label>
    <select id="connector-model" ${isSending ? "disabled" : ""} class="field">
      <option value="">Choose a model</option>${options}
    </select>`
    }
    <ul class="ask-points">${points.map((point) => `<li>${escapeHtml(point)}</li>`).join("")}</ul>
    <div class="foot-buttons mt-3.5">
      <button type="button" data-action="connector-cancel" ${isSending ? "disabled" : ""} class="${BUTTON}">Not now</button>
      <button type="button" data-action="connector-agree" data-id="${escapeHtml(tool.id)}" ${canAgree && !isSending ? "" : "disabled"} class="${MAIN_BUTTON}">${isSending ? "Checking its limits..." : escapeHtml(button)}</button>
    </div>
  </div>`;
}

// The model a tool works with, and the way to another one.
const modelHtml = (tool, card, isSending) =>
  `<div class="setting-line mt-2"><p class="is-wide text-soft">Model: <span class="font-mono text-xs break-all text-bright">${escapeHtml(card.model)}</span></p>
    <button type="button" data-action="connector-ask" data-id="${escapeHtml(tool.id)}" ${isSending || !card.canChangeModel ? "disabled" : ""} class="btn btn-sm">Change</button></div>`;

function cardHtml(tool, state) {
  const card = cardOf(tool, state.view);
  const { asking, sending, problems } = state;
  const isAsking = asking?.id === tool.id && !asking.role;
  const isSending = sending.has(tool.id);
  const facts = card.facts
    .map(({ label, value }) => `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd></div>`)
    .join("");
  const agents = card.agents
    .map(
      ({ id, name, on, isLocked, hint }) => `<li>
        <div class="min-w-0 text-body">${escapeHtml(name)}${hint ? `<p class="setting-text mt-0!">${escapeHtml(hint)}</p>` : ""}</div>
        ${switchHtml("connector-agent", id, name, on, isLocked || sending.has(id))}</li>`,
    )
    .join("");
  const guide = card.guide && {
    ...card.guide,
    isOptional: card.guide.isOptional || !isMissed(tool, state.view),
  };
  return `<section aria-label="${escapeHtml(tool.name)}" class="company">
    <div class="setting-line">
      <h3 class="is-wide">${nameHtml(tool)}</h3>
      ${stateHtml(card.badge, tool, state.view)}
      ${card.toolSwitch ? switchHtml("connector-tool", tool.id, tool.name, card.toolSwitch.on, card.toolSwitch.isLocked || isSending || isAsking) : ""}
    </div>
    <p class="say is-soft mt-1!">${escapeHtml(card.text)}</p>
    ${card.note ? `<p class="say is-soft mt-1.5!">${escapeHtml(card.note)}</p>` : ""}
    ${tool.isInstalled === false ? "" : `<dl class="company-facts">${facts}</dl>`}
    ${agents ? `<ul class="switches">${agents}</ul>` : ""}
    ${card.model !== null && !isAsking ? modelHtml(tool, card, isSending) : ""}
    ${isAsking ? questionHtml(tool, { ...asking, isSending }) : ""}
    ${alertHtml(problems.get(tool.id))}
    ${guide ? guideHtml(guide, tool.id, state) : ""}
  </section>`;
}

// The question for a job, wherever that job is chosen.
export function jobQuestionHtml(role, { view, asking, sending }) {
  const tool = asking?.role === role ? view.tools.find(({ id }) => id === asking.id) : undefined;
  return tool ? questionHtml(tool, { ...asking, isSending: sending.has(role) }) : "";
}

// One name for a tool and its model, for the lists. The id of a tool has no colon in it.
const memberKey = ({ tool, model }) => `${tool}:${model}`;

// In the settings: who leads, reviews and chats.
function crewHtml(state) {
  const { view, asking, sending, problems } = state;
  const rows = crewRows(view).map(({ role, title, text, member, problem }) => {
    const isSending = sending.has(role);
    const isAsked = asking?.role === role;
    const now = isAsked ? `${asking.id}:${asking.picked}` : member.isChosen ? memberKey(member) : "";
    const able = view.tools.filter(canLeadNow);
    const isListed =
      now === "" || able.some(({ id, leadModels }) => leadModels.some((m) => `${id}:${m.id}` === now));
    const option = (value, label, more = "") =>
      `<option value="${escapeHtml(value)}" ${value === now ? "selected" : ""} ${more}>${escapeHtml(label)}</option>`;
    // Nobody can go back to not having chosen a Lead.
    const none =
      role === "lead"
        ? member.isChosen
          ? ""
          : option("", `${member.name}, until you choose`)
        : option("", member.isChosen ? "Same as the Lead" : `Same as the Lead (${member.name})`);
    const groups = able.map(
      ({ id, name, leadModels }) =>
        `<optgroup label="${escapeHtml(name)}">${leadModels.map((model) => option(`${id}:${model.id}`, model.name)).join("")}</optgroup>`,
    );
    return `<li class="crew-row">
      <div class="setting-line">
        <div class="is-wide"><label for="connector-crew-${role}" class="setting-name block">${escapeHtml(title)}</label>
          <p class="setting-text">${escapeHtml(text)}</p></div>
        <select id="connector-crew-${role}" data-role="${role}" ${isSending ? "disabled" : ""} class="field">
          ${none}${isListed ? "" : option(now, member.name, "disabled")}${groups.join("")}
        </select>
      </div>
      ${isSending ? `<p role="status" class="setting-text mt-1.5!">${ONE_MOMENT}</p>` : ""}
      ${problem && !isAsked ? `<p class="mt-1.5 text-amber">${escapeHtml(`It cannot work now: ${problem}.`)}</p>` : ""}
      ${jobQuestionHtml(role, state)}
      ${alertHtml(problems.get(role))}
    </li>`;
  });
  if (rows.length === 0) return "";
  return `<section aria-label="Who leads, reviews and chats" class="mt-1.5">
    <ul class="rows">${rows.join("")}</ul>
    <p class="small-print mt-0!">${escapeHtml(CREW_MEANS)}</p>
  </section>
  <h3 class="part-title is-large">Your AIs, and who may build</h3>`;
}
const ONE_MOMENT = "One moment... The app looks whether it can work. This can take up to a minute.";

export function connectorsHtml(state) {
  const { view, isLooking, loadProblem } = state;
  if (view === null) {
    return loadProblem
      ? `${alertHtml(loadProblem)}<button type="button" data-action="connectors-check" class="btn mt-3">Try again</button>`
      : `<p role="status" class="text-soft">Looking for your AI tools...</p>`;
  }
  const isBusy = isLooking || view.isChecking;
  return `<div class="setting-line">
      <p class="is-wide say is-soft mt-0!">${escapeHtml(INTRO)}</p>
      <button type="button" data-action="connectors-check" ${isBusy ? "disabled" : ""} class="btn btn-sm">${isBusy ? "Looking..." : "Check again"}</button>
    </div>
    ${alertHtml(loadProblem)}
    ${crewHtml(state)}
    <div class="rows companies">${view.tools.map((tool) => cardHtml(tool, state)).join("")}</div>
    ${heading("What a switch does")}
    <ul class="small-print is-list">${sentencesOf(SWITCHES_MEAN)
      .map((sentence) => `<li>${escapeHtml(sentence)}</li>`)
      .join("")}</ul>`;
}
// A long text is easier to read as one line for each thing it says.
const sentencesOf = (text) => text.split(/(?<=\.) (?=[A-Z])/);

// A box with a tick. While its press is on the way it stays in place, so that the keyboard does too.
const checkboxHtml = ({ action, id, name, isOn, isLocked, isBusy, hint }, more, inside) =>
  `<button type="button" role="checkbox" aria-checked="${isOn}" aria-label="${escapeHtml(name)}" aria-busy="${isBusy}" data-action="${action}" data-id="${escapeHtml(id)}" ${isLocked ? "disabled" : ""} ${hint ? `title="${escapeHtml(hint)}"` : ""} class="${PICK} ${more}"><span class="mark" aria-hidden="true"></span>${inside}</button>`;

function agentTicks(card, sending) {
  const hint = card.agents.find((agent) => agent.hint)?.hint;
  const ticks = card.agents.map((agent) => {
    const tick = { ...agent, action: "connector-agent", isOn: agent.on, isBusy: sending.has(agent.id) };
    return checkboxHtml(tick, "", `<span class="pick-name">${escapeHtml(agent.name)}</span>`);
  });
  return `<div role="group" aria-label="Who may build" class="picks picks-two">${ticks.join("")}</div>
    ${hint ? `<p class="small-print">${escapeHtml(hint)}</p>` : ""}`;
}

// One AI of the window "Connect your AI": the whole head is the tick, and all else shows only when it matters.
function choiceHtml(tool, state) {
  const { asking, sending, problems, opened, view } = state;
  const card = cardOf(tool, view);
  const pick = pickOf(tool, view);
  const isAsking = asking?.id === tool.id && !asking.role;
  const isSending = sending.has(tool.id);
  const isNeeded = pick.isOn === null;
  const isUsable = tool.state === "ready" || tool.state === "off";
  // Nothing works without this one, so its steps are not folded.
  const isOpen = isNeeded || opened.has(tool.id);
  const words = `<span class="min-w-0"><span class="pick-name">${nameHtml(tool)}</span>
    <span class="pick-text">${escapeHtml(isSending && !isAsking ? "One moment..." : pick.text)}</span></span>`;
  const canTick = !isNeeded && (pick.isOn || pick.setup === null);
  const head = canTick
    ? checkboxHtml(
        {
          ...{ action: "connector-tool", id: tool.id, name: tool.name, isOn: pick.isOn || isAsking },
          ...{ isLocked: pick.isLocked && !isAsking, isBusy: isSending || pick.isBusy },
        },
        "is-wide -mx-3",
        words,
      )
    : `<div class="is-wide">${words}</div>`;
  const badge =
    isNeeded && pick.setup === null
      ? pick.isBusy
        ? card.badge
        : { text: "Always on", tone: "quiet" }
      : null;
  const side = pick.setup
    ? isNeeded
      ? stateHtml(card.badge, tool, view)
      : setupHtml(tool, pick.setup, isOpen)
    : badge
      ? stateHtml(badge, tool, view)
      : "";
  const model = card.model !== null && !isAsking ? modelHtml(tool, card, isSending) : "";
  // Steps nobody has to take show where they can help: beside a tool in use, or while a model is chosen.
  const wantsGuide = pick.setup ? isOpen : isNeeded || pick.isOn || isAsking;
  const guide =
    card.guide && wantsGuide ? guideHtml({ ...card.guide, isOptional: !pick.setup }, tool.id, state) : "";
  const more = [
    isNeeded && isUsable ? agentTicks(card, sending) : "",
    model,
    isAsking ? questionHtml(tool, { ...asking, isSending }) : "",
    alertHtml(problems.get(tool.id)),
    guide && card.note && pick.setup ? `<p class="say is-soft">${escapeHtml(card.note)}</p>` : "",
    guide,
  ].join("");
  return `<section aria-label="${escapeHtml(tool.name)}" class="company">
    <div class="setting-line">${head}${side}</div>
    ${more}
  </section>`;
}

// The button for what the user has to do before an AI can be used.
const setupHtml = (tool, setup, isOpen) =>
  `<button type="button" data-action="connector-guide" data-id="${escapeHtml(tool.id)}" aria-expanded="${isOpen}" aria-label="${escapeHtml(`${setup}: ${tool.name}`)}" class="btn btn-sm">${isOpen ? "Hide steps" : setup}</button>`;

// One model that can lead. Pressing it is all the user has to do. The one that is being asked about is lit too,
// as with the ticks.
function leadRadio(tool, model, { view, asking, sending }) {
  const { lead } = view.crew;
  const isAsked = asking?.role === "lead";
  // With the tool switched off it leads nothing, and a press switches it on again.
  const isNow = lead.isChosen && lead.tool === tool.id && lead.model === model.id && tool.on !== false;
  const isOn = isAsked ? asking.id === tool.id && asking.picked === model.id : isNow;
  return `<button type="button" role="radio" aria-checked="${isOn}" aria-busy="${sending.has("lead")}" aria-label="${escapeHtml(model.name)}" data-action="connector-lead" data-id="${escapeHtml(tool.id)}" data-model="${escapeHtml(model.id)}" class="${PICK}"><span class="mark mark-round" aria-hidden="true"></span><span class="pick-name">${escapeHtml(model.name)}</span></button>`;
}

// That it is off is no news here: choosing its model switches it on.
const leadWhy = ({ why, state }) =>
  why === null || (state === "off" && /^(It stays off until|You switched it off)/.test(why)) ? "" : why;

// One AI that can lead: its models, or what the user has to do before it shows them.
function leaderHtml(tool, state) {
  const { asking, opened, view, problems } = state;
  const card = cardOf(tool, view);
  const { setup, isBusy } = pickOf(tool, view);
  const isAble = canLeadNow(tool);
  const isAsked = asking?.role === "lead" && asking.id === tool.id;
  const isOpen = opened.has(tool.id);
  const side = !isAble && setup ? setupHtml(tool, setup, isOpen) : "";
  const words = isAble
    ? leadWhy(tool)
    : setup === "Install"
      ? "Not on this computer yet."
      : setup === "Sign in"
        ? "On this computer, but you are not signed in."
        : isBusy || tool.isHeldOff || setup === "Fix"
          ? card.text
          : (tool.why ?? "It did not say which models there are.");
  const radios = isAble
    ? `<div class="picks picks-two">${tool.leadModels.map((model) => leadRadio(tool, model, state)).join("")}</div>`
    : "";
  // Beside models that can be chosen the steps are only for who is not signed in after all.
  const guide =
    card.guide && (isAble || isOpen) ? guideHtml({ ...card.guide, isOptional: isAble }, tool.id, state) : "";
  return `<section aria-label="${escapeHtml(tool.name)}" class="company">
    <div class="setting-line">
      <div class="is-wide"><h4 class="company-label">${nameHtml(tool)}</h4>
      ${words ? `<p class="setting-text">${escapeHtml(words)}</p>` : ""}</div>${side}
    </div>
    ${radios}
    ${isAsked ? jobQuestionHtml("lead", state) + alertHtml(problems.get("lead")) : ""}
    ${alertHtml(problems.get(tool.id))}
    ${guide && !isAble && card.note ? `<p class="say is-soft">${escapeHtml(card.note)}</p>` : ""}
    ${guide}
  </section>`;
}

// First the ones that can lead now, then the ones that need something from the user.
function chooseLeadHtml(state) {
  const { view, asking, sending, problems, loadProblem } = state;
  const able = view.tools
    .filter(canEverLead)
    .toSorted((a, b) => Number(canLeadNow(b)) - Number(canLeadNow(a)));
  return `<p class="say is-soft">The app works with your own accounts. You sign in inside each company's own tool: never type a password or a key in here.</p>
    ${alertHtml(loadProblem)}
    <h3 id="connect-lead" class="part-title is-large mb-0!">Who leads?</h3>
    <p role="status" class="setting-text">${escapeHtml(sending.has("lead") ? ONE_MOMENT : leadText(view))}</p>
    ${asking?.role === "lead" ? "" : alertHtml(problems.get("lead"))}
    <div role="radiogroup" aria-labelledby="connect-lead" class="rows companies">${able.map((tool) => leaderHtml(tool, state)).join("")}</div>
    <p class="small-print">${escapeHtml(ONE_IS_ENOUGH)}
      <button type="button" data-action="settings-page" data-page="connectors" class="link">Open those settings</button></p>`;
}

// The window "Connect your AI": who leads. A server that cannot say gets the list of AIs with their ticks: the
// tool the Lead works with first, then the others.
export function connectHtml(state) {
  const { view, loadProblem } = state;
  if (view === null) return connectorsHtml(state);
  if (view.crew) return chooseLeadHtml(state);
  const { needed, extras } = connectList(view);
  const part = (title, tools) =>
    tools.length === 0
      ? ""
      : `${heading(title)}<div class="rows companies">${tools.map((tool) => choiceHtml(tool, state)).join("")}</div>`;
  return `<p class="say is-soft">Tick the AIs that may work for you. Changes are saved at once and count for new steps. You sign in inside each company's own tool: never type a password or a key in here.</p>
    ${alertHtml(loadProblem)}
    ${needed ? part("Leads the work", [needed]) : ""}
    ${part("Extra builders, if you like", extras)}`;
}

export function connectFootHtml({ view, isLooking, asking }) {
  const { open, isYours, text } = gate(view);
  const isBusy = isLooking || view?.isChecking;
  return `<p role="status" class="foot-note ${isYours ? "text-amber!" : ""}">${escapeHtml(text)}</p>
    <button type="button" data-action="connectors-check" ${isBusy ? "disabled" : ""} class="${BUTTON}">${isBusy ? "Looking..." : "Check again"}</button>
    <button type="button" data-action="close-modals" class="${open && !asking ? MAIN_BUTTON : BUTTON}">${open ? "Start building" : "Not now"}</button>`; // an open question has the main button
}

const CONNECT_SEEN = "tessera-connect-seen";
const LOOK_LIMIT = 60;

// Both can take long: a tool may be slow to start, and switching one on includes the proof of its limits.
const LONG_WAIT_MS = 65_000;
const LOOK_AGAIN_MS = 1000;

// `redraw` draws the open page again; `onSwitched` is called when other parts of the screen may show
// agents that have changed.
// `onDraw`: something changed, also while no page of it is open (for the menu at the message box).
export function createConnectors({ api, redraw, onSwitched, onDraw = () => {} }) {
  const state = {
    view: null,
    loadProblem: api === null ? OLD_LINK_TEXT : null,
    isLooking: false,
    // {id, picked, role}: the question before a tool is switched on, and the model chosen in it. With a role
    // it is about that job (lead, reviewer, chat) and not about building.
    asking: null,
    sending: new Set(), // ids of tools and agents whose switch is on its way, and jobs that get another AI
    problems: new Map(), // tool or job -> why the last press did not work
    copied: null,
    opened: new Set(), // guides that are folded open
  };
  let isOpen = false;
  let isConnect = false; // the window "Connect your AI", not the page of the settings
  let timer;
  let shown = "";
  const toolOf = (id) => state.view?.tools.find((tool) => tool.id === id);

  function take(reply) {
    if (reply.ok) state.view = reply.data;
    state.loadProblem = reply.ok ? null : problemText(reply);
  }

  // Another page may have switched something, or be looking just now: the end of a look is no event.
  async function refresh() {
    if (api === null) return;
    const reply = await api.get("/api/connections");
    // While nothing answers the page already says so; what it knew stays.
    if (reply.ok || state.view === null) take(reply);
    clearTimeout(timer);
    const { view } = state;
    const isMoving = view?.isChecking || view?.tools.some(({ models }) => models?.isProving);
    if (isOpen && isMoving) timer = setTimeout(() => void refresh(), LOOK_AGAIN_MS);
    draw();
  }

  const drawn = () => (isConnect ? connectHtml(state) + connectFootHtml(state) : connectorsHtml(state));

  // Only when something changed: drawing closes an open list of models.
  function draw() {
    onDraw();
    const now = isOpen ? drawn() : shown;
    if (!isOpen || now === shown) return;
    shown = now;
    redraw();
  }

  async function check() {
    if (state.isLooking || api === null) return;
    state.isLooking = true;
    state.problems.clear();
    draw();
    take(await api.send("POST", "/api/connections/check", {}, LONG_WAIT_MS));
    state.isLooking = false;
    draw();
    onSwitched();
  }

  // `id`: what is switched; `toolId`: the card that shows a problem.
  async function send(toolId, id, path, body) {
    if (state.sending.has(id)) return false;
    state.sending.add(id);
    state.problems.delete(toolId);
    draw();
    const reply = await api.send("PUT", `/api/connections/${path}/${id}`, body, LONG_WAIT_MS);
    state.sending.delete(id);
    if (reply.ok) state.view = reply.data;
    else state.problems.set(toolId, problemText(reply));
    draw();
    onSwitched();
    return reply.ok;
  }

  function ask(tool) {
    const { offers, agreed } = tool.models;
    state.asking = { id: tool.id, picked: offers.some(({ id }) => id === agreed) ? agreed : "" };
    state.problems.delete(tool.id);
    draw();
    const list = document.getElementById("connector-model");
    list?.focus();
    // Its buttons may be below the edge of the window.
    list?.closest('[role="group"]')?.scrollIntoView({ block: "nearest" });
  }

  // `member` null: the same as the Lead. True once it is done.
  async function choose(role, member) {
    if (state.sending.has(role)) return false;
    if (member === null) {
      state.asking = null;
      return send(role, role, "crew", { follow: true });
    }
    const model = toolOf(member.tool)?.leadModels.find(({ id }) => id === member.model);
    if (model === undefined) {
      draw();
      return false;
    }
    state.problems.delete(role);
    if (!model.isAgreed) {
      state.asking = { id: member.tool, picked: member.model, role };
      draw();
      document.querySelector('[data-action="connector-agree"]')?.scrollIntoView({ block: "nearest" });
      return false;
    }
    state.asking = null;
    return send(role, role, "crew", member);
  }

  async function copy(command) {
    try {
      await navigator.clipboard.writeText(command);
      state.copied = command;
      draw();
      setTimeout(() => {
        if (state.copied === command) state.copied = null;
        draw();
      }, 2000);
    } catch {
      // Not allowed by the browser: mark the text, so that Ctrl+C copies it.
      const code = [...document.querySelectorAll("#modal-mount code")].find(
        (el) => el.textContent === command,
      );
      if (code) window.getSelection()?.selectAllChildren(code);
    }
  }

  // Read from the state the control shows, so that it stays the same control for the keyboard after a press.
  const turnsOn = (el) => el.getAttribute("aria-checked") !== "true";

  const actions = {
    "connectors-check": () => void check(),
    "connector-copy": (el) => void copy(el.dataset.command),
    "connector-guide": ({ dataset: { id } }) => {
      if (!state.opened.delete(id)) state.opened.add(id);
      draw();
    },
    "connector-agent": (el) => {
      const { id } = el.dataset;
      const tool = state.view.tools.find(({ agents }) => agents.some((agent) => agent.id === id));
      void send(tool.id, id, "agents", { on: turnsOn(el) });
    },
    "connector-tool": (el) => {
      const { id } = el.dataset;
      const tool = toolOf(id);
      // In the window the tick shows while its question is open: taking it off again means "not now".
      if (state.asking?.id === id && !tool.on) return actions["connector-cancel"]();
      if (turnsOn(el) && needsQuestion(tool)) return ask(tool);
      void send(id, id, "tools", { on: turnsOn(el) });
    },
    "connector-lead": (el) => {
      if (el.getAttribute("aria-checked") === "true") return;
      const { id, model } = el.dataset;
      void choose("lead", { tool: id, model });
    },
    "connector-ask": (el) => ask(toolOf(el.dataset.id)),
    "connector-cancel": () => {
      state.asking = null;
      draw();
    },
    "connector-agree": async ({ dataset: { id } }) => {
      const { asking } = state;
      if (asking === null || asking.picked === "") return;
      const { role, picked: model } = asking;
      if (role && state.sending.has(role)) return;
      const isDone = role
        ? await send(role, role, "crew", { tool: asking.id, model, hasAgreed: true })
        : await send(id, id, "tools", { on: true, model, hasAgreed: true });
      if (isDone && state.asking === asking) state.asking = null;
      draw();
    },
  };

  return {
    state,
    choose,
    actions,
    html() {
      shown = drawn();
      return isConnect ? connectHtml(state) : shown;
    },
    foot: () => connectFootHtml(state),
    // Whether the window "Connect your AI" should open by itself. Waits until the app has looked.
    async wantsConnect() {
      for (let i = 0; i < LOOK_LIMIT && !isOpen; i++) {
        const reply = await api.get("/api/connections");
        if (!reply.ok) return false;
        state.view = reply.data;
        if (!isMoving(state.view)) return offersConnect(state.view, readSaved(CONNECT_SEEN) !== null);
        await new Promise((resolve) => setTimeout(resolve, LOOK_AGAIN_MS));
      }
      return false;
    },
    open(page) {
      // Going on to the settings also ends the window that opens by itself.
      if (isOpen && isConnect && page !== "connect") writeSaved(CONNECT_SEEN, "yes");
      isOpen = true;
      isConnect = page === "connect";
      Object.assign(state, { asking: null, copied: null });
      state.problems.clear();
      void refresh();
    },
    close() {
      if (isOpen && isConnect) writeSaved(CONNECT_SEEN, "yes");
      isOpen = false;
      clearTimeout(timer);
    },
    refresh,
    // Called after every drawing of the page.
    attach() {
      document.getElementById("connector-model")?.addEventListener("change", (e) => {
        state.asking.picked = e.target.value;
        draw();
      });
      for (const list of document.querySelectorAll('[id^="connector-crew-"]')) {
        list.addEventListener("change", ({ target: { value, dataset } }) => {
          const at = value.indexOf(":");
          const member = at < 0 ? null : { tool: value.slice(0, at), model: value.slice(at + 1) };
          void choose(dataset.role, member);
        });
      }
    },
  };
}
