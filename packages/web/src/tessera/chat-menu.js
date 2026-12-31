/* global document, window, setTimeout */
// What the user can do with a chat in the sidebar: rename, pin, archive, bring back. sidebar.js draws the rows
// and asks this file what is open; the presses and keys of those rows are listened to here.
import { applyIcons, applyStyles } from "./draw.js";
import { escapeHtml } from "./design.js";
import { refusalText } from "./page-logic.ts";

const PATHS = new Map([
  ["lead", "/api/lead-chats"],
  ["talk", "/api/chats"],
]);
const MENU_WIDTH = 168;
const CHANGES = new Map([
  ["pin", { pinned: true }],
  ["unpin", { pinned: false }],
  ["archive", { archived: true }],
  ["back", { archived: false }],
]);

let menu = null; // the open one: { entry, el }
let editing = null; // the name that is being typed: { kind, id, was, draft, isSaving }
let isArchiveShown = null; // null: the user has not said, so it shows when the open chat is in it
let page = null;

const is = (one, { kind, id }) => one?.kind === kind && one?.id === id;

export const isMenuOpen = (entry) => is(menu?.entry, entry);
export const renameDraft = (entry) => (is(editing, entry) ? editing.draft : null);
export const showsArchive = (entries) => isArchiveShown ?? entries.some((entry) => entry.isSelected);

// What a row of the list has to know. `isBusy`: agents work for it, so it cannot be put away now.
export const chatMarks = (kind, chat, isBusy = false) => ({
  kind,
  name: chat.title,
  pinned: chat.pinned === true,
  isArchived: chat.archived === true,
  canArchive: !isBusy && chat.state !== "answering",
});

// The chats in the Ctrl K list: pinned ones first, archived ones only for who searches.
export function chatCommands(items, query) {
  const pinned = items.filter((item) => item.pinned && !item.archived);
  const open = items.filter((item) => !item.pinned && !item.archived);
  const archived = query.trim() === "" ? [] : items.filter((item) => item.archived);
  return [
    ...pinned.map((item) => ({ ...item, group: "Pinned" })),
    ...open,
    ...archived.map((item) => ({ ...item, group: "Archived" })),
  ];
}

const moreOf = ({ kind, id }) => document.querySelector(`[data-chat-menu="${kind}"][data-id="${id}"]`);
const rowOf = ({ id }) => document.querySelector(`.side-item > [data-action][data-id="${id}"]`);

async function change({ kind, id }, changes) {
  const reply = await page.api.send("PUT", `${PATHS.get(kind)}/${id}`, changes);
  if (!reply.ok) return page.toast(refusalText(reply));
  if (changes.archived) page.archived(kind, id);
  await page.refresh();
}

function closeMenu({ giveFocusBack = false } = {}) {
  if (menu === null) return;
  const { entry, el } = menu;
  menu = null; // first: taking the menu away moves the focus, which would close it again
  el.remove();
  page.redraw();
  if (giveFocusBack) moreOf(entry)?.focus();
}

function choicesOf({ isArchived, pinned, canArchive }) {
  const rename = ["rename", "pencil", "Rename"];
  if (isArchived) return [["back", "archive-restore", "Bring back"], rename];
  const pin = pinned ? ["unpin", "pin-off", "Unpin"] : ["pin", "pin", "Pin"];
  return [rename, pin, ...(canArchive ? [["archive", "archive", "Archive"]] : [])];
}

function openMenu(entry, button) {
  closeMenu();
  const choices = choicesOf(entry);
  const { top, bottom, right } = button.getBoundingClientRect();
  const height = choices.length * 30 + 8;
  const y = bottom + 4 + height > window.innerHeight ? top - 4 - height : bottom + 4;
  const x = Math.max(8, Math.min(right - MENU_WIDTH, window.innerWidth - MENU_WIDTH - 8));
  const el = document.createElement("div");
  el.className = "side-menu";
  el.setAttribute("role", "menu");
  el.setAttribute("aria-label", `More for ${entry.title}`);
  el.dataset.style = `top: ${y}px; left: ${x}px; width: ${MENU_WIDTH}px`;
  el.innerHTML = choices
    .map(
      ([pick, icon, label]) =>
        `<button type="button" role="menuitem" tabindex="-1" class="row" data-pick="${pick}"><i data-lucide="${icon}"></i>${escapeHtml(label)}</button>`,
    )
    .join("");
  document.body.append(el);
  menu = { entry, el };
  applyStyles(document.body);
  applyIcons(el);
  page.redraw(); // the button of the row stays visible while its menu is open
  el.querySelector('[role="menuitem"]').focus();
}

function startRename({ kind, id, name }) {
  const was = name.trim().split("\n")[0];
  editing = { kind, id, was, draft: was, isSaving: false };
  page.redraw();
  const input = document.querySelector("[data-rename]");
  input?.focus();
  input?.select();
}

function pick(what) {
  const { entry } = menu;
  closeMenu({ giveFocusBack: true });
  if (what === "rename") return startRename(entry);
  void change(entry, CHANGES.get(what));
}

async function saveName() {
  const mine = editing;
  if (mine === null || mine.isSaving) return;
  const title = mine.draft.trim();
  if (title !== "" && title !== mine.was) {
    mine.isSaving = true; // the box stays with the new name until the list has it
    await change(mine, { title });
  }
  endRename(mine);
}

function endRename(mine) {
  if (editing !== mine) return;
  const hadFocus = document.activeElement?.matches("[data-rename]");
  editing = null;
  page.redraw();
  if (hadFocus) rowOf(mine)?.focus();
}

function onMenuKey(e) {
  const items = [...menu.el.querySelectorAll('[role="menuitem"]')];
  const at = items.indexOf(document.activeElement);
  const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: -1 }[e.key];
  if (e.key === "Escape" || e.key === "Tab") closeMenu({ giveFocusBack: true });
  else if (to !== undefined) items.at(to % items.length).focus();
  else return;
  // Escape here closes the menu and nothing behind it.
  e.preventDefault();
  e.stopPropagation();
}

function onRenameKey(e) {
  // While a word is being composed, Enter only accepts the word.
  if (e.isComposing || !["Enter", "Escape"].includes(e.key)) return;
  e.preventDefault();
  e.stopPropagation();
  if (e.key === "Enter") void saveName();
  else endRename(editing);
}

// `lent`: what the screen gives: api, toast(text), redraw() of the sidebar, refresh() from the server, and
// archived(kind, id), so that it can leave a chat that was just put away.
export function setupChatMenu(lent) {
  page = lent;
  document.addEventListener("click", (e) => {
    const choice = e.target.closest(".side-menu [data-pick]");
    if (choice !== null) return pick(choice.dataset.pick);
    const more = e.target.closest("[data-chat-menu]");
    if (more !== null) {
      const { chatMenu: kind, id, pinned, archived, fixed, name } = more.dataset;
      const entry = {
        ...{ kind, id, name, title: name.split("\n")[0] },
        ...{ pinned: pinned === "true", isArchived: archived === "true", canArchive: fixed !== "true" },
      };
      return isMenuOpen(entry) ? closeMenu({ giveFocusBack: true }) : openMenu(entry, more);
    }
    const fold = e.target.closest("[data-chat-archived]");
    if (fold !== null) {
      isArchiveShown = fold.getAttribute("aria-expanded") !== "true";
      page.redraw();
    }
  });
  // Before the keys of the page, which also listen for Escape.
  document.addEventListener(
    "keydown",
    (e) => {
      if (menu !== null && menu.el.contains(e.target)) onMenuKey(e);
      else if (editing !== null && e.target.matches("[data-rename]")) onRenameKey(e);
    },
    true,
  );
  document.addEventListener("input", (e) => {
    if (editing !== null && e.target.matches("[data-rename]")) editing.draft = e.target.value;
  });
  document.addEventListener("pointerdown", (e) => {
    if (menu !== null && !e.target.closest(".side-menu, [data-chat-menu]")) closeMenu();
  });
  document.addEventListener("focusout", (e) => {
    const to = e.relatedTarget;
    if (menu?.el.contains(e.target) && !menu.el.contains(to) && !to?.matches("[data-chat-menu]")) closeMenu();
    if (!e.target.matches?.("[data-rename]")) return;
    // Drawing the list again can move the box, and it gets the focus back at once: that is no leaving.
    setTimeout(() => document.activeElement?.matches("[data-rename]") || void saveName());
  });
  window.addEventListener("resize", () => closeMenu());
}
