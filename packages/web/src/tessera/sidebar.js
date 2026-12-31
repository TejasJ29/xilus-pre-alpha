// The sidebar: what can be opened. Selected is a light, not a frame, and a chat has one sign for how it is.
// Everything from the server is escaped.
import { STUDIO } from "../other-page.ts";
import { isMenuOpen, renameDraft, showsArchive } from "./chat-menu.js";
import { escapeHtml, renderTesseraLogo } from "./design.js";
import { signOf, tileSign } from "./tiles.js";

const NEEDS_USER = ["Blocked", "Waiting for approval"];
export const isMac = () => /mac/i.test(globalThis.navigator?.platform ?? "");
export const commandKeys = () => (isMac() ? "⌘K" : "Ctrl K");

// `state`: of its work, or null for a chat that only talks.
const signHtml = (state) => tileSign(state === null ? "talk" : signOf(state), { label: state ?? "Talking" });

const rowHtml = ({ action, id, title, state, isSelected, about, isWorking, isNew }) => `
  <button type="button" data-action="${action}" data-id="${escapeHtml(id)}" ${isSelected ? 'aria-current="true"' : ""} title="${escapeHtml(about)}" class="row">
    ${signHtml(state)}
    <span class="min-w-0 flex-1 truncate ${isNew ? "font-medium text-bright" : isWorking ? "text-body" : ""}">${escapeHtml(title)}</span>
    ${isNew ? '<span class="side-new"><span class="sr-only">New</span></span>' : ""}
  </button>`;

// Beside the row and not in it: a button cannot hold a button. Only chats have it (`kind`).
const moreHtml = (entry) => {
  const { kind, id, title, name, pinned, isArchived, canArchive } = entry;
  return `<button type="button" data-chat-menu="${kind}" data-id="${escapeHtml(id)}" data-name="${escapeHtml(name)}" data-pinned="${pinned}" data-archived="${isArchived}" data-fixed="${!canArchive}" aria-haspopup="menu" aria-expanded="${isMenuOpen(entry)}" title="More" aria-label="${escapeHtml(`More for ${title}`)}" class="icon-btn side-more"><i data-lucide="ellipsis"></i></button>`;
};

const renameHtml = ({ id, state }, draft) => `
  <div class="row">
    ${signHtml(state)}
    <input data-rename data-id="${escapeHtml(id)}" value="${escapeHtml(draft)}" maxlength="100" autocomplete="off" aria-label="Name of the chat" class="side-rename" />
  </div>`;

function entryHtml(entry) {
  const draft = entry.kind === undefined ? null : renameDraft(entry);
  const inside =
    draft === null
      ? rowHtml(entry) + (entry.kind === undefined ? "" : moreHtml(entry))
      : renameHtml(entry, draft);
  return `<div data-key="${escapeHtml(`${entry.action}-${entry.id}`)}" data-move data-enter class="side-item">${inside}</div>`;
}

const groupHtml = (name, entries) =>
  entries.length === 0
    ? ""
    : `<section data-key="group-${name}" aria-label="${name}"><h2 class="side-title">${name}</h2>${entries.map(entryHtml).join("")}</section>`;

// One quiet row at the end, so what was put away is out of the way but not gone.
function archiveHtml(entries) {
  if (entries.length === 0) return "";
  const isShown = showsArchive(entries);
  return `<section data-key="group-archived" aria-label="Archived"><button type="button" data-chat-archived aria-expanded="${isShown}" class="row side-archived"><i data-lucide="chevron-right" class="side-turn"></i>Archived</button>${isShown ? entries.map(entryHtml).join("") : ""}</section>`;
}

const smallButton = (action, icon, label, isOn = false) =>
  `<button type="button" data-action="${action}" ${isOn ? 'aria-current="true"' : ""} title="${label}" aria-label="${label}" class="icon-btn ${isOn ? "is-on" : ""}"><i data-lucide="${icon}"></i></button>`;

const foldedHtml = ({ isHome, isCanvas, isOffice, isDecisions, hasWork }) => `
  <aside class="side side-folded">
    ${smallButton("toggle-sidebar", "panel-left", "Open the sidebar")}
    ${smallButton("nav-home", "plus", "New chat", isHome)}
    ${smallButton("open-command", "search", `Search (${commandKeys()})`)}
    ${smallButton("nav-canvas", "workflow", "Canvas", isCanvas)}
    ${smallButton("nav-office", "building-2", "Office", isOffice)}
    ${smallButton("nav-decisions", "scroll-text", "Decisions", isDecisions)}
    <span class="grow"></span>
    ${hasWork ? `<span class="py-1">${tileSign("working", { label: "Agents are at work" })}</span>` : ""}
    ${smallButton("open-settings", "settings", "Settings")}
  </aside>`;

// Every chat stands in one group only. What waits for the user comes before everything else.
export function sidebarGroups({ chats, talks, runs }) {
  const all = [...chats, ...talks, ...runs];
  const isNeeded = ({ state, isArchived }) => !isArchived && NEEDS_USER.includes(state);
  return {
    needs: all.filter(isNeeded),
    pinned: all.filter((entry) => entry.pinned && !entry.isArchived && !isNeeded(entry)),
    archived: all.filter((entry) => entry.isArchived),
    open: (entries) => entries.filter((one) => !one.pinned && !one.isArchived && !isNeeded(one)),
  };
}

// `chats`, `talks`, `runs`: entries. `projectsHtml` and `usageHtml` are ready HTML.
export function sidebarHtml(view) {
  if (view.isFolded) return foldedHtml(view);
  const { isHome, isCanvas, isOffice, isDecisions, chats, talks, runs, projectsHtml, usageHtml } = view;
  const isEmpty = chats.length + talks.length + runs.length === 0;
  const { needs, pinned, archived, open } = sidebarGroups(view);
  return `<aside class="side">
    <div class="side-head">
      <button type="button" data-action="nav-home" class="side-logo">${renderTesseraLogo(20)}<span class="font-pixel">Tessera</span></button>
      ${smallButton("toggle-sidebar", "panel-left", "Fold the sidebar")}
    </div>
    <nav class="side-top" aria-label="Start">
      <button type="button" data-action="nav-home" ${isHome ? 'aria-current="true"' : ""} class="row"><i data-lucide="plus"></i>New chat</button>
      <button type="button" data-action="open-command" class="row"><i data-lucide="search"></i><span class="flex-1">Search</span><kbd class="side-keys">${commandKeys()}</kbd></button>
      <button type="button" data-action="nav-canvas" ${isCanvas ? 'aria-current="true"' : ""} title="The steps of your plan as a picture" class="row"><i data-lucide="workflow"></i>Canvas</button>
      <button type="button" data-action="nav-office" ${isOffice ? 'aria-current="true"' : ""} title="Everybody who works for you, in one room" class="row"><i data-lucide="building-2"></i>Office</button>
      <button type="button" data-action="nav-decisions" ${isDecisions ? 'aria-current="true"' : ""} title="Who decided what, when and why" class="row"><i data-lucide="scroll-text"></i>Decisions</button>
    </nav>
    <div id="sidebar-list" class="side-list">
      ${isEmpty ? '<p class="side-note">Your chats will be listed here.</p>' : ""}
      ${groupHtml("Needs you", needs)}${groupHtml("Pinned", pinned)}${groupHtml("Chats", open(chats))}${groupHtml("Just talk", open(talks))}
      ${groupHtml("Earlier work", open(runs))}${archiveHtml(archived)}
    </div>
    <div class="side-foot">
      ${projectsHtml}
      ${usageHtml}
      <button type="button" data-action="open-connect" class="row"><i data-lucide="plug"></i>Connect your AI</button>
      <div class="flex items-center gap-1">
        <button type="button" data-action="open-settings" class="row flex-1"><i data-lucide="settings"></i>Settings</button>
        <a href="${STUDIO}" data-other-page title="The other page of this app. It shows the same work." class="row side-other">Studio<i data-lucide="arrow-up-right"></i></a>
      </div>
    </div>
  </aside>`;
}
