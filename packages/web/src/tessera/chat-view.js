/* global document, navigator, NodeFilter, setTimeout */
// Draws the chat with the Lead. The message box is made once per chat and then left alone, so that news
// from the server never disturbs someone who is typing. Everything from the server goes through escapeHtml.
import { announcement, MAX_CHAT_TEXT } from "./chat.ts";
import { composerHtml, fileHtml, updatePlanMode } from "./composer.js";
import { escapeHtml, isReducedMotion, renderPixelMascot } from "./design.js";
import { markdownHtml } from "./markdown.ts";

const TONES = {
  busy: ["bg-[#8B5CF6] animate-pulse", "text-[#C4B5FD]"],
  waits: ["bg-[#F59E0B]", "text-[#FBBF24]"],
  done: ["bg-[#22C55E]", "text-[#4ADE80]"],
  problem: ["bg-[#EF4444]", "text-[#F87171]"],
  quiet: ["bg-[#52525B]", "text-[#A1A1AA]"],
};
const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6]";
const BUTTON = `rounded-full border border-[#2E2E35] bg-[#1B1B1F] px-3.5 py-1.5 text-xs font-medium text-[#E4E4E7] transition-all duration-150 active:scale-[0.97] hover:border-[#8B5CF6]/60 hover:text-[#F4F4F5] disabled:opacity-50 ${FOCUS}`;
const MAIN_BUTTON = `rounded-full border border-[#8B5CF6] bg-[#8B5CF6] px-4 py-1.5 text-xs font-medium text-white transition-all duration-150 active:scale-[0.97] hover:bg-[#A78BFA] disabled:opacity-50 ${FOCUS}`;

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
    <section aria-label="${escapeHtml(card.title)}" class="overflow-hidden rounded-2xl border ${card.tone === "waits" ? "border-[#F59E0B]/40" : "border-[#27272A]"} bg-[#131316]">
      <header class="border-b border-[#232328] px-4 py-3">
        <h3 class="text-sm font-medium text-[#F4F4F5]">${escapeHtml(card.title)}</h3>
        <div class="mt-1 flex items-center gap-1.5 text-[11px] ${TONES[card.tone][1]}">${dot(card.tone)}<span>${escapeHtml(card.status)}</span></div>
      </header>
      <div class="space-y-3.5 px-4 py-3.5">
        ${card.draft ? `<div class="chat-text">${draftHtml(card.draft)}</div>` : `<ul class="space-y-1.5">${card.summary.map((line) => `<li class="flex gap-2 text-xs leading-relaxed text-[#D4D4D8]"><i data-lucide="check-circle-2" class="mt-[3px] h-3 w-3 shrink-0 text-[#A78BFA]"></i><span class="min-w-0 break-words">${escapeHtml(line)}</span></li>`).join("")}</ul>`}
        ${card.newAgents.length > 0 ? `<div data-new-agents><h4 class="font-pixel text-[9px] tracking-widest text-[#71717A] uppercase">New agents for this project</h4><ul class="mt-1.5 space-y-1.5">${card.newAgents.map((a) => `<li class="min-w-0 text-xs leading-relaxed break-words text-[#A1A1AA]"><strong class="font-medium text-[#F4F4F5]">${escapeHtml(a.name)}</strong>: ${escapeHtml(a.description)}</li>`).join("")}</ul></div>` : ""}
        ${card.steps.length > 0 ? `<div><h4 class="font-pixel text-[9px] tracking-widest text-[#71717A] uppercase">Steps</h4><ol class="divide-y divide-[#1F1F23]">${card.steps.map((step, index) => drawStep(step, index, card, isBusy)).join("")}</ol></div>` : ""}
        ${card.problem ? drawProblem(card.problem) : ""}
        ${buttons ? `<div class="flex flex-wrap gap-2">${buttons}</div>` : ""}
      </div>
    </section>`;
}

// In plan mode the headings are lines of their own without a mark (lead-chat-prompt.ts).
const PLAN_HEADING =
  /^(?:What you get|How it looks|How it works|What stays as it is|The order of the work):?$/gm;
const draftHtml = (text) =>
  markdownHtml(text.replace(PLAN_HEADING, (line) => `### ${line.replace(":", "")}`));

// Who answers: the Lead, or in "Just chat" the AI (just-chat.js).
const LEAD = { name: "Lead", figure: "Lead" };
const COPY = `<button type="button" data-action="chat-copy" aria-label="Copy this answer" title="Copy" class="chat-tool flex h-7 w-7 items-center justify-center rounded-lg text-[#A1A1AA] hover:bg-[#1F1F23] hover:text-[#F4F4F5] ${FOCUS}"><i data-lucide="copy" class="h-3.5 w-3.5"></i></button>`;

function drawItem(item, options) {
  const { speaker = LEAD } = options;
  switch (item.kind) {
    case "user": {
      const files = (item.files ?? []).map((file) => fileHtml(file)).join("");
      return `<div class="flex flex-col items-end gap-2 pl-12"><span class="sr-only">You:</span>${files ? `<div class="flex flex-wrap justify-end gap-2">${files}</div>` : ""}<div class="max-w-full rounded-[20px] bg-[#232329] px-4 py-2.5 text-[15px] leading-6 break-words whitespace-pre-wrap text-[#F4F4F5]">${escapeHtml(item.text)}</div></div>`;
    }
    case "answering":
      return `<div class="flex h-8 items-center gap-2.5">${renderPixelMascot(speaker.figure, "working", 26)}<span class="chat-thinking text-sm">Thinking...</span></div>`;
    case "lead": {
      const choices = item.choices
        .map(
          (choice) =>
            `<button type="button" data-action="chat-choice" data-text="${escapeHtml(choice)}" ${options.isSending ? "disabled" : ""} class="max-w-full rounded-2xl border border-[#8B5CF6]/45 bg-[#8B5CF6]/8 px-3.5 py-2 text-left text-[13px] break-words text-[#DDD6FE] transition-all duration-150 active:scale-[0.98] hover:border-[#8B5CF6] hover:bg-[#8B5CF6]/20 disabled:opacity-50 ${FOCUS}">${escapeHtml(choice)}</button>`,
        )
        .join("");
      return `<div class="group/answer"><span class="sr-only">${speaker.name}: </span><div class="chat-text" data-answer>${markdownHtml(item.text)}</div>
        ${choices ? `<div class="mt-3 flex flex-wrap gap-2" role="group" aria-label="Answers you can pick">${choices}</div>` : ""}
        <div class="mt-1 -ml-1.5 flex opacity-0 transition-opacity duration-150 group-focus-within/answer:opacity-100 group-hover/answer:opacity-100">${COPY}</div></div>`;
    }
    case "fix": {
      const card = { planId: item.planId };
      return `<section aria-label="What will be fixed" class="space-y-3 rounded-2xl border border-[#2A2A30] bg-[#131316] px-4 py-3.5">
        <h3 class="text-[13px] font-medium text-[#F4F4F5]">What will be fixed</h3>
        <p class="text-xs leading-relaxed break-words whitespace-pre-wrap text-[#D4D4D8]">${escapeHtml(item.note)}</p>
        ${item.button ? `<div class="flex gap-2">${drawButtons([item.button], card, options.isBusy)}</div>` : `<p class="text-[11px] text-[#A1A1AA]">Nothing to start here now. The card of the work shows how far it is.</p>`}
      </section>`;
    }
    case "problem":
      return `${drawProblem(item.text)}<div class="mt-2.5 flex gap-2">${drawButtons(item.buttons, null, () => options.isSending)}</div>`;
    default:
      return drawPlan(item.card, options);
  }
}

// The empty chat pane: a list that is filled by updateChat, and the message box.
const LEAD_SHELL = {
  label: "Chat with the Lead",
  box: "Message to the Lead",
  placeholder: "Reply to the Lead...",
  send: "chat-send", // the actions of its two buttons
  stop: "chat-stop",
  plan: { isOn: false, action: "chat-plan-mode" },
};
export function renderChatShell(draft, shell = LEAD_SHELL) {
  const { label, box, placeholder, ...rest } = shell;
  const area = `<textarea id="chat-input" rows="1" maxlength="${MAX_CHAT_TEXT}" aria-label="${box}" aria-describedby="chat-hint" placeholder="${placeholder}" class="block max-h-52 min-h-11 w-full resize-none bg-transparent px-4 pt-3 pb-2 text-[15px] leading-6 text-[#F4F4F5] placeholder-[#8A8A93] focus:outline-none">${escapeHtml(draft)}</textarea>`;
  return `
    <div class="relative min-h-0 flex-1">
      <div id="chat-log" role="log" aria-live="off" aria-label="${label}" tabindex="0" class="h-full overflow-y-auto ${FOCUS}">
        <div id="chat-items" class="mx-auto w-full max-w-[740px] space-y-6 px-5 pt-6 pb-10"></div>
      </div>
      <div class="chat-fade pointer-events-none absolute inset-x-0 bottom-0 h-8" aria-hidden="true"></div>
      <button id="chat-down" type="button" data-action="chat-down" aria-label="Go to the newest message" class="chat-down absolute bottom-3 left-1/2 flex h-8 w-8 -translate-x-1/2 items-center justify-center rounded-full border border-[#3F3F46] bg-[#1B1B1F] text-[#F4F4F5] shadow-lg hover:bg-[#27272A] ${FOCUS}"><i data-lucide="arrow-down" class="h-4 w-4"></i></button>
    </div>
    <p id="chat-announce" role="status" aria-live="polite" class="sr-only"></p>
    <div class="shrink-0 px-4 pb-3">
      <div class="mx-auto w-full max-w-[740px]">
        <p id="chat-problem" role="alert" class="mb-2 hidden px-2 text-xs text-[#F87171]"></p>
        ${composerHtml({ box: area, ...rest })}
        <p id="chat-hint" class="mt-2 text-center text-[11px] text-[#8A8A93]">AI can make mistakes. Enter sends, Shift+Enter makes a new line.</p>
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

const WORD_MS = 16;
const REVEAL_LIMIT_MS = 1400;
// A new answer comes in word by word. The words are all there at once: screen readers and the text for copying
// do not notice, and a long answer takes no longer than a short moment.
function reveal(root) {
  if (root === null || isReducedMotion()) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const texts = [];
  while (walker.nextNode())
    if (!walker.currentNode.parentElement.closest("pre")) texts.push(walker.currentNode);
  const count = texts.reduce((sum, { data }) => sum + data.split(/\s+/).length, 0);
  const step = Math.min(WORD_MS, REVEAL_LIMIT_MS / Math.max(count, 1));
  let at = 0;
  const parts = texts.map((text) => {
    const group = document.createElement("span");
    for (const word of text.data.split(/(?<=\s)/)) {
      const span = document.createElement("span");
      span.className = "chat-word";
      span.textContent = word;
      span.style.animationDelay = `${Math.round(step * at++)}ms`;
      group.append(span);
    }
    text.replaceWith(group);
    return [group, text];
  });
  setTimeout(() => parts.forEach(([group, text]) => group.replaceWith(text)), step * at + 400);
}

const isAtEnd = (log) => log.scrollHeight - log.scrollTop - log.clientHeight < 48;
export function followScroll() {
  const log = document.getElementById("chat-log");
  const update = () => document.getElementById("chat-down")?.classList.toggle("is-shown", !isAtEnd(log));
  log.addEventListener("scroll", update, { passive: true });
}
export function goDown() {
  const log = document.getElementById("chat-log");
  log?.scrollTo({ top: log.scrollHeight, behavior: isReducedMotion() ? "auto" : "smooth" });
}

export async function copyFrom(button) {
  const code = button.closest(".chat-code")?.querySelector("code");
  const from = code ?? button.closest(".group\\/answer")?.querySelector("[data-answer]");
  try {
    await navigator.clipboard.writeText(from.innerText.trim());
    button.classList.add("is-copied");
    setTimeout(() => button.classList.remove("is-copied"), 1500);
    return true;
  } catch {
    return false;
  }
}

// Draws only what changed. Goes to the end only if the user was there, or with `toEnd`.
export function updateChat(items, options) {
  const log = document.getElementById("chat-log");
  const mount = document.getElementById("chat-items");
  const wasAtEnd = isAtEnd(log);
  const wasEmpty = mount.childElementCount === 0;
  const old = new Map([...mount.children].map((el) => [el.dataset.key, el]));
  let hasChanged = false;
  items.forEach((item, index) => {
    let el = old.get(item.key);
    const isNew = el === undefined;
    old.delete(item.key);
    if (el === undefined) {
      el = document.createElement("div");
      el.dataset.key = item.key;
      // Only what comes while the chat is open moves in.
      if (!wasEmpty || options.isFirst) el.className = "chat-in";
    }
    if (mount.children[index] !== el) mount.insertBefore(el, mount.children[index] ?? null);
    const html = drawItem(item, options);
    if (drawn.get(el) === html) return;
    const focused = el.contains(document.activeElement) ? document.activeElement : null;
    el.innerHTML = html;
    drawn.set(el, html);
    hasChanged = true;
    if (isNew && !wasEmpty && item.kind === "lead") reveal(el.querySelector("[data-answer]"));
    if (focused) (sameButton(el, focused) ?? log).focus({ preventScroll: true });
  });
  for (const el of old.values()) el.remove();
  if (options.toEnd || (hasChanged && wasAtEnd)) log.scrollTop = log.scrollHeight;
  document.getElementById("chat-down").classList.toggle("is-shown", !isAtEnd(log));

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

// A message needs words, also when the files say it all.
export const ONLY_FILES = "Look at what I attached.";

export function updateSend(isSending) {
  const input = document.getElementById("chat-input");
  const hasFiles = document.getElementById("composer-files").childElementCount > 0;
  const isUploading = document.querySelector("#composer .chat-uploading") !== null;
  document.getElementById("chat-send").disabled =
    isSending || isUploading || (input.value.trim() === "" && !hasFiles);
}
