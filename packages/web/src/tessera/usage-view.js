// Draws the menu "AI usage" of the sidebar. The words are in usage.ts.
import { escapeHtml, renderPixelProgressBar } from "./design.js";
import { usageCards, usageSummary } from "./usage.ts";

const meterHtml = ({ label, percent, hint, isPaused }) => `<div class="space-y-1" title="${escapeHtml(hint)}">
      <div class="flex items-center justify-between gap-2 text-[11px]">
        <span class="min-w-0 truncate text-[#A1A1AA]">${escapeHtml(label)}</span>
        <span class="shrink-0 font-mono text-[10px] text-[#A1A1AA]">${percent === null ? "limit reached" : `${percent}%`}</span>
      </div>
      ${renderPixelProgressBar(percent ?? 100, 10, isPaused || percent === null || percent >= 90 ? "amber" : "purple", false)}
    </div>`;

const cardHtml = ({
  name,
  meters,
  tokens,
  note,
}) => `<section aria-label="${escapeHtml(name)}" class="space-y-1.5">
    <h3 class="text-xs font-medium text-[#F4F4F5]">${escapeHtml(name)}</h3>
    ${meters.map(meterHtml).join("")}
    <p class="text-[11px] leading-snug text-[#8A8A93]">${escapeHtml(tokens)} ${escapeHtml(note)}</p>
  </section>`;

// `tools` null: not loaded yet, or not possible (`hasFailed`).
export function usageHtml({ tools, pause, isOpen, hasFailed = false }) {
  const cards = usageCards(tools ?? [], pause);
  const summary = isOpen ? "" : usageSummary(cards);
  const list =
    cards.length > 0
      ? cards.map(cardHtml).join("")
      : `<p class="text-[11px] text-[#8A8A93]">${tools !== null ? "Shown once an AI is connected." : hasFailed ? "This could not be loaded. If you just updated the app, start it again." : "Not loaded yet."}</p>`;
  return `<button type="button" data-action="toggle-usage" aria-expanded="${isOpen}" aria-controls="usage-list" title="${escapeHtml(summary)}" class="flex w-full items-center justify-between gap-2 rounded-[4px] py-1 text-left hover:text-[#F4F4F5] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6]">
      <span class="shrink-0 font-pixel text-[9px] uppercase tracking-widest text-[#A1A1AA]">AI usage</span>
      <span class="flex min-w-0 items-center gap-1.5 text-[#A1A1AA]"><span class="truncate font-mono text-[10px]">${escapeHtml(summary)}</span><i data-lucide="${isOpen ? "chevron-down" : "chevron-right"}" class="h-3.5 w-3.5 shrink-0"></i></span>
    </button>
    <div id="usage-list" ${isOpen ? "" : "hidden"} tabindex="0" role="region" aria-label="AI usage" data-style="max-height:min(14rem,22vh)" class="mt-1.5 space-y-3 overflow-y-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6]" title="Each AI tells its numbers only while it works for this app. What you use elsewhere shows up in its limits then too. A run that was stopped is not in the tokens.">${list}</div>`;
}
