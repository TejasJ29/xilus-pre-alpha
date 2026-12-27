/* global document */
// Draws the chat with the Lead. The message box is made once per chat and then left alone, so that news
// from the server never disturbs someone who is typing. Everything from the server goes through escapeHtml.
import { announcement, MAX_CHAT_TEXT } from "./chat.ts";
import { escapeHtml, renderPixelMascot } from "./design.js";

const TONES = {
  busy: ["bg-[#8B5CF6] animate-pulse", "text-[#C4B5FD]"],
  waits: ["bg-[#F59E0B]", "text-[#FBBF24]"],
  done: ["bg-[#22C55E]", "text-[#4ADE80]"],
  problem: ["bg-[#EF4444]", "text-[#F87171]"],
  quiet: ["bg-[#52525B]", "text-[#A1A1AA]"],
};
const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6]";
const BUTTON = `rounded-[5px] border border-[#27272A] bg-[#18181B] px-3 py-1.5 text-xs font-medium text-[#D4D4D8] hover:border-[#8B5CF6]/60 hover:text-[#F4F4F5] disabled:opacity-50 ${FOCUS}`;
const MAIN_BUTTON = `rounded-[5px] border border-[#8B5CF6] bg-[#8B5CF6] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#A78BFA] disabled:opacity-50 ${FOCUS}`;

const dot = (tone) => `<span class="h-2 w-2 shrink-0 ${TONES[tone][0]}"></span>`;

function drawButtons(buttons, card, isBusy) {
  return buttons
    .map(
      ({ op, label, main, taskId }) =>
        `<button type="button" data-action="chat-op" data-op="${op}" data-run-id="${escapeHtml(card?.planId ?? "")}" data-task-id="${escapeHtml(taskId ?? "")}" data-revision="${card?.revision ?? ""}" ${isBusy(card?.planId, taskId) && op !== "change" ? "disabled" : ""} class="${main ? MAIN_BUTTON : BUTTON}">${escapeHtml(label)}</button>`,
    )
    .join("");
}

const drawProblem = (text) =>
  `<p class="rounded-[5px] border border-[#EF4444]/30 bg-[#EF4444]/10 px-3 py-2 text-xs leading-relaxed break-words whitespace-pre-wrap text-[#FCA5A5]">${escapeHtml(text)}</p>`;

// Text of the Lead can be long: here only its beginning, the window that the button opens has all of it.
const drawAsks = (text) =>
  `<div class="ml-6.5 rounded-[5px] border border-[#F59E0B]/35 bg-[#F59E0B]/10 px-3 py-2 text-xs leading-relaxed text-[#FDE68A]"><p class="line-clamp-4 break-words whitespace-pre-line"><strong class="font-medium text-[#FBBF24]">You decide:</strong> ${escapeHtml(text.replace(/\n\s*\n/g, "\n"))}</p></div>`;

function drawStep(step, index, card, isBusy) {
  const buttons = drawButtons(step.buttons, card, isBusy);
  return `
    <li class="space-y-2 py-2">
      <div class="flex items-start gap-2.5">
        <span class="mt-px w-4 shrink-0 font-mono text-[11px] text-[#71717A]">${index + 1}</span>
        <div class="min-w-0 flex-1">
          <div class="text-xs leading-snug break-words text-[#E4E4E7]">${escapeHtml(step.title)}</div>
          ${step.status ? `<div class="mt-1 flex items-center gap-1.5 text-[11px] ${TONES[step.tone][1]}">${dot(step.tone)}<span>${escapeHtml(step.status)}</span></div>` : ""}
        </div>
        ${step.problem ? "" : `<div class="flex shrink-0 gap-1.5">${buttons}</div>`}
      </div>
      ${step.asks ? drawAsks(step.asks) : ""}
      ${step.problem ? `${drawProblem(step.problem)}<div class="flex flex-wrap gap-1.5">${buttons}</div>` : ""}
    </li>`;
}

function drawPlan(card, { isBusy, canvasRunId }) {
  // A chat can have led to more than one piece of work; the canvas shows one of them.
  const isElsewhere = card.planId !== null && card.steps.length > 0 && card.planId !== canvasRunId;
  const buttons =
    drawButtons(card.buttons, card, isBusy) +
    (isElsewhere
      ? drawButtons([{ op: "show-run", label: "Show agents", main: false, taskId: null }], card, () => false)
      : "");
  return `
    <section aria-label="${escapeHtml(card.title)}" class="overflow-hidden rounded-[6px] border ${card.tone === "waits" ? "border-[#F59E0B]/40" : "border-[#27272A]"} bg-[#111113]">
      <header class="border-b border-[#1F1F23] px-3.5 py-2.5">
        <h3 class="text-[13px] font-medium text-[#F4F4F5]">${escapeHtml(card.title)}</h3>
        <div class="mt-1 flex items-center gap-1.5 text-[11px] ${TONES[card.tone][1]}">${dot(card.tone)}<span>${escapeHtml(card.status)}</span></div>
      </header>
      <div class="space-y-3 px-3.5 py-3">
        ${card.draft ? `<div class="text-[13px] leading-relaxed break-words whitespace-pre-wrap text-[#E4E4E7]">${escapeHtml(card.draft)}</div>` : `<ul class="space-y-1.5">${card.summary.map((line) => `<li class="flex gap-2 text-xs leading-relaxed text-[#D4D4D8]"><i data-lucide="check-circle-2" class="mt-[3px] h-3 w-3 shrink-0 text-[#A78BFA]"></i><span class="min-w-0 break-words">${escapeHtml(line)}</span></li>`).join("")}</ul>`}
        ${card.newAgents.length > 0 ? `<div data-new-agents><h4 class="font-pixel text-[9px] tracking-widest text-[#71717A] uppercase">New agents for this project</h4><ul class="mt-1.5 space-y-1.5">${card.newAgents.map((a) => `<li class="min-w-0 text-xs leading-relaxed break-words text-[#A1A1AA]"><strong class="font-medium text-[#F4F4F5]">${escapeHtml(a.name)}</strong>: ${escapeHtml(a.description)}</li>`).join("")}</ul></div>` : ""}
        ${card.steps.length > 0 ? `<div><h4 class="font-pixel text-[9px] tracking-widest text-[#71717A] uppercase">Steps</h4><ol class="divide-y divide-[#1F1F23]">${card.steps.map((step, index) => drawStep(step, index, card, isBusy)).join("")}</ol></div>` : ""}
        ${card.problem ? drawProblem(card.problem) : ""}
        ${buttons ? `<div class="flex flex-wrap gap-2">${buttons}</div>` : ""}
      </div>
    </section>`;
}

// Who answers: the Lead, or in "Just chat" the AI (just-chat.js).
const LEAD = { name: "Lead", figure: "Lead" };
const fromSpeaker = ({ figure }, content) => `
  <div class="flex items-start gap-2.5">
    ${renderPixelMascot(figure, "idle", 26)}
    <div class="min-w-0 flex-1 space-y-2.5">${content}</div>
  </div>`;

function drawItem(item, options) {
  const { speaker = LEAD } = options;
  const fromLead = (content) => fromSpeaker(speaker, content);
  switch (item.kind) {
    case "user":
      return `<div class="flex justify-end pl-10"><div class="max-w-full rounded-[6px] border border-[#8B5CF6]/35 bg-[#8B5CF6]/12 px-3 py-2 text-[13px] leading-relaxed break-words whitespace-pre-wrap text-[#F4F4F5]"><span class="sr-only">You: </span>${escapeHtml(item.text)}</div></div>`;
    case "answering":
      return fromLead(
        `<div class="flex h-[26px] items-center gap-2 text-xs text-[#A1A1AA]">${dot("busy")}Thinking</div>`,
      );
    case "lead": {
      const choices = item.choices
        .map(
          (choice) =>
            `<button type="button" data-action="chat-choice" data-text="${escapeHtml(choice)}" ${options.isSending ? "disabled" : ""} class="max-w-full rounded-[5px] border border-[#8B5CF6]/45 bg-[#8B5CF6]/8 px-3 py-1.5 text-left text-xs break-words text-[#DDD6FE] hover:border-[#8B5CF6] hover:bg-[#8B5CF6]/20 disabled:opacity-50 ${FOCUS}">${escapeHtml(choice)}</button>`,
        )
        .join("");
      return fromLead(
        `<div class="pt-0.5 text-[13px] leading-relaxed break-words whitespace-pre-wrap text-[#E4E4E7]"><span class="sr-only">${speaker.name}: </span>${escapeHtml(item.text)}</div>${choices ? `<div class="flex flex-wrap gap-2" role="group" aria-label="Answers you can pick">${choices}</div>` : ""}`,
      );
    }
    case "fix": {
      const card = { planId: item.planId };
      return `<div class="pl-9"><section aria-label="What will be fixed" class="space-y-3 rounded-[6px] border border-[#27272A] bg-[#111113] px-3.5 py-3">
        <h3 class="text-[13px] font-medium text-[#F4F4F5]">What will be fixed</h3>
        <p class="text-xs leading-relaxed break-words whitespace-pre-wrap text-[#D4D4D8]">${escapeHtml(item.note)}</p>
        ${item.button ? `<div class="flex gap-2">${drawButtons([item.button], card, options.isBusy)}</div>` : `<p class="text-[11px] text-[#A1A1AA]">Nothing to start here now. The card of the work shows how far it is.</p>`}
      </section></div>`;
    }
    case "problem":
      return fromLead(
        `${drawProblem(item.text)}<div class="flex gap-2">${drawButtons(item.buttons, null, () => options.isSending)}</div>`,
      );
    default:
      return `<div class="pl-9">${drawPlan(item.card, options)}</div>`;
  }
}

// The switch at both message boxes. `id`: to find it again, because the box is not drawn anew.
const PLAN_LOOK = {
  true: "border-[#8B5CF6] bg-[#8B5CF6]/20 text-[#DDD6FE]",
  false: "border-[#27272A] text-[#A1A1AA]",
};
const planLook = (isOn) =>
  `inline-flex shrink-0 items-center gap-1.5 rounded-[4px] border px-2 py-1 text-[11px] font-medium hover:border-[#8B5CF6]/60 hover:text-[#F4F4F5] ${PLAN_LOOK[isOn]} ${FOCUS}`;
export const PLAN_MODE_HINT = "The Lead only writes the plan. Nothing is made until you press Use this plan.";
export const planModeHtml = (isOn, action, id) =>
  `<button id="${id}" type="button" data-action="${action}" aria-pressed="${isOn}" title="${PLAN_MODE_HINT}" class="${planLook(isOn)}"><i data-lucide="list-checks" class="h-3 w-3"></i>Plan mode</button>`;

const KEYS_HINT = "Enter sends. Shift+Enter makes a new line.";
export function updatePlanMode(isOn) {
  const button = document.getElementById("chat-plan-mode");
  if (button === null || button.getAttribute("aria-pressed") === String(isOn)) return;
  button.setAttribute("aria-pressed", String(isOn));
  button.className = planLook(isOn);
  document.getElementById("chat-hint").textContent = isOn ? PLAN_MODE_HINT : KEYS_HINT;
}

// The empty chat pane: a list that is filled by updateChat, and the message box.
const LEAD_SHELL = {
  label: "Chat with the Lead",
  box: "Message to the Lead",
  placeholder: "Write to the Lead...",
  send: "chat-send", // the actions of its two buttons
  stop: "chat-stop",
  hasPlanMode: true,
};
export function renderChatShell(draft, shell = LEAD_SHELL) {
  const { label, box, placeholder, send, stop, hasPlanMode = false } = shell;
  return `
    <div id="chat-log" role="log" aria-live="off" aria-label="${label}" tabindex="0" class="min-h-0 flex-1 overflow-y-auto ${FOCUS}">
      <div id="chat-items" class="mx-auto w-full max-w-[720px] space-y-5 px-4 py-5"></div>
    </div>
    <p id="chat-announce" role="status" aria-live="polite" class="sr-only"></p>
    <div class="shrink-0 border-t border-[#1F1F23] bg-[#0A0A0B] p-3">
      <div class="mx-auto w-full max-w-[720px]">
        <p id="chat-problem" role="alert" class="mb-2 hidden text-xs text-[#F87171]"></p>
        <div class="flex items-end gap-2 rounded-[6px] border border-[#27272A] bg-[#111113] p-2 focus-within:border-[#8B5CF6]/60">
          <textarea id="chat-input" rows="1" maxlength="${MAX_CHAT_TEXT}" aria-label="${box}" placeholder="${placeholder}" class="max-h-40 min-h-8 w-full resize-none bg-transparent px-1.5 py-1.5 text-[13px] leading-5 text-[#F4F4F5] placeholder-[#71717A] focus:outline-none">${escapeHtml(draft)}</textarea>
          <button id="chat-send" type="button" data-action="${send}" class="${MAIN_BUTTON} h-8 shrink-0">Send</button>
          <button id="chat-stop" type="button" data-action="${stop}" class="${BUTTON} hidden h-8 shrink-0">Stop</button>
        </div>
        <div class="mt-1.5 flex items-center gap-2.5">
          ${hasPlanMode ? planModeHtml(false, "chat-plan-mode", "chat-plan-mode") : ""}
          <p id="chat-hint" class="text-[11px] text-[#8A8A93]">${KEYS_HINT}</p>
        </div>
      </div>
    </div>`;
}

export function fitInput(input) {
  input.style.height = "auto";
  input.style.height = `${input.scrollHeight}px`;
}

const drawn = new WeakMap(); // the text an element was drawn from, to leave it alone while that is the same

// Finds the same button again after its card was drawn anew, so the keyboard does not lose its place.
function sameButton(root, before) {
  const keys = ["action", "op", "runId", "taskId", "text"];
  return [...root.querySelectorAll("button")].find((el) =>
    keys.every((key) => el.dataset[key] === before.dataset[key]),
  );
}

// Draws only what changed. Goes to the end only if the user was there, or with `toEnd`.
export function updateChat(items, options) {
  const log = document.getElementById("chat-log");
  const mount = document.getElementById("chat-items");
  const wasAtEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 48;
  const old = new Map([...mount.children].map((el) => [el.dataset.key, el]));
  let hasChanged = false;
  items.forEach((item, index) => {
    let el = old.get(item.key);
    old.delete(item.key);
    if (el === undefined) {
      el = document.createElement("div");
      el.dataset.key = item.key;
    }
    if (mount.children[index] !== el) mount.insertBefore(el, mount.children[index] ?? null);
    const html = drawItem(item, options);
    if (drawn.get(el) === html) return;
    const focused = el.contains(document.activeElement) ? document.activeElement : null;
    el.innerHTML = html;
    drawn.set(el, html);
    hasChanged = true;
    if (focused) (sameButton(el, focused) ?? log).focus({ preventScroll: true });
  });
  for (const el of old.values()) el.remove();
  if (options.toEnd || (hasChanged && wasAtEnd)) log.scrollTop = log.scrollHeight;

  const live = document.getElementById("chat-announce");
  const news = announcement(items, options.speaker?.name);
  if (live.textContent !== news) live.textContent = news;

  document.getElementById("chat-send").classList.toggle("hidden", options.isAnswering);
  document.getElementById("chat-stop").classList.toggle("hidden", !options.isAnswering);
  updateSend(options.isSending);
  updatePlanMode(options.planMode ?? false);
  const problem = document.getElementById("chat-problem");
  if (problem.textContent !== (options.problem ?? "")) problem.textContent = options.problem ?? "";
  problem.classList.toggle("hidden", !options.problem);
}

export function updateSend(isSending) {
  const input = document.getElementById("chat-input");
  document.getElementById("chat-send").disabled = isSending || input.value.trim() === "";
}
