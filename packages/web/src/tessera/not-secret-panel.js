// The window "Is this really a secret?". File names are chosen by agents, so they are always escaped.
import { escapeHtml } from "./design.js";
import { say, warning } from "./panel-parts.js";
import { notSecretView } from "./not-secret.ts";

export function notSecretPanel({ secrets }, button) {
  const view = notSecretView(secrets);
  const places = view.places
    .map(({ file, line }) => `<li>${escapeHtml(file)}, line ${escapeHtml(line)}</li>`)
    .join("");
  // First what to look at and where, and right above the button what pressing it means.
  const [look, ...meaning] = view.text.split(/ (?=If you say )/);
  return {
    title: "Is this really a secret?",
    body: `
      ${say(look)}
      <ul class="files mt-3 text-bright!">${places}${view.more ? `<li>${escapeHtml(view.more)}</li>` : ""}</ul>
      ${view.folder ? `<p class="small-print break-all">Folder: <span class="font-mono">${escapeHtml(view.folder)}</span></p>` : ""}
      ${view.tooMany ? warning(view.tooMany) : ""}
      ${meaning.map(say).join("")}`,
    note: "",
    close: "Close",
    buttons: view.canAllow ? button("not-secret", "It is not a secret") : "",
  };
}
