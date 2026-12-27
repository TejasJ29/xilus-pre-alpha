// The list of projects in the sidebar: choose one, or download one from GitHub. What it says is in
// projects.ts. Names come from folders and from GitHub, so all text is escaped.
/* global setTimeout, clearTimeout */
import { escapeHtml } from "./design.js";
import { refusalText } from "./page-logic.ts";
import { githubNote, githubRows, localRows, problemNote, SEARCH_FROM } from "./projects.ts";

const RING =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#8B5CF6]";
const ROW = "flex w-full items-center gap-2 rounded-[4px] px-2 py-1.5 text-left";
const hintHtml = (hint) =>
  hint ? `<span class="shrink-0 text-[10px] text-[#A1A1AA]">${escapeHtml(hint)}</span>` : "";

const localHtml = ({ id, name, hint, isCurrent, isLocked }, isBusy) =>
  `<li><button type="button" data-action="project-choose" data-id="${escapeHtml(id)}" ${isCurrent ? 'aria-current="true"' : ""} ${isLocked || isBusy ? "disabled" : ""} title="${isLocked ? "The app cannot work on itself while it runs" : isCurrent ? "New chats work on this project" : "Work on this project"}" class="${ROW} ${RING} disabled:cursor-not-allowed ${isCurrent ? "bg-[#8B5CF6]/12 text-[#F4F4F5]" : `text-[#A1A1AA] ${isLocked ? "opacity-60" : "hover:bg-[#111113] hover:text-[#F4F4F5]"}`}">
    <i data-lucide="folder-git-2" class="h-3.5 w-3.5 shrink-0 ${isCurrent ? "text-[#A78BFA]" : "text-[#71717A]"}"></i>
    <span class="min-w-0 flex-1 truncate font-mono text-[12px]">${escapeHtml(name)}</span>
    ${isCurrent ? '<span class="shrink-0 text-[10px] text-[#A78BFA]">In use</span>' : hintHtml(hint)}
  </button></li>`;

const githubHtml = ({ id, name, hint, isPrivate, isBusy }, isWaiting) =>
  `<li class="${ROW} text-[#A1A1AA]">
    <span class="min-w-0 flex-1 truncate font-mono text-[12px]" title="${escapeHtml(id)}${isPrivate ? " (private)" : ""}">${escapeHtml(name)}</span>
    ${hintHtml(hint)}
    <button type="button" data-action="project-download" data-id="${escapeHtml(id)}" aria-label="${escapeHtml(`Download ${id}`)}" ${isWaiting ? "disabled" : ""} class="shrink-0 rounded-[4px] border border-[#27272A] px-1.5 py-0.5 text-[10px] text-[#D4D4D8] hover:border-[#8B5CF6]/60 disabled:cursor-not-allowed ${isBusy ? "" : "disabled:opacity-40"} ${RING}">${isBusy ? "Downloading..." : "Download"}</button>
  </li>`;

const noteHtml = (text, look) =>
  `<p class="px-2 py-1 text-[11px] leading-snug ${look}">${escapeHtml(text)}</p>`;

// Closed it is one line: the project new chats are about, and a sign if something is wrong.
export function projectsHtml({ view, github, search, problem, isLooking, choosing, isOpen }, fallbackName) {
  if (view === null) {
    return `<div class="px-2 py-1.5 font-mono text-[12px] text-[#F4F4F5]">${escapeHtml(fallbackName)}</div>${problem ? noteHtml(problem, "text-[#FCA5A5]") : ""}`;
  }
  const local = localRows(view, search);
  const others = github === null ? [] : githubRows(github, view, search);
  const all = view.repos.length + (github?.repos.length ?? 0);
  const current = view.repos.find(({ id }) => id === view.current);
  const wrong = problem ?? view.downloadProblem;
  const notReady = current ? problemNote(current.name, view.problem) : null;
  const note = githubNote(github);
  const isWaiting = view.downloading !== null;
  const nothing = search !== "" && local.length === 0 && others.length === 0;
  const says = wrong ?? notReady;
  const now = isWaiting ? "Downloading..." : (current?.name ?? "None chosen");
  const title = `<button type="button" data-action="projects-toggle" aria-expanded="${isOpen}" aria-controls="projects-body" title="${escapeHtml(says ?? "")}" class="flex w-full shrink-0 items-center justify-between gap-2 rounded-[4px] py-1 text-left hover:text-[#F4F4F5] ${RING}">
      <span class="shrink-0 font-pixel text-[9px] uppercase tracking-widest text-[#A1A1AA]">Projects</span>
      <span class="flex min-w-0 items-center gap-1.5 text-[#A1A1AA]">${says && !isOpen ? '<i data-lucide="alert-triangle" class="h-3 w-3 shrink-0 text-[#FBBF24]"></i><span class="sr-only">Needs a look.</span>' : ""}<span class="truncate font-mono text-[11px]">${isOpen ? "" : escapeHtml(now)}</span><i data-lucide="${isOpen ? "chevron-down" : "chevron-right"}" class="h-3.5 w-3.5 shrink-0"></i></span>
    </button>`;
  if (!isOpen) return `${title}<div id="projects-body" hidden></div>`;
  return `${title}
    <div id="projects-body" class="flex min-h-0 flex-col">
      <div class="mb-1 flex shrink-0 items-center gap-1.5">
        ${all >= SEARCH_FROM ? `<input id="project-search" type="search" value="${escapeHtml(search)}" placeholder="Search projects" aria-label="Search projects" class="min-w-0 flex-1 rounded-[4px] border border-[#1F1F23] bg-[#0A0A0B] px-2 py-1 text-xs text-[#F4F4F5] placeholder-[#71717A] ${RING}" />` : ""}
        <button type="button" data-action="projects-look" ${isLooking ? "disabled" : ""} class="ml-auto shrink-0 rounded-[4px] px-1.5 py-0.5 text-[11px] text-[#A78BFA] hover:bg-[#111113] disabled:opacity-60 ${RING}">${isLooking ? "Looking..." : "Look again"}</button>
      </div>
      ${wrong ? `<div role="alert" class="shrink-0">${noteHtml(wrong, "text-[#FCA5A5]")}</div>` : ""}
      <div id="project-list" class="min-h-0 overflow-y-auto">
        ${notReady ? noteHtml(notReady, "text-[#FBBF24]") : ""}
        ${local.length > 0 ? `<ul aria-label="On this computer">${local.map((row) => localHtml(row, choosing !== null)).join("")}</ul>` : ""}
        ${others.length > 0 ? `<h3 class="px-2 pt-2 pb-1 text-[10px] text-[#A1A1AA]">On GitHub, not on this computer</h3><ul aria-label="On GitHub">${others.map((row) => githubHtml(row, isWaiting)).join("")}</ul>` : ""}
        ${note ? noteHtml(note, "text-[#A1A1AA]") : ""}
        ${nothing ? noteHtml("No project has that name.", "text-[#A1A1AA]") : ""}
      </div>
    </div>`;
}

const LOOK_AGAIN_MS = 1500;

// `redraw` draws the sidebar again. `onChosen` gets the name of the project new chats are about from now on.
export function createProjectList({ api, redraw, onChosen }) {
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
    html: (fallbackName) => projectsHtml(state, fallbackName),
    actions: {
      "projects-toggle": () => {
        state.isOpen = !state.isOpen;
        if (!state.isOpen) state.search = "";
        redraw();
      },
      "projects-look": () => void look(),
      "project-choose": (el) => void choose(el.dataset.id),
      "project-download": (el) => void download(el.dataset.id),
    },
    search(text) {
      state.search = text;
      redraw();
    },
  };
}
