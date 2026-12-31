// What is said about one step and what can be done with it: the same in the list (board.js) and on the canvas
// (canvas.js). Everything that comes from the server is escaped.
import { asStart, escapeHtml, isActiveState } from "./design.js";
import { pathOf } from "./rail.ts";
import { headingOf } from "./runs.ts";

// The name of a step on the page. A step gets another id when the plan starts, but it stays the same step.
export const keysOf = (run) => {
  let number = 0;
  return new Map(
    run.tasks.map(({ id, kind }) => [id, `${run.id}-${kind === "task" ? (number += 1) : kind}`]),
  );
};

export const needsUser = ({ state }) => state === "Blocked" || state === "Waiting for approval";
export const isDone = ({ state }) => state === "Done";
export const isOver = ({ state }) => state === "Done" || state === "Cancelled";

// What stands at the end of a closed step: who does it, or what it still waits for. "Ready. Starts when..." is
// said in short; all of it is there when it is pointed at or opened. In a narrow window only what it waits for stays.
export function asideOf(card, { numbers, done, isProposal }) {
  if (card.state === "Cancelled") return "Cancelled";
  if (card.state === "Trying again") return "Trying again";
  const isWaiting = card.state === "Waiting";
  const needs = isWaiting
    ? card.dependencies.filter((id) => !done.has(id)).flatMap((id) => numbers.get(id) ?? [])
    : [];
  if (needs.length === 0 && (!isWaiting || isProposal)) return card.kind === "task" ? card.agentLabel : "";
  if (needs.length > 3) return `after ${needs.length} steps`;
  return needs.length > 0 ? `after ${needs.join(", ")}` : (card.statusLine.split(/[.:](?:\s|$)/)[0] ?? "");
}

const STATE_WORDS = { Blocked: "Stuck", "Waiting for approval": "Needs you", Waiting: "Waits" };
export const stateWord = ({ state }) => STATE_WORDS[state] ?? state;

const STAGES = ["Build", "Check", "Review", "Accept"];
// How far a step is. The server knows no percentages, so none are shown.
const stagesHtml = ({ step }) =>
  `<ol class="stages" aria-label="How far it is">${STAGES.map((name, index) => {
    const now = Math.max(step, 1) - 1;
    const look = index < now ? "is-past" : index === now ? "is-now" : "";
    return `<li class="${look}" ${look === "is-now" ? 'aria-current="step"' : ""}>${name}</li>`;
  }).join("")}</ol>`;

// Before the start: the step can still be changed by hand.
const changeHtml = (card, runId) =>
  `<button type="button" data-key="change" data-action="chat-op" data-op="edit-step" data-run-id="${escapeHtml(runId)}" data-task-id="${escapeHtml(card.id)}" class="btn btn-sm">Change</button>`;

export function actionsHtml(card, { runId, busy, isSelected, canChange }) {
  const isBusy = busy.has(`${runId}/${card.id}`);
  const button = ({ op, label, main }) =>
    `<button type="button" data-key="op-${op}" data-action="task-action" data-run-id="${escapeHtml(runId)}" data-task-id="${escapeHtml(card.id)}" data-op="${op}" ${isBusy ? "disabled" : ""} class="btn btn-sm ${main ? "btn-main" : ""}">${escapeHtml(label)}</button>`;
  const first = card.actions.filter(({ main }) => main);
  const others = card.actions.filter(({ main }) => !main);
  // One thing to press; the rest is one press away.
  const shown = isSelected || first.length === 0 ? [...first, ...others] : first;
  const change = canChange && card.kind === "task" ? changeHtml(card, runId) : "";
  const more =
    shown.length < card.actions.length
      ? `<button type="button" data-key="more" data-action="select-task" data-task-id="${escapeHtml(card.id)}" class="btn btn-sm btn-quiet">More</button>`
      : "";
  const html = shown.map(button).join("") + change + more;
  return html === "" ? "" : `<div class="step-actions">${html}</div>`;
}

const fact = (name, html) => (html === "" ? "" : `<div><dt>${name}</dt><dd>${html}</dd></div>`);

// What its agent did (step-log-view.js), and who accepted it, sent it back or tried it again (decisions-view.js).
const aboutPast = ({ id, kind, state, title }, isProposal, action, text) =>
  kind !== "task" || isProposal || state === "Waiting"
    ? ""
    : `<button type="button" data-action="${action}" data-task-id="${escapeHtml(id)}" data-title="${escapeHtml(headingOf(title).title)}" class="link">${text}</button>`;

function factsHtml(card, { numbers, talks, isProposal }) {
  const { rest } = headingOf(card.title);
  const needs = card.dependencies.flatMap((id) => numbers.get(id) ?? []);
  const own = talks.filter(({ a, b }) => a.id === card.id || b.id === card.id);
  const talkButtons = own.map(({ key, a, b, messages }) => {
    const other = a.id === card.id ? b : a;
    const count = `${messages.length} message${messages.length === 1 ? "" : "s"} with ${other.agentLabel}`;
    return `<button type="button" data-action="open-talk" data-key="${escapeHtml(key)}" class="link">${escapeHtml(count)}</button>`;
  });
  return `<dl class="step-facts">
    ${fact("Task", escapeHtml(rest))}
    ${fact(card.kind === "task" ? "Files" : "About", `<span class="font-mono text-xs">${escapeHtml(card.detail)}</span>`)}
    ${fact("Skills", escapeHtml(card.skills.join(", ")))}
    ${fact("Builds on", needs.length === 0 ? "" : `Step ${needs.join(", ")}`)}
    ${fact("Talked", talkButtons.join(""))}
    ${fact("Work", aboutPast(card, isProposal, "open-log", "Everything its agent did"))}
    ${fact("Decisions", aboutPast(card, isProposal, "open-decisions", "Who decided what, and why"))}
  </dl>`;
}

const says = (card) =>
  card.asks ? `<strong>You decide.</strong> ${escapeHtml(card.asks)}` : escapeHtml(asStart(card.statusLine));

// What is inside an open step. `isSelected`: the user wants to know all of it.
export const bodyHtml = (card, view) =>
  `${card.kind === "task" ? `<p class="step-who">${escapeHtml(card.agentLabel)}<span>${escapeHtml(card.role)}</span></p>${card.why ? `<p class="step-why">${escapeHtml(card.why)}</p>` : ""}` : ""}
  <p class="step-says ${view.isSelected ? "" : "line-clamp-3"}">${says(card)}</p>
  ${isActiveState(card.state) && card.kind === "task" ? stagesHtml(card) : ""}
  ${view.isSelected ? factsHtml(card, view) : ""}
  ${actionsHtml(card, view)}`;

// The steps that are to be built.
export const stepsOf = (run) =>
  run.tasks.filter(({ kind, state }) => kind === "task" && state !== "Cancelled");

// How far the plan is.
export function countHtml(run, why = "") {
  const steps = stepsOf(run);
  const [done, all] = [steps.filter(isDone).length, steps.length];
  const text = done < all ? `${done} of ${all} done` : all === 1 ? "Done" : `All ${all} steps done`;
  return all === 0 ? "" : `<p class="board-count" title="${escapeHtml(why)}">${text}</p>`;
}

// What is waiting for the user: brings them to the first of it.
export function callHtml(run) {
  const waiting = run.tasks.filter(needsUser);
  if (waiting.length === 0) return "";
  const text = waiting.length === 1 ? "1 needs you" : `${waiting.length} need you`;
  return `<button type="button" data-key="call" data-enter data-action="show-task" data-task-id="${escapeHtml(waiting[0].id)}" class="board-call">${text}</button>`;
}

// How the line to a step looks: work has passed on, is going on, or is still to come.
export function edgeLook(from, to) {
  if (from.state !== "Done") return "";
  return isActiveState(to.state) ? "is-past is-live" : "is-past";
}

// What has to be known about the whole plan to draw one step. `lit`: the steps that belong to the selected one.
export function viewOf(run, { selectedId, busy, talks, canChange }) {
  const steps = run.tasks.filter(({ kind }) => kind === "task");
  return {
    ...{ selectedId, busy, talks, canChange },
    runId: run.id,
    isProposal: run.plan.status === "proposed",
    keys: keysOf(run),
    numbers: new Map(steps.map(({ id }, index) => [id, index + 1])),
    done: new Set(run.tasks.filter(isDone).map(({ id }) => id)),
    lit: run.tasks.some(({ id }) => id === selectedId) ? pathOf(run.tasks, selectedId) : null,
  };
}
