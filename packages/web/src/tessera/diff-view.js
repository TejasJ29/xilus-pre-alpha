/* global document */
// Draws the change of a step and holds the notes the user writes on its lines. The notes are kept here and
// not in the window, so news from the server and a window closed by mistake do not lose them.
import { escapeHtml } from "./design.js";
import { isCode, MAX_SEND_BACK, parseDiff, readNotes, sendBackText } from "./diff.ts";
import { createDrafts } from "./drafts.ts";

const LONG = 400; // changed lines
const LOCK_FILE =
  /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|composer\.lock|Gemfile\.lock|poetry\.lock|uv\.lock|go\.sum)$/;
const TAGS = { new: "new", deleted: "deleted", renamed: "renamed" };

const number = (n) => n.toLocaleString("en-US");
const plural = (n, word) => `${number(n)} ${word}${n === 1 ? "" : "s"}`;
const isFoldedAtFirst = (file) => file.added + file.removed > LONG || LOCK_FILE.test(file.name);

// The folder part steps back, so that the name is found at once.
function pathHtml(name) {
  const cut = name.startsWith('"') || name.includes(" b/") ? 0 : name.lastIndexOf("/") + 1;
  return `<span class="diff-path">${cut > 0 ? `<span class="diff-dir">${escapeHtml(name.slice(0, cut))}</span>` : ""}${escapeHtml(name.slice(cut))}</span>`;
}

const tagHtml = ({ status, rows }) =>
  (TAGS[status] ? `<span class="diff-tag">${TAGS[status]}</span>` : "") +
  (rows.some(({ kind }) => kind === "missing") ? '<span class="diff-tag is-cut">not all shown</span>' : "");

// A side that did not change says nothing.
const countsHtml = ({ added, removed }) =>
  `<span class="diff-counts">${added > 0 ? `<span class="diff-plus">+${number(added)}</span> ` : ""}${removed > 0 ? `<span class="diff-minus">−${number(removed)}</span>` : ""}</span>`;

const indexHtml = (files) =>
  `<nav class="diff-index" aria-label="Files that change"><ul>${files
    .map(({ file, at }) => {
      const row = `${pathHtml(file.name)}${tagHtml(file)}${countsHtml(file)}`;
      return `<li><button type="button" data-action="diff-go" data-file="${at}" title="${escapeHtml(file.name)}" class="diff-go">${row}</button></li>`;
    })
    .join("")}</ul></nav>`;

const sameLine = (a, row) => a.oldNo === row.oldNo && a.newNo === row.newNo && a.code === row.text;

const WORDS = { add: "added line", del: "removed line", same: "line" };

// One button per line, but only one per file can be tabbed to; the arrows go on from there.
const addButton = (row, at, line, isTabbed) => {
  const which = `${WORDS[row.kind]} ${row.newNo ?? row.oldNo}`;
  return `<button type="button" data-action="diff-note" data-file="${at}" data-line="${line}" tabindex="${isTabbed ? 0 : -1}" aria-label="Note on ${which}" class="diff-add"></button>`;
};

const boxHtml = (text) =>
  `<div class="diff-box">
    <textarea id="diff-note-box" rows="2" maxlength="${MAX_SEND_BACK}" aria-label="Your note on this line" placeholder="What should the agent do here?" class="field field-area">${escapeHtml(text)}</textarea>
    <div class="diff-box-foot"><span>Enter keeps it, Shift+Enter makes a new line, Escape leaves.</span>
      <button type="button" data-action="diff-note-leave" class="btn btn-sm btn-quiet">Cancel</button>
      <button type="button" data-action="diff-note-keep" class="btn btn-sm">Keep note</button></div>
  </div>`;

const noteHtml = (note, where = "") =>
  `<div class="diff-note">${where ? `<span class="diff-where">${escapeHtml(where)}</span>` : ""}<p>${escapeHtml(note.note)}</p>
    <span class="diff-note-do"><button type="button" data-action="diff-note-edit" data-note="${note.id}" class="btn btn-sm btn-quiet">Change</button>
    <button type="button" data-action="diff-note-remove" data-note="${note.id}" class="btn btn-sm btn-quiet">Remove</button></span></div>`;

function rowHtml(row) {
  if (row.kind === "hunk") {
    return `<div class="diff-hunk">${escapeHtml(row.text)}</div>`;
  }
  const look = { eof: "is-aside", missing: "is-missing", other: "is-other" }[row.kind];
  return `<div class="diff-say ${look}">${escapeHtml(row.text)}</div>`;
}

// All lines of one file, with the notes and the open box under theirs.
function linesHtml(file, at, { canNote, notes, draft, tabbed }) {
  const first = file.rows.findIndex(isCode);
  return file.rows
    .map((row, line) => {
      if (!isCode(row)) return rowHtml(row);
      const isHere = (note) => note.file === file.name && sameLine(note, row);
      const below = !canNote
        ? ""
        : notes
            .filter(isHere)
            .filter((note) => note.id !== draft?.id)
            .map((note) => noteHtml(note))
            .join("") + (draft && isHere(draft) ? boxHtml(draft.note) : "");
      const button = canNote ? addButton(row, at, line, line === (tabbed ?? first)) : "";
      return `<div class="diff-line is-${row.kind}"><span class="diff-no" data-n="${row.oldNo ?? ""}"></span><span class="diff-no" data-n="${row.newNo ?? ""}"></span>${button}<code class="diff-code">${escapeHtml(row.text)}</code></div>${below}`;
    })
    .join("");
}

function fileHtml(file, at, view) {
  const { isOpen } = view;
  const count = file.rows.filter(isCode).length;
  const digits = String(file.rows.reduce((most, r) => Math.max(most, r.oldNo ?? 0, r.newNo ?? 0), 99)).length;
  const head =
    file.name === ""
      ? ""
      : `<h4 class="diff-head"><button type="button" data-action="diff-fold" data-file="${at}" aria-expanded="${isOpen}" title="${escapeHtml(file.name)}" class="diff-fold"><i data-lucide="chevron-right" class="diff-mark"></i>${pathHtml(file.name)}${tagHtml(file)}${countsHtml(file)}</button></h4>`;
  const facts = file.facts.length === 0 ? "" : `<p class="diff-fact">${escapeHtml(file.facts.join(" "))}</p>`;
  let body = "";
  if (isOpen && file.rows.length > 0) body = `<div class="diff-lines">${linesHtml(file, at, view)}</div>`;
  else if (file.rows.length > 0) {
    body = `<button type="button" data-action="diff-fold" data-file="${at}" class="diff-more">Show ${plural(count, "line")}</button>`;
  }
  return `<section class="diff-file" data-diff-file="${at}" data-style="--diff-digits:${digits}ch" aria-label="${escapeHtml(file.name || "The change")}">${head}${facts}${body}</section>`;
}

export function diffHtml(text, { canNote = false, notes = [], draft = null, folds, tabbed } = {}) {
  const all = parseDiff(text).map((file, at) => ({ file, at }));
  const named = all.filter(({ file }) => file.name !== "");
  const files = all.map(({ file, at }) => {
    // A note is always in sight.
    const hasNote = canNote && [...notes, draft ?? {}].some((note) => note.file === file.name);
    const isOpen = file.name === "" || (folds?.get(at) ?? (hasNote || !isFoldedAtFirst(file)));
    return fileHtml(file, at, {
      canNote: canNote && file.name !== "",
      notes,
      draft,
      isOpen,
      tabbed: tabbed?.get(at),
    });
  });
  // The lines of these notes are not here (the step was done anew, or the text is cut short).
  const isLost = (note) =>
    !all.some(({ file }) => file.name === note.file && file.rows.some((r) => isCode(r) && sameLine(note, r)));
  const lost = canNote
    ? [...notes.filter(({ id }) => id !== draft?.id), ...(draft ? [draft] : [])].filter(isLost)
    : [];
  const whereOf = (note) => `${note.file}, line ${note.newNo ?? note.oldNo}`;
  const lostNote = (note) =>
    note === draft
      ? `<span class="diff-where">${escapeHtml(whereOf(note))}</span>${boxHtml(note.note)}`
      : noteHtml(note, whereOf(note));
  const lostHtml =
    lost.length === 0
      ? ""
      : `<div class="diff-lost"><p class="diff-fact">Notes on lines that are not shown here now. They are still sent.</p>${lost.map(lostNote).join("")}</div>`;
  return `<div class="diffs">${lostHtml}<div class="diff-cols">${named.length > 1 ? indexHtml(named) : ""}<div class="diff-files">${files.join("")}</div></div></div>`;
}

// ---- The notes and what can be pressed

// `getPanel`: the open window. `redraw`: draws it anew.
export function createDiffView({ getPanel, redraw }) {
  const store = new Map(); // id of a step: { notes, draft }
  const saved = createDrafts("line-notes"); // the same for this tab, so that a reload loses nothing
  let lastId = 0;

  const stepId = (panel) => (panel?.kind === "work" && !panel.isOver ? panel.card.id : null);
  const kept = (id) => {
    if (!store.has(id)) {
      const state = readNotes(saved.get(id));
      lastId = Math.max(lastId, ...[...state.notes, state.draft ?? { id: 0 }].map((note) => note.id));
      store.set(id, state);
    }
    return store.get(id);
  };
  function keep() {
    const id = stepId(getPanel());
    if (id === null) return;
    const { notes, draft } = kept(id);
    saved.set(id, notes.length === 0 && draft === null ? "" : JSON.stringify({ notes, draft }));
  }
  const current = () => {
    const id = stepId(getPanel());
    return id === null ? null : kept(id);
  };

  // What the send-back button says, and why it cannot be pressed.
  function footOf(panel) {
    const { notes, draft } = kept(panel.card.id);
    const length = sendBackText(panel.note, notes).length;
    let problem = "";
    if (draft?.note.trim()) problem = "Keep or cancel the note you are writing first.";
    else if (length > MAX_SEND_BACK) {
      problem = `Too long to send: ${number(length)} of ${number(MAX_SEND_BACK)} characters. Shorten or remove a note.`;
    }
    const label = notes.length === 0 ? "Send back" : `Send back with ${plural(notes.length, "note")}`;
    return { label, problem };
  }

  // While something is typed only these two change: drawing anew would get in the way.
  function syncFoot() {
    const panel = getPanel();
    if (stepId(panel) === null) return;
    const say = document.getElementById("diff-problem");
    const button = document.querySelector('[data-op="send-back"]');
    if (say === null || button === null) return;
    const { problem } = footOf(panel);
    if (say.textContent !== problem) say.textContent = problem;
    button.disabled = problem !== "" || panel.isSending;
  }

  const lineButton = (file, line) =>
    document.querySelector(`.diff-add[data-file="${file}"][data-line="${line}"]`);
  const focusBox = () => {
    const box = document.getElementById("diff-note-box");
    box?.focus();
    box?.setSelectionRange(box.value.length, box.value.length);
  };

  // What was typed in the box becomes a note. An empty box takes an old note away.
  function keepDraft(state) {
    const { draft } = state;
    if (draft === null) return;
    state.draft = null;
    const at = state.notes.findIndex(({ id }) => id === draft.id);
    const isEmpty = draft.note.trim() === "";
    if (at === -1) {
      if (!isEmpty) state.notes.push(draft);
    } else if (isEmpty) state.notes.splice(at, 1);
    else state.notes[at] = draft;
  }

  // Closes the box and puts the keyboard back on its line.
  function closeBox(isKept) {
    const state = current();
    if (!state?.draft) return;
    const { from } = state.draft;
    if (isKept) keepDraft(state);
    else state.draft = null;
    keep();
    redraw();
    if (from) lineButton(from.file, from.line)?.focus();
  }

  function openLine({ dataset }) {
    const panel = getPanel();
    const state = current();
    if (state === null) return;
    const [fileAt, line] = [Number(dataset.file), Number(dataset.line)];
    const file = parseDiff(panel.difference.text)[fileAt];
    const row = file?.rows[line];
    if (row === undefined || !isCode(row)) return;
    keepDraft(state); // a box that was open elsewhere loses nothing
    const { oldNo, newNo, text: code } = row;
    const from = { file: fileAt, line };
    (panel.diffTabs ??= new Map()).set(fileAt, line);
    state.draft = { id: ++lastId, file: file.name, fileAt, oldNo, newNo, code, note: "", from };
    keep();
    redraw();
    focusBox();
  }

  function toggle({ dataset }) {
    const panel = getPanel();
    const at = Number(dataset.file);
    const head = () => document.querySelector(`[data-diff-file="${at}"] .diff-fold`);
    const isOpen = head()?.getAttribute("aria-expanded") === "true";
    (panel.diffFolds ??= new Map()).set(at, !isOpen);
    redraw();
    head()?.focus({ preventScroll: true });
    // Folding a long file from far down would leave the user in the middle of another one.
    head()?.scrollIntoView({ block: "nearest" });
  }

  const actions = [
    ["diff-fold", toggle],
    [
      "diff-go",
      ({ dataset }) => {
        const head = document.querySelector(`[data-diff-file="${Number(dataset.file)}"] .diff-fold`);
        head?.focus({ preventScroll: true });
        head?.closest(".diff-file").scrollIntoView({ block: "start" });
      },
    ],
    ["diff-note", openLine],
    ["diff-note-keep", () => closeBox(true)],
    ["diff-note-leave", () => closeBox(false)],
    [
      "diff-note-edit",
      ({ dataset }) => {
        const state = current();
        if (state === null) return;
        keepDraft(state);
        const note = state.notes.find(({ id }) => id === Number(dataset.note));
        if (note !== undefined) state.draft = { ...note };
        keep();
        redraw();
        focusBox();
      },
    ],
    [
      "diff-note-remove",
      ({ dataset }) => {
        const state = current();
        if (state === null) return;
        state.notes = state.notes.filter(({ id }) => id !== Number(dataset.note));
        keep();
        redraw();
      },
    ],
  ];

  document.addEventListener("input", (e) => {
    if (e.target.id === "diff-note-box") {
      const state = current();
      if (state?.draft) {
        state.draft.note = e.target.value;
        keep();
      }
    }
    if (["diff-note-box", "panel-note"].includes(e.target.id)) syncFoot();
  });

  // In the capture phase: Escape in the box must leave the box, not close the window.
  document.addEventListener(
    "keydown",
    (e) => {
      if (e.target.id === "diff-note-box") {
        const isKeep = e.key === "Enter" && !e.shiftKey && !e.isComposing;
        if (!isKeep && e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        closeBox(isKeep);
      } else if (e.target.classList?.contains("diff-add")) moveLine(e);
    },
    true,
  );

  function moveLine(e) {
    const all = [...e.target.closest(".diff-lines").querySelectorAll(".diff-add")];
    const at = all.indexOf(e.target);
    const to = { ArrowUp: at - 1, ArrowDown: at + 1, Home: 0, End: all.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    const next = all[Math.min(all.length - 1, Math.max(0, to))];
    e.target.tabIndex = -1;
    next.tabIndex = 0;
    next.focus();
    (getPanel().diffTabs ??= new Map()).set(Number(next.dataset.file), Number(next.dataset.line));
  }

  return {
    actions,
    hasNotes: (panel) => stepId(panel) !== null && kept(panel.card.id).notes.length > 0,
    html(panel) {
      const id = stepId(panel);
      const state = id === null ? {} : kept(id);
      const { diffFolds: folds, diffTabs: tabbed } = panel;
      return diffHtml(panel.difference.text, { canNote: id !== null, ...state, folds, tabbed });
    },
    sendButton(panel, panelButton) {
      const { label, problem } = footOf(panel);
      return `<span id="diff-problem" role="status" class="diff-problem">${escapeHtml(problem)}</span>${panelButton("send-back", label, false, problem !== "")}`;
    },
    // `send`: takes the whole text to the server.
    async sendBack(panel, send) {
      const state = kept(panel.card.id);
      const { problem } = footOf(panel);
      const text = sendBackText(panel.note, state.notes);
      if (problem) return { ok: false, error: problem };
      if (text === "") {
        return { ok: false, error: "Write a note first, so the agent knows what to change." };
      }
      const reply = await send(text);
      if (reply.ok) {
        store.delete(panel.card.id);
        saved.delete(panel.card.id);
      }
      return reply;
    },
  };
}
