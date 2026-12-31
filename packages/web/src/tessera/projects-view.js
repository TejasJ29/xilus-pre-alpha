// The list of projects in the sidebar: choose one, or download one from GitHub. What it says is in
// projects.ts. Names come from folders and from GitHub, so all text is escaped.
/* global setTimeout, clearTimeout */
import { escapeHtml } from "./design.js";
import { refusalText } from "./page-logic.ts";
import { githubNote, githubRows, localRows, problemNote, SEARCH_FROM } from "./projects.ts";

const hintHtml = (hint) =>
  hint ? `<span class="shrink-0 text-xs text-faint">${escapeHtml(hint)}</span>` : "";

const localHtml = ({ id, name, hint, isCurrent, isLocked }, isBusy) =>
  `<li><button type="button" data-action="project-choose" data-id="${escapeHtml(id)}" ${isCurrent ? 'aria-current="true"' : ""} ${isLocked || isBusy ? "disabled" : ""} title="${isLocked ? "The app cannot work on itself while it runs" : isCurrent ? "New chats work on this project" : "Work on this project"}" class="row">
    <span class="min-w-0 flex-1 truncate">${escapeHtml(name)}</span>
    ${isCurrent ? '<i data-lucide="check"></i><span class="sr-only">In use</span>' : hintHtml(hint)}
  </button></li>`;

const githubHtml = ({ id, name, hint, isPrivate, isBusy }, isWaiting) =>
  `<li class="side-github">
    <span class="min-w-0 flex-1 truncate" title="${escapeHtml(id)}${isPrivate ? " (private)" : ""}">${escapeHtml(name)}</span>
    ${hintHtml(hint)}
    <button type="button" data-action="project-download" data-id="${escapeHtml(id)}" aria-label="${escapeHtml(`Download ${id}`)}" ${isWaiting ? "disabled" : ""} class="btn btn-sm btn-quiet">${isBusy ? "Downloading..." : "Download"}</button>
  </li>`;

const noteHtml = (text, look) => `<p class="px-2 py-1 text-xs ${look}">${escapeHtml(text)}</p>`;

// Closed it is one line: the project new chats are about, and a sign if something is wrong.
// `more`: ready HTML for under the list, only when it is open.
export function projectsHtml(
  { view, github, search, problem, isLooking, choosing, isOpen },
  fallbackName,
  more = "",
) {
  if (view === null) {
    return `<div data-key="projects"><div class="row"><i data-lucide="folder-git-2"></i>${escapeHtml(fallbackName)}</div>${problem ? noteHtml(problem, "text-rose-pale") : ""}</div>`;
  }
  const local = localRows(view, search);
  const others = github === null ? [] : githubRows(github, view, search);
  const all = view.repos.length + (github?.repos.length ?? 0);
  const current = view.repos.find(({ id }) => id === view.current);
  const wrong = problem ?? view.downloadProblem;
  const notReady = current ? problemNote(current.name, view.problem) : null;
  // How to connect GitHub is said by the part below, where there is one.
  const isSaidBelow = more !== "" && github?.state !== "no_answer";
  const note = isSaidBelow ? null : githubNote(github);
  const isWaiting = view.downloading !== null;
  const nothing = search !== "" && local.length === 0 && others.length === 0;
  const says = wrong ?? notReady;
  const now = isWaiting ? "Downloading..." : (current?.name ?? "None chosen");
  const title = `<button type="button" data-action="projects-toggle" aria-expanded="${isOpen}" aria-controls="projects-body" title="${escapeHtml(says ?? "The project new chats work on")}" class="row"><i data-lucide="folder-git-2"></i><span class="min-w-0 flex-1 truncate"><span class="sr-only">Projects: </span>${escapeHtml(now)}</span>${says && !isOpen ? '<i data-lucide="alert-triangle" class="side-warn"></i><span class="sr-only">Needs a look.</span>' : ""}<i data-lucide="chevron-right" class="side-turn"></i></button>`;
  if (!isOpen) return `<div data-key="projects">${title}<div id="projects-body" hidden></div></div>`;
  return `<div data-key="projects">${title}
    <div id="projects-body" class="side-inside side-projects">
      ${all >= SEARCH_FROM ? `<input id="project-search" type="search" value="${escapeHtml(search)}" placeholder="Search projects" aria-label="Search projects" class="field mb-1 w-full px-2 py-1 text-ui placeholder:text-faint" />` : ""}
      ${wrong ? `<div role="alert" class="shrink-0">${noteHtml(wrong, "text-rose-pale")}</div>` : ""}
      <div id="project-list" class="min-h-0 overflow-y-auto">
        ${notReady ? noteHtml(notReady, "text-amber") : ""}
        ${local.length > 0 ? `<ul aria-label="On this computer">${local.map((row) => localHtml(row, choosing !== null)).join("")}</ul>` : ""}
        ${others.length > 0 ? `<h3 class="side-title">On GitHub, not on this computer</h3><ul aria-label="On GitHub">${others.map((row) => githubHtml(row, isWaiting)).join("")}</ul>` : ""}
        ${note ? noteHtml(note, "text-faint") : ""}
        ${nothing ? noteHtml("No project has that name.", "text-faint") : ""}
      </div>
      ${more}
      <button type="button" data-action="projects-look" ${isLooking ? "disabled" : ""} class="btn btn-sm btn-quiet self-start">${isLooking ? "Looking..." : "Look again"}</button>
    </div></div>`;
}

const LOOK_AGAIN_MS = 1500;

// `redraw` draws the sidebar again. `onChosen` gets the name of the project new chats are about from now on.
// `onLook`: the list was opened, or Look again was pressed.
export function createProjectList({ api, redraw, onChosen, onLook = () => {} }) {
  const state = {
    view: null,
    github: null, // null: not known yet
    search: "",
    problem: null,
    isLooking: false,
    isOpen: false, // only a press opens it, so that the chats have the room
    choosing: null, // the id of the one whose press is on its way
  };
  let timer;

  const nameOf = ({ repos, current }) => repos.find(({ id }) => id === current)?.name;

  function take(view) {
    const before = state.view;
    state.view = view;
    if (before !== null && before.current !== view.current) onChosen(nameOf(view));
    clearTimeout(timer);
    // The end of a download is no event.
    if (view.downloading !== null) timer = setTimeout(() => void refresh(), LOOK_AGAIN_MS);
    // What was downloaded is on this computer now.
    else if (before?.downloading) void loadGithub();
  }

  async function refresh() {
    if (api === null) return;
    const reply = await api.get("/api/projects");
    if (reply.ok) take(reply.data);
    else if (state.view?.downloading) timer = setTimeout(() => void refresh(), LOOK_AGAIN_MS);
    redraw();
  }

  async function loadGithub() {
    const reply = await api.get("/api/projects/github");
    state.github = reply.ok ? reply.data : { state: "no_answer", repos: [] };
    redraw();
  }

  async function look() {
    if (api === null || state.isLooking) return;
    state.isLooking = true;
    state.problem = null;
    redraw();
    await Promise.all([refresh(), loadGithub()]);
    state.isLooking = false;
    redraw();
  }

  async function send(method, path, body) {
    state.problem = null;
    const reply = await api.send(method, path, body);
    if (reply.ok) take(reply.data);
    else state.problem = refusalText(reply);
  }

  async function choose(id) {
    if (state.choosing !== null || id === state.view?.current) return;
    state.choosing = id;
    await send("PUT", "/api/projects/current", { id });
    state.choosing = null;
    redraw();
  }

  async function download(name) {
    if (state.view?.downloading) return;
    await send("POST", "/api/projects/downloads", { name });
    redraw();
  }

  return {
    look,
    html: (fallbackName, more) => projectsHtml(state, fallbackName, more),
    actions: {
      "projects-toggle": () => {
        state.isOpen = !state.isOpen;
        if (!state.isOpen) state.search = "";
        else onLook();
        redraw();
      },
      "projects-look": () => {
        onLook();
        void look();
      },
      "project-choose": (el) => void choose(el.dataset.id),
      "project-download": (el) => void download(el.dataset.id),
    },
    search(text) {
      state.search = text;
      redraw();
    },
  };
}
