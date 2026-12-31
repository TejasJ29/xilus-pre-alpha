// The window for taking a merged plan out again. What it says for each state is in undo.ts.
import { escapeHtml } from "./design.js";
import { list, PICK, pre, say, warning } from "./panel-parts.js";
import { undoScreen } from "./undo.ts";

// After the undo: what is still on disk stays named until the user closes the window.
function donePanel({ branch, leftover }) {
  return {
    title: "The plan was undone",
    body: `
      ${say(`This plan was taken out of ${branch}.`)}
      ${leftover.length > 0 ? `<div class="note note-warn"><p>These files should be gone but are still on your computer. A program may be using them. You can delete them yourself.</p>${list(leftover, 0)}</div>` : ""}`,
    note: "",
    close: "Close",
    buttons: "",
  };
}

// `shown`: the state of the undo that this drawing is about. `done`: set once the plan is out.
export function undoPanel({ shown, branch, ticked, done }, button) {
  if (done) return donePanel(done);
  const screen = undoScreen(shown, branch, ticked);
  const text = screen.isDanger ? `<p class="note note-bad">${escapeHtml(screen.text)}</p>` : say(screen.text);
  return {
    title: "Undo this plan",
    body: `
      ${text}
      ${screen.warning ? warning(screen.warning) : ""}
      ${screen.findings ? `<div class="mt-3">${pre(escapeHtml(screen.findings))}</div>` : ""}
      ${screen.tick ? `<div class="picks mt-3"><label class="${PICK}"><input id="undo-tick" type="checkbox" ${screen.tick.isOn ? "checked" : ""} /><span class="pick-name">${escapeHtml(screen.tick.label)}</span></label></div>` : ""}`,
    note: "",
    close: screen.close,
    buttons: screen.buttons.map(({ op, label, main, off }) => button(op, label, main, off)).join(""),
  };
}
