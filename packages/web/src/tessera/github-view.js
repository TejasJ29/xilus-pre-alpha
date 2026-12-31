/* global document, window */
// The project on GitHub: a few lines under the projects in the sidebar, and the window before anything
// is sent. What it says is in github.ts. All text from the server is escaped.
import { escapeHtml } from "./design.js";
import { confirmText, pullRequestText, suggestedName, summaryOf } from "./github.ts";
import { pre, say, warning } from "./panel-parts.js";
import { refusalText } from "./page-logic.ts";

const LABELS = {
  publish: "Put on GitHub",
  send: "Send to GitHub",
  get: "Get newer work",
  pr: "Open pull request",
};
const TITLES = {
  publish: "Put on GitHub",
  send: "Send to GitHub",
  get: "Get newer work from GitHub",
  pr: "Open a pull request",
};

const note = (text, look = "text-faint") => `<p class="px-2 py-1 text-xs ${look}">${escapeHtml(text)}</p>`;
const link = (url, text) =>
  `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" class="link">${escapeHtml(text)}</a>`;

const section = (inside) => `<div class="side-git"><h3 class="side-title">GitHub</h3>${inside}</div>`;

function sectionHtml({ project, isLooking }) {
  if (project === null) {
    return section(note(isLooking ? "Looking on GitHub..." : "Press Look again to see it."));
  }
  const { text, steps, ops } = summaryOf(project);
  return section(`${note(text, "text-soft")}
    ${steps.length > 0 ? `<ol class="side-steps">${steps.map((step) => `<li>${escapeHtml(step)}</li>`).join("")}</ol>` : ""}
    <div class="flex flex-wrap gap-1">
      ${ops.map(({ op, label }) => `<button type="button" data-action="github-open" data-op="${op}" class="btn btn-sm">${escapeHtml(label)}</button>`).join("")}
      ${project.repo ? `<a href="${escapeHtml(project.repo.url)}" target="_blank" rel="noopener noreferrer" class="btn btn-sm btn-quiet">Open on GitHub</a>` : ""}
    </div>`);
}

// What stands in the window. `button` draws one of its foot.
function windowOf(panel, button) {
  const { op, shown, loadProblem, doneUrl } = panel;
  const done = (body, buttons = "") => ({ title: TITLES[op], body, note: "", close: "Close", buttons });
  if (doneUrl !== null) return done(`${say("Done.")}<p class="say">${link(doneUrl, doneUrl)}</p>`);
  if (loadProblem !== null) return done(`<p class="note note-bad">${escapeHtml(loadProblem)}</p>`);
  if (shown === null) return done(say("Looking on GitHub..."));
  const press = button(op, LABELS[op], true);
  if (op === "pr") {
    if (shown.url !== null)
      return done(`${say("This plan has a pull request.")}<p class="say">${link(shown.url, shown.url)}</p>`);
    return done(
      `${pullRequestText(shown).map(say).join("")}${say(shown.title)}${pre(escapeHtml(shown.body))}`,
      press,
    );
  }
  const form =
    op !== "publish"
      ? ""
      : `<label class="block"><span class="part-title">Name</span><input id="github-name" type="text" maxlength="100" value="${escapeHtml(panel.name)}" class="field w-full px-2.5 py-1.5" /></label>
         <label class="mt-3 mb-3 flex items-center gap-2 text-ui text-body"><input id="github-private" type="checkbox" ${panel.isPrivate ? "checked" : ""} /><span>Private</span></label>`;
  const lines = confirmText(op, shown, panel.name, panel.isPrivate);
  const loud = op !== "get" && !(op === "publish" ? panel.isPrivate : shown.repo.isPrivate);
  return done(
    `${form}${lines.map((line, i) => (loud && i === lines.length - 1 ? warning(line) : say(line))).join("")}`,
    press,
  );
}

// `openWindow(panel)` shows it, `redraw` draws the sidebar again, `redrawWindow` the open window.
export function createGithubPart({ api, openWindow, redraw, redrawWindow, current, onChanged }) {
  const state = { project: null, isLooking: false };
  let asked = 0;

  async function look() {
    if (api === null) return;
    const mine = ++asked;
    state.isLooking = true;
    redraw();
    const reply = await api.get("/api/github/project");
    if (mine !== asked) return; // asked again meanwhile
    state.isLooking = false;
    state.project = reply.ok ? reply.data : null;
    redraw();
  }

  const fresh = { loadProblem: null, doneUrl: null };

  async function open(op) {
    await look();
    const shown = state.project;
    if (shown === null) return;
    openWindow({ kind: "github", op, shown, name: suggestedName(shown.project), isPrivate: true, ...fresh });
  }

  async function openPullRequest(planId) {
    openWindow({ kind: "github", op: "pr", planId, shown: null, ...fresh });
    const panel = current();
    const reply = await api.get(`/api/github/plans/${planId}`);
    if (current() !== panel) return; // closed meanwhile
    if (reply.ok) panel.shown = reply.data;
    else panel.loadProblem = refusalText(reply);
    redrawWindow();
  }

  // The body holds exactly what the window showed, so the server can refuse when that changed.
  function request(panel) {
    const { op, shown, planId, name, isPrivate } = panel;
    if (op === "publish") return ["/api/github/publish", { name, isPrivate, commit: shown.commit }];
    const repo = shown.repo.name;
    if (op === "get") return ["/api/github/get", { repo, commit: shown.commit }];
    const body = { repo, isPrivate: shown.repo.isPrivate, commit: shown.commit };
    return [op === "pr" ? `/api/github/plans/${planId}/pull-request` : "/api/github/send", body];
  }

  async function press(panel) {
    panel.isSending = true;
    panel.problem = null;
    redrawWindow();
    // A first upload can take a while.
    const reply = await api.send("POST", ...request(panel), 6 * 60_000);
    panel.isSending = false;
    if (reply.ok) panel.doneUrl = reply.data.url;
    else panel.problem = refusalText(reply);
    if (current() === panel) redrawWindow();
    void look();
    onChanged();
  }

  function attach(panel) {
    if (panel.kind !== "github") return;
    const name = document.getElementById("github-name");
    // Only the sentences change, so the box keeps its cursor.
    name?.addEventListener("input", () => {
      panel.name = name.value;
      redrawWindow();
      const again = document.getElementById("github-name");
      again.focus();
      again.setSelectionRange(name.selectionStart, name.selectionEnd);
    });
    document.getElementById("github-private")?.addEventListener("change", (e) => {
      panel.isPrivate = e.target.checked;
      redrawWindow();
    });
  }

  window.addEventListener("focus", () => state.project !== null && void look());

  return {
    look,
    openPullRequest,
    html: () => sectionHtml(state),
    windowOf,
    press,
    attach,
    forget: () => (state.project = null),
    actions: { "github-open": (el) => void open(el.dataset.op) },
  };
}
