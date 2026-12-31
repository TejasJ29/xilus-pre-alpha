/* global document */
// The window that shows what the agent of a step did, line by line. While it works, new lines come in below. The
// words are in step-log.ts. All of it comes from an agent and is untrusted, so everything is escaped.
import { dateAndTimeOf, shortReason, timeOf } from "./decisions.ts";
import { escapeHtml } from "./design.js";
import { applyIcons, draw } from "./draw.js";
import { say } from "./panel-parts.js";
import { tileSign } from "./tiles.js";
import { rowsOf, withLatest, withOlder } from "./step-log.ts";

const AT_END = 40; // px
const LIST = "step-log";

const moreButton = (key, isOpen) =>
  `<button type="button" data-action="log-more" data-row="${key}" aria-expanded="${isOpen}" class="decision-more">${isOpen ? "Less" : "More"}</button>`;

function saysHtml({ key, text }, isOpen) {
  const { text: start, isCut } = shortReason(text);
  return `${escapeHtml(isOpen ? text : start)}${isCut ? ` ${moreButton(key, isOpen)}` : ""}`;
}

const quietHtml = ({ text, names }) =>
  `${escapeHtml(text)}${names.length === 0 ? "" : ` <span class="log-names">${names.map((name) => `<span class="font-mono">${escapeHtml(name)}</span>`).join(", ")}</span>`}`;

// Exported for its test.
export function rowHtml(row, isOpen) {
  const { key, at, look, icon, sign } = row;
  const mark = sign === null ? "" : tileSign(sign);
  const inside = look === "says" ? saysHtml(row, isOpen) : quietHtml(row);
  return `<li data-key="log-${escapeHtml(key)}" class="log-row is-${look}">
    <span class="log-sign">${icon === null ? mark : `<i data-lucide="${icon}"></i>`}</span>
    <p>${inside}</p>
    <time datetime="${escapeHtml(at)}" title="${escapeHtml(dateAndTimeOf(at))}">${escapeHtml(timeOf(at))}</time>
  </li>`;
}

function listHtml({ log, opened, olderProblem }) {
  const rows = rowsOf(log.lines);
  if (rows.length === 0) return say("Its agent has not done anything yet.");
  const older =
    log.before === null
      ? ""
      : `<div data-key="older" class="log-older">${olderProblem === null ? "" : `<p role="alert" class="note note-bad">${escapeHtml(olderProblem)}</p>`}<button type="button" data-action="log-older" class="btn btn-sm btn-quiet">Show earlier</button></div>`;
  return `${older}<ol data-key="rows">${rows.map((row) => rowHtml(row, opened.has(row.key))).join("")}</ol>`;
}

export function createStepLog({ api, openWindow, redrawWindow, current }) {
  const open = () => (current()?.kind === "log" ? current() : null);
  const body = () => document.getElementById("panel-body");
  const goToEnd = () => body()?.scrollTo(0, body().scrollHeight);
  const load = ({ taskId }, before) =>
    api.get(`/api/tasks/${taskId}/log${before === undefined ? "" : `?before=${before}`}`);

  // Only the list, so that the window stays as it is, with its place and the keyboard.
  function drawList(panel) {
    const mount = document.getElementById(LIST);
    if (mount === null) return;
    draw(mount, listHtml(panel));
    applyIcons(mount);
  }

  // One question after the other, and none is forgotten: the last news may be the end of the work.
  function next(panel, wish, ask) {
    if (panel.due.has(wish)) return;
    panel.due.add(wish);
    panel.queue = panel.queue.then(async () => {
      panel.due.delete(wish);
      if (open() === panel) await ask();
    });
  }

  function start({ dataset: { taskId, title } }) {
    openWindow({
      ...{ kind: "log", taskId, title, log: null, loadProblem: null, olderProblem: null },
      ...{ opened: new Set(), due: new Set(), queue: Promise.resolve() },
    });
    const panel = open();
    next(panel, "first", async () => {
      const reply = await load(panel);
      if (open() !== panel) return; // closed meanwhile
      if (reply.ok) panel.log = reply.data;
      else panel.loadProblem = reply.error;
      redrawWindow();
      goToEnd(); // the newest is what the user wants to know
    });
  }

  // Something has changed on the server.
  function follow() {
    const panel = open();
    if (panel === null) return;
    next(panel, "news", async () => {
      if (panel.log === null) return;
      const reply = await load(panel);
      if (open() !== panel || !reply.ok) return;
      const el = body();
      const isAtEnd = el.scrollHeight - el.scrollTop - el.clientHeight < AT_END;
      panel.log = withLatest(panel.log, reply.data);
      drawList(panel);
      if (isAtEnd) goToEnd(); // who reads further up is left alone
    });
  }

  function showOlder() {
    const panel = open();
    if (panel === null) return;
    next(panel, "older", async () => {
      if (panel.log === null || panel.log.before === null) return;
      const reply = await load(panel, panel.log.before);
      if (open() !== panel) return;
      panel.olderProblem = reply.ok ? null : reply.error;
      if (reply.ok) panel.log = withOlder(panel.log, reply.data);
      // What was being read stays where it is, although there is more above it now.
      const el = body();
      const below = el.scrollHeight - el.scrollTop;
      const isOnButton = document.activeElement?.dataset.action === "log-older";
      drawList(panel);
      el.scrollTop = el.scrollHeight - below;
      // With the last ones the button is gone: the keyboard stays in the window.
      if (isOnButton && panel.log.before === null) {
        el.tabIndex = -1;
        el.focus({ preventScroll: true });
      }
    });
  }

  function toggle({ dataset: { row } }) {
    const panel = open();
    if (panel === null) return;
    if (!panel.opened.delete(row)) panel.opened.add(row);
    drawList(panel);
  }

  return {
    follow,
    windowOf(panel) {
      const shown = (html) => ({
        ...{ title: `What was done for “${panel.title}”`, note: "", buttons: "" },
        body: `<div id="${LIST}" class="step-log">${html}</div>`,
      });
      if (panel.loadProblem !== null)
        return shown(`<p class="note note-bad">${escapeHtml(panel.loadProblem)}</p>`);
      if (panel.log === null) return shown(`<div class="decisions-wait">${say("Loading")}</div>`);
      return shown(listHtml(panel));
    },
    actions: [
      ["open-log", start],
      ["log-older", showOlder],
      ["log-more", toggle],
    ],
  };
}
