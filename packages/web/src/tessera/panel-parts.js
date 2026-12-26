// Small pieces that the windows of the page are put together from. Text from the server is escaped in here,
// except for `pre`, which gets HTML that is ready.
import { escapeHtml } from "./design.js";

export const BUTTON =
  "rounded-[5px] border border-[#27272A] bg-[#18181B] px-3 py-1.5 text-xs font-medium text-[#A1A1AA] hover:text-[#F4F4F5] disabled:opacity-50";
export const MAIN_BUTTON =
  "rounded-[5px] bg-[#8B5CF6] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#A78BFA] disabled:opacity-50";
export const heading = (text) =>
  `<h3 class="mt-4 mb-1.5 text-xs font-medium text-[#F4F4F5]">${escapeHtml(text)}</h3>`;
export const warning = (text) =>
  `<p class="mt-3 rounded-[4px] border border-[#F59E0B]/30 bg-[#F59E0B]/10 px-3 py-2 text-xs text-[#FBBF24]">${escapeHtml(text)}</p>`;
export const pre = (text) =>
  `<pre class="overflow-x-auto rounded-[5px] border border-[#1F1F23] bg-[#0A0A0B] p-3 font-mono text-[11px] leading-relaxed text-[#A1A1AA]">${text}</pre>`;
export const list = (items, more) =>
  `<ul class="space-y-0.5 font-mono text-[11px] text-[#A1A1AA]">${items.map((i) => `<li class="break-all">${escapeHtml(i)}</li>`).join("")}${more > 0 ? `<li>and ${more} more</li>` : ""}</ul>`;

// A part that is closed at first. `hasWarning`: something in it needs a look, so it is open. The window
// remembers what the user opened or closed (keepFolds), and that apart for the two: who closed it when all
// was well has not closed it for a warning that came later.
export const fold = (panel, id, summary, body, hasWarning = false) => `
  <details data-fold="${escapeHtml(foldKey(id, hasWarning))}" ${(panel.folds?.get(foldKey(id, hasWarning)) ?? hasWarning) ? "open" : ""} class="tessera-fold mt-3 rounded-[5px] border border-[#1F1F23] bg-[#0A0A0B]">
    <summary id="fold-${escapeHtml(id)}" class="flex cursor-pointer items-center gap-2 rounded-[5px] px-3 py-2 text-xs font-medium text-[#D4D4D8] hover:text-[#F4F4F5] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6]"><i data-lucide="chevron-right" class="tessera-fold-mark h-3.5 w-3.5 shrink-0 text-[#71717A]"></i><span class="min-w-0">${summary}</span></summary>
    <div class="px-3 pb-3">${body}</div>
  </details>`;

const foldKey = (id, hasWarning) => (hasWarning ? `${id}-warned` : id);

// Drawing a window anew must not close what the user has opened in it.
export function keepFolds(root, panel) {
  panel.folds ??= new Map();
  for (const el of root.querySelectorAll("details[data-fold]")) {
    el.addEventListener("toggle", () => panel.folds.set(el.dataset.fold, el.open));
  }
}

export const PICK =
  "flex cursor-pointer items-start gap-2.5 rounded-[5px] border border-[#1F1F23] bg-[#0A0A0B] px-3 py-2 text-xs hover:border-[#2E2E35] has-checked:border-[#8B5CF6]/60";

// One agent that can be picked. `box`: what the input says of itself, ready HTML.
export const agentPick = ({ name, text, isOff }, box) =>
  `<label class="${PICK}"><input type="radio" ${box} ${isOff ? "disabled" : ""} class="mt-0.5 shrink-0 accent-[#8B5CF6]" /><span class="min-w-0"><span class="font-medium text-[#F4F4F5]">${escapeHtml(name)}</span><span class="mt-0.5 block text-[11px] leading-relaxed ${isOff ? "text-[#FBBF24]" : "text-[#A1A1AA]"}">${escapeHtml(text)}</span></span></label>`;

const TONES = { good: "text-[#4ADE80]", careful: "text-[#FBBF24]", plain: "text-[#E4E4E7]" };

// The short questions and answers on top of a review window (review-answers.ts).
export const answersHtml = (answers) =>
  `<dl data-answers class="mt-4 divide-y divide-[#1F1F23] rounded-[5px] border border-[#27272A] bg-[#0A0A0B]">${answers
    .map(
      ({ question, text, tone }) =>
        `<div class="grid gap-x-4 gap-y-0.5 px-3.5 py-2.5 sm:grid-cols-[170px_1fr]"><dt class="text-xs leading-relaxed text-[#A1A1AA]">${escapeHtml(question)}</dt><dd class="min-w-0 text-[13px] leading-relaxed break-words ${TONES[tone]}">${escapeHtml(text)}</dd></div>`,
    )
    .join("")}</dl>`;
