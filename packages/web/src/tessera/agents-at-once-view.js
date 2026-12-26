// Draws the setting for how many agents work at the same time. The words are in agents-at-once.ts.
import { agentChoices, agentsText } from "./agents-at-once.ts";
import { escapeHtml } from "./design.js";

export function agentsHtml(view, isPaused) {
  if (view === null) return "";
  const options = agentChoices(view).map(
    ([value, label]) =>
      `<option value="${escapeHtml(value)}" ${value === String(view.setting) ? "selected" : ""}>${escapeHtml(label)}</option>`,
  );
  return `<div class="flex items-center justify-between gap-3 rounded-[5px] border border-[#1F1F23] bg-[#0A0A0B] px-3 py-2.5">
    <div>
      <label for="agents-at-once" class="block text-xs font-medium text-[#F4F4F5]">Agents at work at once</label>
      <p id="agents-at-once-why" role="status" class="text-[11px] text-[#A1A1AA]">${escapeHtml(agentsText(view, isPaused))}</p>
    </div>
    <select id="agents-at-once" aria-describedby="agents-at-once-why" class="shrink-0 rounded-[4px] border border-[#27272A] bg-[#111113] px-2 py-1 text-xs text-[#F4F4F5] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6]">${options.join("")}</select>
  </div>`;
}
