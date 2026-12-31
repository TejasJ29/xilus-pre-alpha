/* global document, navigator, NodeFilter, setTimeout */
// Draws the chat with the Lead. The message box is made once per chat and then left alone, so that news
// from the server never disturbs someone who is typing. Everything from the server goes through escapeHtml.
import { announcement, MAX_CHAT_TEXT } from "./chat.ts";
import { composerHtml, fileHtml, updatePlanMode } from "./composer.js";
import { asStart, escapeHtml, isReducedMotion, renderPixelMascot } from "./design.js";
import { draw } from "./draw.js";
import { markdownHtml } from "./markdown.ts";
import { tileSign } from "./tiles.js";

const SIGNS = { busy: "working", waits: "needs", done: "done", problem: "blocked", quiet: "waiting" };

function drawButtons(buttons, card, isBusy) {
  return buttons
    .map(
      ({ op, label, main, taskId }) =>
        `<button type="button" data-key="${escapeHtml(`${op}-${taskId ?? ""}`)}" data-action="chat-op" data-op="${op}" data-run-id="${escapeHtml(card?.planId ?? "")}" data-task-id="${escapeHtml(taskId ?? "")}" data-revision="${card?.revision ?? ""}" ${isBusy(card?.planId, taskId) && op !== "change" ? "disabled" : ""} class="btn ${main ? "btn-main" : ""}">${escapeHtml(label)}</button>`,
    )
    .join("");
}

const drawProblem = (text) => `<p class="note note-bad whitespace-pre-wrap">${escapeHtml(asStart(text))}</p>`;

// Text of the Lead can be long: here only its beginning, the window that the button opens has all of it.
const drawAsks = (text) =>
  `<div class="note note-warn"><p class="line-clamp-4 whitespace-pre-line"><strong class="font-medium text-amber">You decide.</strong> ${escapeHtml(text.replace(/\n\s*\n/g, "\n"))}</p></div>`;

const isUsers = ({ tone }) => tone === "problem" || tone === "waits";

function drawStep(step, index, card, isBusy) {
  const buttons = drawButtons(step.buttons, card, isBusy);
  const isOpen = isUsers(step) || step.problem !== null;
  return `
    <li data-key="step-${index}" class="plan-step ${isOpen ? "is-open" : ""}">
      <div class="plan-line">
        ${step.status === "" ? `<span class="plan-number">${index + 1}</span>` : tileSign(SIGNS[step.tone])}
        <span class="min-w-0 flex-1 break-words">${escapeHtml(step.title)}</span>
        ${step.status ? `<span class="plan-status">${escapeHtml(step.status)}</span>` : ""}
        ${isOpen || buttons === "" ? "" : `<span class="plan-hover">${buttons}</span>`}
      </div>
      ${step.asks ? drawAsks(step.asks) : ""}
      ${step.problem ? drawProblem(step.problem) : ""}
      ${isOpen && buttons ? `<div class="plan-buttons">${buttons}</div>` : ""}
    </li>`;
}

// Beside the board the steps are there already: here only the way to those that want the user.
const drawPointer = (step) =>
  `<button type="button" data-action="show-task" data-task-id="${escapeHtml(step.id)}" class="row -mx-2 w-[calc(100%+1rem)]">${tileSign(SIGNS[step.tone])}<span class="min-w-0 flex-1 truncate">${escapeHtml(step.title)}</span><i data-lucide="chevron-right"></i></button>`;

function drawSteps(card, isBeside, isBusy) {
  if (card.steps.length === 0) return "";
  if (!isBeside)
    return `<ol class="plan-steps">${card.steps.map((step, index) => drawStep(step, index, card, isBusy)).join("")}</ol>`;
  return card.steps
    .filter((step) => isUsers(step) && step.id)
    .map(drawPointer)
    .join("");
}

function drawPlan(card, { isBusy, boardRunId, guess }) {
  // A chat can have led to more than one piece of work; the board shows one of them.
  const isOnBoard = card.planId !== null && card.planId === boardRunId;
  const isElsewhere = card.planId !== null && card.steps.length > 0 && !isOnBoard;
  const buttons =
    drawButtons(card.buttons, card, isBusy) +
    (isElsewhere
      ? drawButtons(
          [{ op: "show-run", label: "Show the steps", main: false, taskId: null }],
          card,
          () => false,
        )
      : "");
  const canStart = card.buttons.some(({ op }) => op === "start-plan");
  const expected = canStart ? guess(card.steps.length) : null;
  const agents = card.newAgents.map(
    (a) => `<li><strong>${escapeHtml(a.name)}</strong> ${escapeHtml(a.description)}</li>`,
  );
  return `
    <section aria-label="${escapeHtml(card.title)}" class="plan plan-${card.tone}">
      <header>${tileSign(SIGNS[card.tone], { size: 19 })}<div><h3>${escapeHtml(card.title)}</h3><p>${escapeHtml(card.status)}</p></div></header>
      ${card.draft ? `<div class="chat-text">${draftHtml(card.draft)}</div>` : card.summary.length === 0 ? "" : `<ul class="plan-summary">${card.summary.map((line) => `<li>${escapeHtml(line)}</li>`).join("")}</ul>`}
      ${agents.length > 0 ? `<div data-new-agents><h4>New agents for this project</h4><ul class="plan-agents">${agents.join("")}</ul></div>` : ""}
      ${drawSteps(card, isOnBoard, isBusy)}
      ${card.problem ? drawProblem(card.problem) : ""}
      ${expected === null ? "" : `<p class="plan-guess">${escapeHtml(expected)}</p>`}
      ${buttons ? `<div class="plan-buttons">${buttons}</div>` : ""}
    </section>`;
}

// In plan mode the headings are lines of their own without a mark (lead-chat-prompt.ts).
const PLAN_HEADING =
  /^(?:What you get|How it looks|How it works|What stays as it is|The order of the work):?$/gm;
const draftHtml = (text) =>
  markdownHtml(text.replace(PLAN_HEADING, (line) => `### ${line.replace(":", "")}`));

// Who answers: the Lead, or in "Just chat" the AI (just-chat.js).
const LEAD = { name: "Lead", figure: "Lead" };
const COPY = `<button type="button" data-action="chat-copy" aria-label="Copy" title="Copy" class="icon-btn chat-tool"><i data-lucide="copy"></i></button>`;

function drawItem(item, options) {
  const { speaker = LEAD } = options;
  switch (item.kind) {
    case "waiting":
    case "user": {
      const files = (item.files ?? []).map((file) => fileHtml(file)).join("");
      const isWaiting = item.kind === "waiting";
      const under = isWaiting
        ? `<p class="flex items-center gap-1 text-xs text-faint">Goes out after this answer<button type="button" data-action="chat-take-back" class="btn btn-sm btn-quiet">Take it back</button></p>`
        : COPY;
      return `<div class="group/answer chat-mine flex flex-col items-end gap-2 pl-12"><span class="sr-only">You:</span>${files ? `<div class="flex flex-wrap justify-end gap-2">${files}</div>` : ""}<div data-answer class="max-w-full rounded-2xl px-4 py-2.5 text-[15px] leading-6 break-words whitespace-pre-wrap ${isWaiting ? "border border-dashed border-edge text-soft" : "bg-lift text-bright"}">${escapeHtml(item.text)}</div>${under}</div>`;
    }
    case "answering":
      return `<div class="flex h-8 items-center gap-2.5">${renderPixelMascot(speaker.figure, "working", 26)}<span class="chat-thinking text-sm">Thinking...</span></div>`;
    case "lead": {
      const choices = item.choices
        .map(
          (choice) =>
            `<button type="button" data-action="chat-choice" data-text="${escapeHtml(choice)}" ${options.isSending ? "disabled" : ""} class="btn chat-choice">${escapeHtml(choice)}</button>`,
        )
        .join("");
      return `<div class="group/answer chat-answer"><span class="sr-only">${speaker.name}: </span><div class="chat-text" data-answer>${markdownHtml(item.text)}</div>
        ${choices ? `<div class="mt-3 flex flex-wrap gap-2" role="group" aria-label="Answers you can pick">${choices}</div>` : ""}
        ${COPY}</div>`;
    }
    case "fix": {
      const card = { planId: item.planId };
      return `<section aria-label="What will be fixed" class="plan">
        <h3>What will be fixed</h3>
        <p class="whitespace-pre-wrap text-body">${escapeHtml(item.note)}</p>
        ${item.button ? `<div class="plan-buttons">${drawButtons([item.button], card, options.isBusy)}</div>` : `<p class="text-xs text-faint">Nothing to start here now. The card of the work shows how far it is.</p>`}
      </section>`;
    }
    case "problem":
      return `${drawProblem(item.text)}<div class="plan-buttons mt-3">${drawButtons(item.buttons, null, () => options.isSending)}</div>`;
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
  // Two parts, so that a narrow window breaks the line between them.
  hint: '<span class="inline-block">AI can make mistakes.</span> <span class="inline-block">Use / for commands, @ for files.</span>',
};
export function renderChatShell(draft, shell = LEAD_SHELL) {
  const { label, box, placeholder, hint, ...rest } = shell;
  const area = `<textarea id="chat-input" rows="1" maxlength="${MAX_CHAT_TEXT}" aria-label="${box}" aria-describedby="chat-hint" placeholder="${placeholder}" class="block max-h-52 min-h-11 w-full resize-none bg-transparent px-4 pt-3 pb-2 text-[15px] leading-6 text-bright placeholder:text-faint focus:outline-none">${escapeHtml(draft)}</textarea>`;
  return `
    <div class="relative min-h-0 flex-1">
      <div id="chat-log" role="log" aria-live="off" aria-label="${label}" tabindex="0" class="h-full overflow-y-auto">
        <div id="chat-items" class="mx-auto w-full max-w-[740px] space-y-6 px-5 pt-6 pb-10"></div>
      </div>
      <div class="chat-fade pointer-events-none absolute inset-x-0 bottom-0 h-8" aria-hidden="true"></div>
      <button id="chat-down" type="button" data-action="chat-down" aria-label="Go to the newest message" class="chat-down absolute bottom-3 left-1/2 flex h-8 w-8 -translate-x-1/2 items-center justify-center rounded-[10px] bg-lift text-body shadow-window hover:bg-press"><i data-lucide="arrow-down" class="h-4 w-4"></i></button>
    </div>
    <p id="chat-announce" role="status" aria-live="polite" class="sr-only"></p>
    <div class="shrink-0 px-4 pb-3">
      <div class="mx-auto w-full max-w-[740px]">
        <p id="chat-problem" role="alert" class="mb-2 hidden px-2 text-ui text-rose"></p>
        ${composerHtml({ box: area, ...rest })}
        <p id="chat-hint" class="mt-2 text-center text-xs text-faint">${hint}</p>
      </div>
    </div>`;
}

export function fitInput(input) {
  input.style.height = "auto";
  input.style.height = `${input.scrollHeight}px`;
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
    const focused = el.contains(document.activeElement);
    if (!draw(el, drawItem(item, options))) return;
    hasChanged = true;
    if (isNew && !wasEmpty && item.kind === "lead") reveal(el.querySelector("[data-answer]"));
    // Its button is gone, or switched off while the app is at work: the keyboard stays in the chat.
    const active = document.activeElement;
    if (focused && (!el.contains(active) || active.disabled)) log.focus({ preventScroll: true });
  });
  for (const el of old.values()) el.remove();
  if (options.toEnd || (hasChanged && wasAtEnd)) log.scrollTop = log.scrollHeight;
  document.getElementById("chat-down").classList.toggle("is-shown", !isAtEnd(log));

  const live = document.getElementById("chat-announce");
  const news = announcement(items, options.speaker?.name);
  if (live.textContent !== news) live.textContent = news;

  document.getElementById("chat-stop").classList.toggle("hidden", !options.isAnswering);
  document.getElementById("composer").dataset.sendFor = !options.isAnswering
    ? "now"
    : options.canWait
      ? "later"
      : "nobody";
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
  const isEmpty = input.value.trim() === "" && !hasFiles;
  const { sendFor } = document.getElementById("composer").dataset;
  const send = document.getElementById("chat-send");
  send.disabled = isSending || isUploading || isEmpty;
  // While the Lead answers there is only Stop, until something is written that can wait.
  send.classList.toggle("hidden", sendFor === "nobody" || (sendFor === "later" && isEmpty));
  send.title = sendFor === "later" ? "Send after this answer" : "Send";
}
