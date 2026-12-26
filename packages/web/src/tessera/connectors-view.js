// Draws the Connectors page of the settings and sends its switches to the server. What it says is in
// connectors.ts. Names and prices of models come from programs, so all text is escaped.
/* global document, navigator, window, setTimeout, clearTimeout */
import {
  cardOf,
  INTRO,
  modelGroups,
  needsQuestion,
  priceText,
  problemText,
  questionFor,
  SWITCHES_MEAN,
} from "./connectors.ts";
import { escapeHtml } from "./design.js";
import {
  connectList,
  gate,
  isMoving,
  isNeeded,
  offersConnect,
  startWords,
} from "../studio/lib/connections.ts";
import { readSaved, writeSaved } from "../studio/lib/saved.ts";
import { OLD_LINK_TEXT } from "../token.ts";

const TONES = {
  good: "border-[#22C55E]/40 bg-[#22C55E]/10 text-[#4ADE80]",
  warn: "border-[#F59E0B]/40 bg-[#F59E0B]/10 text-[#FBBF24]",
  bad: "border-[#EF4444]/40 bg-[#EF4444]/10 text-[#F87171]",
  quiet: "border-[#27272A] bg-[#18181B] text-[#A1A1AA]",
};
const RING = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6]";
const BUTTON = `rounded-[5px] border border-[#27272A] bg-[#18181B] px-3 py-1.5 text-xs font-medium text-[#D4D4D8] hover:border-[#8B5CF6]/60 disabled:cursor-not-allowed disabled:opacity-50 ${RING}`;
const MAIN_BUTTON = `rounded-[5px] bg-[#8B5CF6] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#A78BFA] disabled:cursor-not-allowed disabled:opacity-50 ${RING}`;

const switchHtml = (action, id, name, on, isLocked) =>
  `<button type="button" role="switch" aria-checked="${on}" aria-label="${escapeHtml(name)}" data-action="${action}" data-id="${escapeHtml(id)}" data-on="${!on}" ${isLocked ? "disabled" : ""} class="w-11 shrink-0 rounded-[4px] border px-2 py-1 text-center text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${RING} ${on ? "border-[#8B5CF6] bg-[#8B5CF6]/20 text-[#C4B5FD]" : "border-[#27272A] bg-[#18181B] text-[#A1A1AA]"}">${on ? "On" : "Off"}</button>`;

const alertHtml = (text) =>
  text
    ? `<p role="alert" class="mt-3 rounded-[4px] border border-[#EF4444]/40 bg-[#EF4444]/10 px-3 py-2 text-xs leading-relaxed break-words text-[#FCA5A5]">${escapeHtml(text)}</p>`
    : "";

function stepHtml({ text, command }, copied) {
  const isCopied = command !== undefined && copied === command;
  const row = command
    ? `<div class="mt-1.5 flex items-stretch gap-2">
        <code class="min-w-0 flex-1 rounded-[4px] border border-[#27272A] bg-[#111113] px-2.5 py-1.5 font-mono text-[11px] break-all text-[#E4E4E7] select-all">${escapeHtml(command)}</code>
        <button type="button" data-action="connector-copy" data-command="${escapeHtml(command)}" class="${BUTTON} shrink-0">${isCopied ? "Copied" : "Copy"}</button>
      </div>`
    : "";
  return `<li class="pl-1">${escapeHtml(text)}${row}</li>`;
}

function guideHtml({ title, isOptional, steps, link }, id, { copied, opened }) {
  const list = `<ol class="mt-2 list-decimal space-y-2 pl-4 text-xs leading-relaxed text-[#D4D4D8]">${steps.map((step) => stepHtml(step, copied)).join("")}</ol>
    ${link ? `<p class="mt-2 text-xs"><a href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer" class="break-all text-[#A78BFA] underline ${RING}">${escapeHtml(link)}</a></p>` : ""}`;
  // What the user does not have to do stays folded.
  if (isOptional) {
    return `<div class="mt-3">
      <button type="button" data-action="connector-guide" data-id="${escapeHtml(id)}" aria-expanded="${opened.has(id)}" class="text-xs text-[#A1A1AA] underline hover:text-[#F4F4F5] ${RING}">${escapeHtml(title)}</button>
      ${opened.has(id) ? list : ""}</div>`;
  }
  return `<div class="mt-3"><h4 class="text-xs font-medium text-[#F4F4F5]">${escapeHtml(title)}</h4>${list}</div>`;
}

function questionHtml(tool, { picked, isSending }) {
  const { title, points, button, canAgree } = questionFor(tool, picked);
  const options = modelGroups(tool.models)
    .map(
      (group) =>
        `<optgroup label="${escapeHtml(group.title)}">${group.models.map(({ id, price }) => `<option value="${escapeHtml(id)}" ${id === picked ? "selected" : ""}>${escapeHtml(`${id} (${priceText(price)})`)}</option>`).join("")}</optgroup>`,
    )
    .join("");
  return `<div role="group" aria-label="${escapeHtml(title)}" class="mt-3 rounded-[5px] border border-[#F59E0B]/40 bg-[#161106] p-3">
    <h4 class="text-xs font-medium text-[#FBBF24]">${escapeHtml(title)}</h4>
    <label for="connector-model" class="mt-2.5 block text-xs text-[#F4F4F5]">Model</label>
    <select id="connector-model" ${isSending ? "disabled" : ""} class="mt-1 w-full rounded-[4px] border border-[#27272A] bg-[#111113] px-2 py-1.5 text-xs text-[#F4F4F5] ${RING}">
      <option value="">Choose a model</option>${options}
    </select>
    <ul class="mt-2.5 list-disc space-y-1.5 pl-4 text-xs leading-relaxed text-[#D4D4D8]">${points.map((point) => `<li class="break-words">${escapeHtml(point)}</li>`).join("")}</ul>
    <div class="mt-3 flex justify-end gap-2">
      <button type="button" data-action="connector-cancel" ${isSending ? "disabled" : ""} class="${BUTTON}">Not now</button>
      <button type="button" data-action="connector-agree" data-id="${escapeHtml(tool.id)}" ${canAgree && !isSending ? "" : "disabled"} class="${MAIN_BUTTON}">${isSending ? "Checking its limits..." : escapeHtml(button)}</button>
    </div>
  </div>`;
}

// `isShort`: for the window "Connect your AI", which only says what is going on and what to do next.
function cardHtml(tool, state, isShort = false) {
  const card = cardOf(tool, state.view);
  const words = isShort && isNeeded(tool) ? startWords(tool, state.view) : null;
  const text = words === null ? card.text : [words.text, words.workers.join(", ")].filter(Boolean).join(" ");
  const { asking, sending, problems } = state;
  const isAsking = asking?.id === tool.id;
  const isSending = sending.has(tool.id);
  const facts = card.facts
    .map(
      ({ label, value }) =>
        `<div class="min-w-0"><dt class="text-[11px] text-[#71717A]">${escapeHtml(label)}</dt><dd class="text-xs break-words text-[#D4D4D8]">${escapeHtml(value)}</dd></div>`,
    )
    .join("");
  const agents = card.agents
    .map(
      ({ id, name, on, isLocked, hint }) => `<li class="flex items-center justify-between gap-3 py-1.5">
        <div class="min-w-0 text-xs text-[#F4F4F5]">${escapeHtml(name)}${hint ? `<div class="text-[11px] text-[#71717A]">${escapeHtml(hint)}</div>` : ""}</div>
        ${switchHtml("connector-agent", id, name, on, isLocked || sending.has(id))}</li>`,
    )
    .join("");
  const model =
    card.model !== null && !isAsking
      ? `<div class="mt-3 flex items-center justify-between gap-3 border-t border-[#1F1F23] pt-3">
          <div class="min-w-0 text-xs text-[#A1A1AA]">Model: <span class="font-mono break-all text-[#F4F4F5]">${escapeHtml(card.model)}</span></div>
          <button type="button" data-action="connector-ask" data-id="${escapeHtml(tool.id)}" ${isSending || !card.canChangeModel ? "disabled" : ""} class="${BUTTON} shrink-0">Change</button></div>`
      : "";
  return `<section aria-label="${escapeHtml(tool.name)}" class="rounded-[5px] border border-[#1F1F23] bg-[#0A0A0B] p-3.5">
    <div class="flex items-center justify-between gap-3">
      <div class="flex min-w-0 flex-wrap items-center gap-2">
        <h3 class="text-sm font-medium text-[#F4F4F5]">${escapeHtml(tool.name)}</h3>
        <span class="text-[11px] text-[#71717A]">${escapeHtml(tool.maker === tool.name ? "" : tool.maker)}</span>
        <span class="rounded-[4px] border px-1.5 py-0.5 text-[11px] ${TONES[card.badge.tone]}">${escapeHtml(card.badge.text)}</span>
      </div>
      ${card.toolSwitch ? switchHtml("connector-tool", tool.id, tool.name, card.toolSwitch.on, card.toolSwitch.isLocked || isSending || isAsking) : ""}
    </div>
    ${isShort ? "" : `<dl class="mt-2.5 grid grid-cols-3 gap-3">${facts}</dl>`}
    <p class="mt-2.5 text-xs leading-relaxed break-words text-[#A1A1AA]">${escapeHtml(text)}</p>
    ${card.note ? `<p class="mt-1.5 text-xs leading-relaxed text-[#A1A1AA]">${escapeHtml(card.note)}</p>` : ""}
    ${agents && !isShort ? `<ul class="mt-2.5 divide-y divide-[#1F1F23] border-t border-[#1F1F23]">${agents}</ul>` : ""}
    ${model}
    ${isAsking ? questionHtml(tool, { ...asking, isSending }) : ""}
    ${alertHtml(problems.get(tool.id))}
    ${card.guide ? guideHtml(card.guide, tool.id, state) : ""}
  </section>`;
}

export function connectorsHtml(state) {
  const { view, isLooking, loadProblem } = state;
  if (view === null) {
    return loadProblem
      ? `${alertHtml(loadProblem)}<button type="button" data-action="connectors-check" class="${BUTTON} mt-3">Try again</button>`
      : `<p role="status" class="text-xs text-[#A1A1AA]">Looking for your AI tools...</p>`;
  }
  const isBusy = isLooking || view.isChecking;
  return `<div class="flex items-start justify-between gap-4">
      <p class="text-xs leading-relaxed text-[#A1A1AA]">${escapeHtml(INTRO)}</p>
      <button type="button" data-action="connectors-check" ${isBusy ? "disabled" : ""} class="${BUTTON} shrink-0">${isBusy ? "Looking..." : "Check again"}</button>
    </div>
    ${alertHtml(loadProblem)}
    <div class="mt-3 space-y-3">${view.tools.map((tool) => cardHtml(tool, state)).join("")}</div>
    <p class="mt-3 text-[11px] leading-relaxed text-[#71717A]">${escapeHtml(SWITCHES_MEAN)}</p>`;
}

// The window "Connect your AI": the tool nothing works without first, then the others.
export function connectHtml(state) {
  const { view, loadProblem } = state;
  if (view === null) return connectorsHtml(state);
  const { needed, extras } = connectList(view);
  const part = (title, tools) =>
    tools.length === 0
      ? ""
      : `<h3 class="mt-4 mb-2 text-xs font-medium text-[#F4F4F5]">${escapeHtml(title)}</h3>
        <div class="space-y-3">${tools.map((tool) => cardHtml(tool, state, true)).join("")}</div>`;
  return `<p class="text-xs leading-relaxed text-[#A1A1AA]">The app works with your own accounts. You sign in inside each company's own tool: never type a password or a key in here.</p>
    ${alertHtml(loadProblem)}
    ${needed ? part(`1. ${needed.name}: the app needs it`, [needed]) : ""}
    ${part("2. More builders, if you like", extras)}`;
}

export function connectFootHtml({ view, isLooking }) {
  const { open, isYours, text } = gate(view);
  const isBusy = isLooking || view?.isChecking;
  return `<p role="status" class="min-w-0 flex-1 basis-48 text-xs leading-relaxed ${isYours ? "text-[#FBBF24]" : "text-[#A1A1AA]"}">${escapeHtml(text)}</p>
    <button type="button" data-action="connectors-check" ${isBusy ? "disabled" : ""} class="${BUTTON}">${isBusy ? "Looking..." : "Check again"}</button>
    <button type="button" data-action="close-modals" class="${open ? MAIN_BUTTON : BUTTON}">${open ? "Start building" : "Not now"}</button>`;
}

const CONNECT_SEEN = "tessera-connect-seen";
const LOOK_LIMIT = 60;

// Both can take long: a tool may be slow to start, and switching one on includes the proof of its limits.
const LONG_WAIT_MS = 65_000;
const LOOK_AGAIN_MS = 1000;

// `redraw` draws the open page again; `onSwitched` is called when other parts of the screen may show
// agents that have changed.
export function createConnectors({ api, redraw, onSwitched }) {
  const state = {
    view: null,
    loadProblem: api === null ? OLD_LINK_TEXT : null,
    isLooking: false,
    asking: null, // {id, picked}: the question before a tool is switched on, and the model chosen in it
    sending: new Set(), // ids of tools and agents whose switch is on its way
    problems: new Map(), // tool -> why the last press did not work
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
    if (!isOpen || api === null) return;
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
    const now = drawn();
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
    document.getElementById("connector-model")?.focus();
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

  const actions = {
    "connectors-check": () => void check(),
    "connector-copy": (el) => void copy(el.dataset.command),
    "connector-guide": ({ dataset: { id } }) => {
      if (!state.opened.delete(id)) state.opened.add(id);
      draw();
    },
    "connector-agent": ({ dataset: { id, on } }) => {
      const tool = state.view.tools.find(({ agents }) => agents.some((agent) => agent.id === id));
      void send(tool.id, id, "agents", { on: on === "true" });
    },
    "connector-tool": ({ dataset: { id, on } }) => {
      const tool = toolOf(id);
      if (on === "true" && needsQuestion(tool)) return ask(tool);
      void send(id, id, "tools", { on: on === "true" });
    },
    "connector-ask": (el) => ask(toolOf(el.dataset.id)),
    "connector-cancel": () => {
      state.asking = null;
      draw();
    },
    "connector-agree": async ({ dataset: { id } }) => {
      const { asking } = state;
      if (asking === null || asking.picked === "") return;
      const body = { on: true, model: asking.picked, hasAgreed: true };
      if ((await send(id, id, "tools", body)) && state.asking === asking) state.asking = null;
      draw();
    },
  };

  return {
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
    },
  };
}
