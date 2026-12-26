// Draws the allowance: the bar below the top bar, the two limits in the settings, and the two small
// windows that belong to the bar. The words and rules are in allowance.ts.
import { GO_ON_QUESTION, OFF_MEANS, percentOf, WINDOW_NAMES } from "./allowance.ts";
import { escapeHtml } from "./design.js";

const BAR_BUTTON =
  "shrink-0 rounded-[5px] border border-[#F59E0B]/50 bg-[#18181B] px-3 py-1 text-xs font-medium text-[#FBBF24] hover:border-[#FBBF24] disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6]";

export function barHtml(bar, isContinuing) {
  if (bar === null) return "";
  const button =
    bar.kind === "paused"
      ? `<button type="button" data-action="allowance-go-on" class="${BAR_BUTTON}">Go on anyway</button>`
      : `<button type="button" data-action="allowance-continue" ${isContinuing ? "disabled" : ""} class="${BAR_BUTTON}">Continue</button>`;
  return `<div role="region" aria-label="Claude allowance" class="flex items-center justify-between gap-3 border-b border-[#F59E0B]/30 bg-[#161106] px-4 py-2">
    <p role="status" class="min-w-0 text-xs text-[#FBBF24]">${escapeHtml(bar.text)}</p>${button}</div>`;
}

// The page lost the app (connectionNote in page-logic.ts).
export const lostBarHtml = (text) =>
  text === null
    ? ""
    : `<p role="alert" class="border-b border-[#EF4444]/40 bg-[#1A0A0A] px-4 py-2 text-xs text-[#F87171]">${escapeHtml(text)}</p>`;

// `form`: what is typed, and how the last save went.
export function limitsHtml(form, allowance) {
  if (form === null || allowance === null) {
    return `<p class="text-[11px] text-[#71717A]">The allowance limits are not loaded yet. Close this and open it again.</p>`;
  }
  const rows = WINDOW_NAMES.map(([window, name]) => {
    const { text, off } = form.draft[window];
    const used = percentOf(allowance, window);
    return `<div class="flex items-center justify-between gap-3">
      <label for="limit-${window}" class="text-xs text-[#F4F4F5]">${name} limit <span class="block text-[11px] text-[#71717A]">${used === null ? "no reading yet" : `${escapeHtml(used)}% used`}</span></label>
      <div class="flex items-center gap-2 text-xs text-[#A1A1AA]">
        <input id="limit-${window}" data-window="${window}" inputmode="numeric" maxlength="5" value="${escapeHtml(off ? "" : text)}" ${off ? "disabled" : ""} class="w-16 rounded-[4px] border border-[#27272A] bg-[#111113] px-2 py-1 text-right font-mono text-xs text-[#F4F4F5] disabled:opacity-40" />%
        <label class="flex items-center gap-1"><input id="off-${window}" data-window="${window}" type="checkbox" ${off ? "checked" : ""} class="accent-[#8B5CF6]" />Off</label>
      </div>
    </div>`;
  }).join("");
  return `<div class="space-y-2.5 rounded-[5px] border border-[#1F1F23] bg-[#0A0A0B] px-3 py-2.5">
    <div>
      <div class="text-xs font-medium text-[#F4F4F5]">Pause the agents at</div>
      <div class="text-[11px] text-[#71717A]">A whole number from 10 to 100 percent of your Claude allowance. ${escapeHtml(OFF_MEANS)}</div>
    </div>
    ${rows}
    ${form.problem ? `<p role="alert" class="text-xs text-[#F87171]">${escapeHtml(form.problem)}</p>` : ""}
    <div class="flex justify-end"><button type="button" data-action="save-limits" ${form.isSending ? "disabled" : ""} class="rounded-[5px] border border-[#27272A] bg-[#18181B] px-3 py-1.5 text-xs font-medium text-[#D4D4D8] hover:border-[#8B5CF6]/60 disabled:opacity-50">Save limits</button></div>
  </div>`;
}

export function goOnPanel(_panel, button) {
  return {
    title: "Go on anyway?",
    body: `<p class="mt-4 text-xs leading-relaxed text-[#D4D4D8]">${escapeHtml(GO_ON_QUESTION)}</p>`,
    note: "",
    close: "Keep the pause",
    buttons: button("go-on", "Go on anyway", true),
  };
}

// `result`: continueSummary of the reply, or null until there is one.
export function continuePanel({ result, isSending }) {
  const cannot = (result?.cannot ?? [])
    .map(
      ({ name, reason }) =>
        `<li class="rounded-[5px] border border-[#1F1F23] bg-[#0A0A0B] p-2.5 break-words"><div class="text-[#F4F4F5]">${escapeHtml(name)}</div><div class="mt-1 text-[#FBBF24]">${escapeHtml(reason)}</div></li>`,
    )
    .join("");
  return {
    title: "Continue",
    body: `
      <p class="mt-4 text-xs text-[#D4D4D8]">${escapeHtml(result?.text ?? (isSending ? "Asking the app to go on..." : "Nothing was started from this window."))}</p>
      ${cannot ? `<h3 class="mt-4 mb-1.5 text-xs font-medium text-[#F4F4F5]">These cannot go on</h3><ul class="space-y-1.5 text-xs">${cannot}</ul>` : ""}`,
    note: "",
    close: "Close",
    buttons: "",
  };
}
