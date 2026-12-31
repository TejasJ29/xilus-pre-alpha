// Draws the allowance: the bar below the top bar, the two limits in the settings, and the two small
// windows that belong to the bar. The words and rules are in allowance.ts.
import { GO_ON_QUESTION, OFF_MEANS, percentOf, WINDOW_NAMES } from "./allowance.ts";
import { escapeHtml } from "./design.js";

export function barHtml(bar, isContinuing) {
  if (bar === null) return "";
  const button =
    bar.kind === "paused"
      ? `<button type="button" data-action="allowance-go-on" class="btn btn-sm">Go on anyway</button>`
      : `<button type="button" data-action="allowance-continue" ${isContinuing ? "disabled" : ""} class="btn btn-sm">Continue</button>`;
  return `<div role="region" aria-label="Claude allowance" class="bar">
    <p role="status" class="min-w-0 text-amber">${escapeHtml(bar.text)}</p>${button}</div>`;
}

// The page lost the app (connectionNote in page-logic.ts).
export const lostBarHtml = (text) =>
  text === null ? "" : `<p role="alert" class="bar text-rose">${escapeHtml(text)}</p>`;

// `form`: what is typed, and how the last save went.
export function limitsHtml(form, allowance) {
  if (form === null || allowance === null) {
    return `<p class="text-xs text-faint">The allowance limits are not loaded yet. Close this and open it again.</p>`;
  }
  const rows = WINDOW_NAMES.map(([window, name]) => {
    const { text, off } = form.draft[window];
    const used = percentOf(allowance, window);
    return `<div class="flex items-center justify-between gap-3">
      <label for="limit-${window}" class="text-ui text-body">${name} limit <span class="text-faint">${used === null ? "no reading yet" : `${escapeHtml(used)}% used`}</span></label>
      <div class="flex items-center gap-2 text-ui text-soft">
        <input id="limit-${window}" data-window="${window}" inputmode="numeric" maxlength="5" value="${escapeHtml(off ? "" : text)}" ${off ? "disabled" : ""} class="field w-14 px-2 py-1 text-right tabular-nums disabled:opacity-40" />%
        <label class="ml-2 flex items-center gap-1.5"><input id="off-${window}" data-window="${window}" type="checkbox" ${off ? "checked" : ""} class="accent-iris" />Off</label>
      </div>
    </div>`;
  }).join("");
  return `<div class="setting setting-tall">
    <div class="setting-name">Pause the agents at</div>
    <p>A whole number from 10 to 100 percent of your Claude allowance. ${escapeHtml(OFF_MEANS)}</p>
    <div class="mt-3 space-y-2">${rows}</div>
    ${form.problem ? `<p role="alert" class="mt-2 text-rose!">${escapeHtml(form.problem)}</p>` : ""}
    <div class="mt-3 flex justify-end"><button type="button" data-action="save-limits" ${form.isSending ? "disabled" : ""} class="btn btn-sm">Save limits</button></div>
  </div>`;
}

export function goOnPanel(_panel, button) {
  return {
    title: "Go on anyway?",
    body: `<p class="mt-4 text-ui leading-relaxed text-body">${escapeHtml(GO_ON_QUESTION)}</p>`,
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
        `<li class="py-2.5 break-words"><div class="text-bright">${escapeHtml(name)}</div><div class="mt-1 text-soft">${escapeHtml(reason)}</div></li>`,
    )
    .join("");
  return {
    title: "Continue",
    body: `
      <p class="mt-4 text-ui text-body">${escapeHtml(result?.text ?? (isSending ? "Asking the app to go on..." : "Nothing was started from this window."))}</p>
      ${cannot ? `<h3 class="mt-4 mb-1 text-ui font-medium text-amber">These cannot go on</h3><ul class="rows text-ui">${cannot}</ul>` : ""}`,
    note: "",
    close: "Close",
    buttons: "",
  };
}
