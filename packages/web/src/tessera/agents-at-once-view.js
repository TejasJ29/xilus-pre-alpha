// Draws the setting for how many agents work at the same time. The words are in agents-at-once.ts.
import { agentChoices, agentsText } from "./agents-at-once.ts";
import { escapeHtml } from "./design.js";

export function agentsHtml(view, isPaused) {
  if (view === null) return "";
  const options = agentChoices(view).map(
    ([value, label]) =>
      `<option value="${escapeHtml(value)}" ${value === String(view.setting) ? "selected" : ""}>${escapeHtml(label)}</option>`,
  );
  return `<div class="setting"><div class="min-w-0">
      <label for="agents-at-once" class="setting-name block">Agents at work at once</label>
      <p id="agents-at-once-why" role="status">${escapeHtml(agentsText(view, isPaused))}</p>
    </div>
    <select id="agents-at-once" aria-describedby="agents-at-once-why" class="field shrink-0">${options.join("")}</select>
  </div>`;
}
