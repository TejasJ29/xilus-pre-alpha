// The window "Is this really a secret?". File names are chosen by agents, so they are always escaped.
import { escapeHtml } from "./design.js";
import { notSecretView } from "./not-secret.ts";

export function notSecretPanel({ secrets }, button) {
  const view = notSecretView(secrets);
  const places = view.places
    .map(({ file, line }) => `<li class="break-all">${escapeHtml(file)}, line ${escapeHtml(line)}</li>`)
    .join("");
  return {
    title: "Is this really a secret?",
    body: `
      <p class="mt-4 text-xs leading-relaxed text-[#D4D4D8]">${escapeHtml(view.text)}</p>
      <ul class="mt-3 space-y-0.5 font-mono text-[11px] text-[#A1A1AA]">${places}${view.more ? `<li>${escapeHtml(view.more)}</li>` : ""}</ul>
      ${view.folder ? `<p class="mt-3 text-[11px] break-all text-[#71717A]">Folder: <span class="font-mono text-[#A1A1AA]">${escapeHtml(view.folder)}</span></p>` : ""}
      ${view.tooMany ? `<p class="mt-3 text-xs text-[#FBBF24]">${escapeHtml(view.tooMany)}</p>` : ""}`,
    note: "",
    close: "Close",
    buttons: view.canAllow ? button("not-secret", "It is not a secret") : "",
  };
}
