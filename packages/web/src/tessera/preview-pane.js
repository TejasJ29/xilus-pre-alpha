// The panel beside the chat that shows the finished work, like a small browser. The page in the frame was
// written by an agent: it has its own address and a sandbox, so it cannot reach this page.
import { escapeHtml } from "./design.js";
import { floatHandles } from "./windows.js";

// The same as SANDBOX in core/src/preview/preview-server.ts, which explains it.
const SANDBOX = "allow-scripts allow-same-origin allow-forms";
const BUTTON =
  "inline-flex items-center gap-1.5 rounded-[5px] border border-[#27272A] bg-[#18181B] px-2.5 py-1.5 text-xs font-medium text-[#D4D4D8] hover:border-[#8B5CF6]/60 hover:text-[#F4F4F5] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6]";

function middle({ status, reason }) {
  if (status === "open")
    return `<iframe id="preview-frame" title="Preview of the result" class="min-h-0 w-full flex-1 border-0 bg-white"></iframe>`;
  const text = status === "opening" ? "Opening the preview…" : reason;
  return `<div class="flex min-h-0 flex-1 items-center justify-center p-8"><p role="status" class="max-w-sm text-center text-sm text-[#A1A1AA]">${escapeHtml(text)}</p></div>`;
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
    <div data-drag="move:preview" class="flex items-center justify-between gap-3 border-b border-[#1F1F23] bg-[#0A0A0B] px-4 py-2.5">
      <div class="min-w-0">
        <h2 class="text-sm font-medium text-[#F4F4F5]">Preview</h2>
        <p class="truncate text-xs text-[#A1A1AA]">Try it out. Nothing you do here changes your project.</p>
      </div>
      <div class="flex shrink-0 items-center gap-2">
        ${preview.status === "opening" ? "" : `<button type="button" data-action="open-preview" data-id="${escapeHtml(preview.planId)}" class="${BUTTON}">Reload</button>`}
        ${isOpen ? `<a id="preview-link" target="_blank" rel="noopener noreferrer" class="${BUTTON}">Open in a new tab</a>` : ""}
        <button type="button" data-action="toggle-float" data-name="preview" class="${BUTTON}">Pop out / dock</button>
        <button type="button" data-action="close-preview" class="${BUTTON}">Close</button>
      </div>
    </div>
    ${preview.note ? `<p class="border-b border-[#F59E0B]/30 bg-[#F59E0B]/10 px-4 py-2 text-xs text-[#FCD34D]">${escapeHtml(preview.note)}</p>` : ""}
    ${middle(preview)}${floatHandles("preview")}`;
  if (!isOpen) return;
  const frame = mount.querySelector("#preview-frame");
  frame.setAttribute("sandbox", SANDBOX);
  frame.referrerPolicy = "no-referrer";
  frame.src = preview.url;
  mount.querySelector("#preview-link").href = preview.url;
}
