/* global document, window, Event, ResizeObserver, setTimeout, clearTimeout */
// The list above the message box: the commands after a "/" and the files of the project after an "@". What is in
// it comes from box-commands.ts and box-files.ts, and what a key does from box-rules.ts. Here it is shown.
//
// The cursor stays in the message box all the time. The box only says which row is marked, so that a screen
// reader reads that row out.
import { commandAt, commandsFor, findCommands, isPlanWish } from "./box-commands.ts";
import { findFiles, mentionAt, mentionOf, toBoxFiles } from "./box-files.ts";
import { GAP, isTyping, listKey, placeOf } from "./box-rules.ts";
import { asStart, escapeHtml } from "./design.js";
import { draw } from "./draw.js";

const BOX = "#composer textarea";
// What the box says about itself while the list is there.
const ARIA = new Map([
  ["role", "combobox"],
  ["aria-autocomplete", "list"],
  ["aria-expanded", "true"],
  ["aria-controls", "box-rows"],
]);
const MARKED = "aria-activedescendant";

const commandHtml = ({ name, icon, text }) =>
  `<i data-lucide="${icon}"></i><span class="box-command">/${name}</span><span class="min-w-0 truncate">${escapeHtml(text)}</span>`;

const fileHtml = ({ name, folder, isFolder, isNew }) =>
  `<i data-lucide="${isFolder ? "folder" : "file-text"}"></i><span class="box-file">${escapeHtml(name)}</span><span class="box-folder"><bdi>${escapeHtml(folder)}</bdi></span>${isNew ? '<span class="box-tag">Not committed yet</span>' : ""}`;

const unreadText = ({ name, isFolder }) =>
  `The Lead cannot read ${name} yet, because it is not committed. ${isFolder ? "Attach its files with + to show them." : "Attach it with + to show it."}`;
const countText = (kind, count) =>
  `${count} ${kind === "file" ? "file" : "command"}${count === 1 ? "" : "s"}`;
const cutText = ({ files, newFiles }) =>
  `Only the first ${(files.length + newFiles.length).toLocaleString("en-US")} files are listed. Others can be typed by hand.`;

// `page` is what the screen lends it: the requests, toast(text), the state() of the message box (BoxState), the
// filesPath() of its project (null: its AI reads no files), and run(action, id), which presses that button.
export function createBoxList(page) {
  let asked = null; // the "/" or "@" that is being typed: { box, kind, start, typed, rows, at, isClosed }
  let files = { path: null, list: null, note: "" }; // of the project asked about last. list null: on their way
  let drawing = 0;
  let isWriting = false;

  const el = document.createElement("div");
  el.className = "box-list";
  const status = document.createElement("p");
  status.className = "sr-only";
  status.setAttribute("role", "status");
  document.body.append(status);
  const watcher = new ResizeObserver(() => (asked.box.getClientRects().length > 0 ? place() : leave()));

  let timer;
  // A moment later, so that fast typing does not make a screen reader say every number in between.
  function say(text, after = 0) {
    clearTimeout(timer);
    timer = setTimeout(() => (status.textContent = text), after);
  }

  // ---- showing it ----
  const rowId = (index) => `box-row-${drawing}-${index}`;

  function listHtml({ kind, rows, at }, note) {
    const options = (rows ?? []).map(
      (row, index) =>
        `<div id="${rowId(index)}" data-key="${index}" role="option" aria-selected="${index === at}" data-action="box-pick" data-index="${index}" class="row ${index === at ? "is-on" : ""}">${kind === "file" ? fileHtml(row) : commandHtml(row)}</div>`,
    );
    return `<div id="box-rows" role="listbox" aria-label="${kind === "file" ? "Files of the project" : "Commands"}" class="box-rows empty:hidden">${options.join("")}</div>${note ? `<p class="box-note">${escapeHtml(note)}</p>` : ""}`;
  }

  // As wide as the message box.
  function place() {
    const box = asked.box.closest("#composer").getBoundingClientRect();
    const { isAbove, room } = placeOf(box, window.visualViewport);
    Object.assign(el.style, {
      left: `${box.left}px`,
      width: `${box.width}px`,
      top: isAbove ? "auto" : `${box.bottom + GAP}px`,
      bottom: isAbove ? `${document.documentElement.clientHeight - box.top + GAP}px` : "auto",
      maxHeight: `${room}px`,
    });
  }

  function giveAria() {
    for (const [name, value] of ARIA) asked.box.setAttribute(name, value);
    if (asked.rows?.length) asked.box.setAttribute(MARKED, rowId(asked.at));
    else asked.box.removeAttribute(MARKED);
  }

  function hide() {
    if (!el.isConnected) return;
    el.remove();
    watcher.disconnect();
    say("");
  }

  // `isPointing`: what the mouse rests on must not move away from under it.
  function show({ isPointing = false } = {}) {
    const { box, kind, rows, isClosed } = asked;
    const note =
      kind === "command" ? "" : rows === null ? "Looking for the files of your project..." : files.note;
    if (isClosed || (rows?.length === 0 && note === "")) {
      for (const name of [...ARIA.keys(), MARKED]) box.removeAttribute(name);
      return hide();
    }
    drawing++; // new names for the rows: only then a screen reader hears that another one is marked
    draw(el, listHtml(asked, note));
    el.classList.toggle("is-waiting", rows === null);
    giveAria();
    if (!el.isConnected) {
      document.body.append(el);
      for (const id of ["composer", "screen-mount"]) watcher.observe(document.getElementById(id));
    }
    place();
    if (!isPointing) el.querySelector(".is-on")?.scrollIntoView({ block: "nearest" });
    if (rows !== null) say(countText(kind, rows.length), 500);
  }

  // ---- what is typed ----
  function askedIn(box) {
    const { value, selectionStart: cursor, selectionEnd } = box;
    if (cursor !== selectionEnd) return null;
    const command = commandAt(value, cursor);
    if (command !== null) return { kind: "command", start: 0, typed: command };
    const mention = page.filesPath() === null ? null : mentionAt(value, cursor);
    return mention && { kind: "file", ...mention };
  }

  const rowsFor = ({ kind, typed }) =>
    kind === "command"
      ? findCommands(commandsFor(page.state()), typed)
      : files.list && findFiles(files.list, typed);

  function leave() {
    if (asked === null) return;
    asked.isClosed = true;
    show();
    asked = null;
  }

  // After every change of the text, and while the list is there also of the cursor.
  function look(box, mayOpen) {
    const next = askedIn(box);
    const isSame = asked?.box === box && asked.kind === next?.kind && asked.start === next.start;
    if (next === null || !(isSame || mayOpen)) return leave();
    if (isSame && asked.typed === next.typed) return;
    if (!isSame) {
      leave();
      asked = { box, isClosed: false };
      if (next.kind === "file") void loadFiles();
    }
    Object.assign(asked, next, { rows: rowsFor(next), at: 0 });
    show();
  }

  // Asked again whenever an "@" begins. What was known of this project shows until the answer is there.
  async function loadFiles() {
    const path = page.filesPath();
    if (files.path !== path) files = { path, list: null, note: "" };
    const mine = files;
    const reply = await page.api.get(path);
    if (files !== mine) return; // another project is asked about by now
    if (reply.ok) {
      mine.list = toBoxFiles(reply.data);
      mine.note = reply.data.isCut ? cutText(reply.data) : "";
    } else {
      mine.list = [];
      mine.note = asStart(reply.error);
    }
    if (asked?.kind !== "file") return;
    const marked = asked.rows?.[asked.at]?.path;
    asked.rows = rowsFor(asked);
    asked.at = Math.max(
      0,
      asked.rows.findIndex(({ path: one }) => one === marked),
    );
    show();
  }

  // ---- choosing ----
  // Through the browser's own editing: then Ctrl Z takes it back, and the screen hears of it as of any typing.
  function write(box, from, to, text) {
    isWriting = true;
    box.setSelectionRange(from, to);
    const isDone =
      text === "" ? document.execCommand("delete") : document.execCommand("insertText", false, text);
    if (!isDone) {
      box.setRangeText(text, from, to, "end");
      box.dispatchEvent(new Event("input", { bubbles: true }));
    }
    isWriting = false;
  }

  const commandNow = (name) => commandsFor(page.state()).find((one) => one.name === name);

  function run({ name }) {
    const command = commandNow(name); // the answer that could be stopped may be over by now
    if (command === undefined) return;
    page.run(command.action, command.id);
    if (name === "plan") say(`Plan mode is ${page.state().isPlanMode ? "on" : "off"}.`);
    // On another screen there is another box, and the old one took the cursor along.
    const { activeElement: at } = document;
    if (at === document.body || at?.id === "screen-mount") document.querySelector(BOX)?.focus();
  }

  function choose(row) {
    const { box, kind, start } = asked;
    const cursor = box.selectionStart;
    leave();
    box.focus();
    if (kind === "command") {
      write(box, 0, cursor, "");
      return run(row);
    }
    const hasSpace = box.value.charAt(cursor) === " ";
    write(box, start, cursor, mentionOf(row.path) + (hasSpace ? "" : " "));
    if (hasSpace) box.setSelectionRange(box.selectionEnd + 1, box.selectionEnd + 1);
    if (row.isNew) page.toast(unreadText(row));
  }

  // "/plan" and a space: what follows is the message, and it is meant for plan mode.
  function startPlan(box) {
    const plan = commandNow("plan");
    if (plan === undefined) return; // the plain chat has no plan mode
    write(box, 0, box.selectionStart, "");
    if (!page.state().isPlanMode) run(plan);
  }

  // ---- keys and mouse ----
  function mark(at, how) {
    asked.at = at;
    show(how);
  }

  function onKey(e) {
    const { rows, at } = asked;
    const what = listKey(e, rows?.length ?? null);
    if (what === null) return;
    // There Enter would send, and Escape stop the answer.
    e.preventDefault();
    e.stopPropagation();
    if (what === "choose") choose(rows[at]);
    if (what === "up") mark((at + rows.length - 1) % rows.length);
    if (what === "down") mark((at + 1) % rows.length);
    if (what !== "close") return;
    asked.isClosed = true;
    show();
  }

  // Before the keys of the message box and of the page.
  document.addEventListener("keydown", (e) => el.isConnected && e.target === asked.box && onKey(e), true);
  document.addEventListener("input", (e) => {
    const box = e.target;
    if (isWriting || !box.matches?.(BOX)) return;
    const isTyped = isTyping(e.inputType);
    if (isTyped && !e.isComposing && isPlanWish(box.value, box.selectionStart)) return startPlan(box);
    // The sign itself was typed just now: the list that was closed with Escape was about another one.
    if (asked?.isClosed && e.inputType?.startsWith("insert") && askedIn(box)?.typed === "") asked = null;
    look(box, isTyped);
  });
  document.addEventListener("selectionchange", () => {
    if (asked !== null && !isWriting) look(asked.box, false);
  });

  el.addEventListener("mousedown", (e) => e.preventDefault()); // the cursor stays in the message box
  el.addEventListener("pointermove", (e) => {
    // A list that opens under a resting mouse is not being pointed at.
    if (e.movementX === 0 && e.movementY === 0) return;
    const row = e.target.closest("[data-index]");
    if (row === null || Number(row.dataset.index) === asked.at) return;
    mark(Number(row.dataset.index), { isPointing: true });
  });
  document.addEventListener("pointerdown", (e) => {
    if (el.isConnected && !el.contains(e.target) && e.target !== asked.box) leave();
  });
  document.addEventListener("focusout", (e) => {
    // Going to another window and back is no leaving.
    if (e.target === asked?.box && document.activeElement !== asked.box) leave();
  });
  document.addEventListener("scroll", (e) => el.isConnected && !el.contains(e.target) && place(), true);
  for (const name of ["resize", "scroll"]) {
    window.visualViewport.addEventListener(name, () => el.isConnected && place());
  }

  return {
    actions: [["box-pick", (row) => choose(asked.rows[Number(row.dataset.index)])]],
    // After the box was drawn anew: that takes away what the list has written on it.
    follow: () => void (el.isConnected && giveAria()),
    // Another project is the current one now.
    forget: () => void (files = { path: null, list: null, note: "" }),
  };
}
