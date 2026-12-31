// Draws the menu "AI usage" of the sidebar. The words are in usage.ts.
import { escapeHtml, renderPixelProgressBar } from "./design.js";
import { usageCards, usageSummary } from "./usage.ts";

const TILES = 12;
const isFull = ({ percent, isPaused }) => isPaused || percent === null || percent >= 90;

const meterHtml = (
  meter,
) => `<div class="meter ${isFull(meter) ? "is-full" : ""}" title="${escapeHtml(meter.hint)}">
      <span class="min-w-0 truncate">${escapeHtml(meter.label)}</span>
      ${renderPixelProgressBar(meter.percent ?? 100, TILES)}
      <span class="meter-number">${meter.percent === null ? "limit reached" : `${meter.percent}%`}</span>
    </div>`;

const cardHtml = ({
  name,
  meters,
  tokens,
  note,
}) => `<section aria-label="${escapeHtml(name)}" class="space-y-1.5">
    <h3 class="text-xs font-medium text-body">${escapeHtml(name)}</h3>
    ${meters.map(meterHtml).join("")}
    <p class="text-xs text-faint">${escapeHtml(tokens)} ${escapeHtml(note)}</p>
  </section>`;

// `tools` null: not loaded yet, or not possible (`hasFailed`).
export function usageHtml({ tools, pause, isOpen, hasFailed = false }) {
  const cards = usageCards(tools ?? [], pause);
  const summary = isOpen ? "" : usageSummary(cards);
  const isTight = cards.some(({ meters }) => meters.some(isFull));
  const list =
    cards.length > 0
      ? cards.map(cardHtml).join("")
      : `<p class="text-xs text-faint">${tools !== null ? "Shown once an AI is connected." : hasFailed ? "This could not be loaded. If you just updated the app, start it again." : "Not loaded yet."}</p>`;
  return `<div data-key="usage"><button type="button" data-action="toggle-usage" aria-expanded="${isOpen}" aria-controls="usage-list" title="${escapeHtml(summary)}" class="row"><i data-lucide="activity"></i><span class="shrink-0">AI usage</span><span class="side-aside ${isTight ? "text-amber" : ""}">${escapeHtml(summary)}</span><i data-lucide="chevron-right" class="side-turn"></i></button>
    <div id="usage-list" ${isOpen ? "" : "hidden"} tabindex="0" role="region" aria-label="AI usage" class="side-inside side-usage" title="Each AI tells its numbers only while it works for this app. What you use elsewhere shows up in its limits then too. A run that was stopped is not in the tokens.">${list}</div></div>`;
}
