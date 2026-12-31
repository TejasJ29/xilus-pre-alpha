// Small pieces that the windows of the page are put together from. Text from the server is escaped in here,
// except for `pre`, which gets HTML that is ready. How they look is in parts.css and windows.css.
import { escapeHtml } from "./design.js";

export const BUTTON = "btn";
export const MAIN_BUTTON = "btn btn-main";
// One thing that can be set: what it is, what it does, and the control.
export const settingRow = (name, text, control) =>
  `<div class="setting"><div class="min-w-0"><div class="setting-name">${escapeHtml(name)}</div><p>${escapeHtml(text)}</p></div>${control}</div>`;
export const heading = (text) => `<h3 class="part-title">${escapeHtml(text)}</h3>`;
export const say = (text) => `<p class="say">${escapeHtml(text)}</p>`;
export const warning = (text) => `<p class="note note-warn">${escapeHtml(text)}</p>`;
export const pre = (text) => `<pre class="code-box">${text}</pre>`;
export const list = (items, more) =>
  `<ul class="files">${items.map((i) => `<li>${escapeHtml(i)}</li>`).join("")}${more > 0 ? `<li>and ${more} more</li>` : ""}</ul>`;

// A part that is closed at first. `hasWarning`: something in it needs a look, so it is open. The window
// remembers what the user opened or closed (keepFolds), and that apart for the two: who closed it when all
// was well has not closed it for a warning that came later.
export const fold = (panel, id, summary, body, hasWarning = false) => `
  <details data-fold="${escapeHtml(foldKey(id, hasWarning))}" ${(panel.folds?.get(foldKey(id, hasWarning)) ?? hasWarning) ? "open" : ""} class="tessera-fold">
    <summary id="fold-${escapeHtml(id)}" class="row fold-head"><i data-lucide="chevron-right" class="tessera-fold-mark"></i><span class="min-w-0">${summary}</span></summary>
    <div class="tessera-fold-body">${body}</div>
  </details>`;

const foldKey = (id, hasWarning) => (hasWarning ? `${id}-warned` : id);

// Drawing a window anew must not close what the user has opened in it.
export function keepFolds(root, panel) {
  panel.folds ??= new Map();
  for (const el of root.querySelectorAll("details[data-fold]")) {
    el.addEventListener("toggle", () => panel.folds.set(el.dataset.fold, el.open));
  }
}

export const PICK = "pick";

// One agent that can be picked. `box`: what the input says of itself, ready HTML.
export const agentPick = ({ name, text, isOff }, box) =>
  `<label class="${PICK}"><input type="radio" ${box} ${isOff ? "disabled" : ""} class="pick-dot" /><span class="min-w-0"><span class="pick-name">${escapeHtml(name)}</span><span class="pick-text ${isOff ? "text-amber" : ""}">${escapeHtml(text)}</span></span></label>`;

const TONES = { good: "text-mint", careful: "text-amber", plain: "text-body" };

// The short questions and answers on top of a review window (review-answers.ts).
export const answersHtml = (answers) =>
  `<dl data-answers class="answers">${answers
    .map(
      ({ question, text, tone }) =>
        `<div class="answer"><dt class="text-soft">${escapeHtml(question)}</dt><dd class="min-w-0 break-words ${TONES[tone]}">${escapeHtml(text)}</dd></div>`,
    )
    .join("")}</dl>`;
