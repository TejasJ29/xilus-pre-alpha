// The window for taking a merged plan out again. What it says for each state is in undo.ts.
import { escapeHtml } from "./design.js";
import { undoScreen } from "./undo.ts";

const list = (files) =>
  `<ul class="mt-1.5 space-y-0.5 font-mono text-[11px] text-[#A1A1AA]">${files.map((file) => `<li class="break-all">${escapeHtml(file)}</li>`).join("")}</ul>`;

// After the undo: what is still on disk stays named until the user closes the window.
function donePanel({ branch, leftover }) {
  return {
    title: "The plan was undone",
    body: `
      <p class="mt-4 text-xs leading-relaxed text-[#D4D4D8]">This plan was taken out of ${escapeHtml(branch)}.</p>
      ${leftover.length > 0 ? `<p class="mt-3 text-xs leading-relaxed text-[#FBBF24]">These files should be gone but are still on your computer. A program may be using them. You can delete them yourself.</p>${list(leftover)}` : ""}`,
    note: "",
    close: "Close",
    buttons: "",
  };
}

// `shown`: the state of the undo that this drawing is about. `done`: set once the plan is out.
export function undoPanel({ shown, branch, ticked, done }, button) {
  if (done) return donePanel(done);
  const screen = undoScreen(shown, branch, ticked);
  const text = screen.isDanger
    ? `<p class="mt-4 rounded-[4px] border border-[#EF4444]/40 bg-[#EF4444]/10 px-3 py-2 text-xs leading-relaxed text-[#FCA5A5]">${escapeHtml(screen.text)}</p>`
    : `<p class="mt-4 text-xs leading-relaxed text-[#D4D4D8]">${escapeHtml(screen.text)}</p>`;
  return {
    title: "Undo this plan",
    body: `
      ${text}
      ${screen.warning ? `<p class="mt-3 text-xs leading-relaxed break-words text-[#FBBF24]">${escapeHtml(screen.warning)}</p>` : ""}
      ${screen.findings ? `<pre class="mt-3 overflow-x-auto rounded-[5px] border border-[#1F1F23] bg-[#0A0A0B] p-3 font-mono text-[11px] leading-relaxed text-[#A1A1AA]">${escapeHtml(screen.findings)}</pre>` : ""}
      ${screen.tick ? `<label class="mt-4 flex items-center gap-2 text-xs text-[#F4F4F5]"><input id="undo-tick" type="checkbox" class="accent-[#8B5CF6]" ${screen.tick.isOn ? "checked" : ""} />${escapeHtml(screen.tick.label)}</label>` : ""}`,
    note: "",
    close: screen.close,
    buttons: screen.buttons.map(({ op, label, main, off }) => button(op, label, main, off)).join(""),
  };
}
