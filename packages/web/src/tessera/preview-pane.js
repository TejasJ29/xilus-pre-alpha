// The panel beside the chat that shows the finished work, like a small browser. The page in the frame was
// written by an agent: it has its own address and a sandbox, so it cannot reach this page.
import { escapeHtml } from "./design.js";
import { floatHandles } from "./windows.js";

// The same as SANDBOX in core/src/preview/preview-server.ts, which explains it.
const SANDBOX = "allow-scripts allow-same-origin allow-forms";
const BUTTON = "btn btn-sm btn-quiet";

function middle({ status, reason }) {
  // White, and the same scheme in both looks: a browser may hand it on to the page inside, and what the user has
  // built must not change with the look of Tessera.
  if (status === "open")
    return `<iframe id="preview-frame" title="Preview of the result" class="min-h-0 w-full flex-1 border-0 bg-white scheme-dark"></iframe>`;
  const text = status === "opening" ? "Opening the preview…" : reason;
  return `<div class="flex min-h-0 flex-1 items-center justify-center p-8"><p role="status" class="max-w-sm text-center leading-relaxed text-soft">${escapeHtml(text)}</p></div>`;
}

// `preview`: null or {status: "opening" | "open" | "problem", url, note, reason, opened}. Drawn again only
// when it changed: a frame that is made anew starts its page from the beginning.
export function drawPreview(mount, preview) {
  const key = JSON.stringify(preview);
  if (mount.dataset.key === key) return;
  mount.dataset.key = key;
  if (preview === null) return mount.replaceChildren();
  const isOpen = preview.status === "open";
  mount.innerHTML = `
    <div data-drag="move:preview" class="preview-head">
      <div class="min-w-0">
        <h2>Preview</h2>
        <p class="truncate">Try it out. Nothing you do here changes your project.</p>
      </div>
      <div class="flex flex-wrap items-center gap-0.5">
        ${preview.status === "opening" ? "" : `<button type="button" data-action="open-preview" data-id="${escapeHtml(preview.planId)}" class="${BUTTON}">Reload</button>`}
        ${isOpen ? `<a id="preview-link" target="_blank" rel="noopener noreferrer" class="${BUTTON}">Open in a new tab</a>` : ""}
        <button type="button" data-action="toggle-float" data-name="preview" class="${BUTTON}">Pop out / dock</button>
        <button type="button" data-action="close-preview" class="${BUTTON}">Close</button>
      </div>
    </div>
    ${preview.note ? `<p class="note note-warn mx-2.5 mt-0! mb-2.5">${escapeHtml(preview.note)}</p>` : ""}
    ${middle(preview)}${floatHandles("preview")}`;
  if (!isOpen) return;
  const frame = mount.querySelector("#preview-frame");
  frame.setAttribute("sandbox", SANDBOX);
  frame.referrerPolicy = "no-referrer";
  frame.src = preview.url;
  mount.querySelector("#preview-link").href = preview.url;
}
