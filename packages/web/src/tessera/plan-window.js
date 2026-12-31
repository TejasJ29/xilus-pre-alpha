/* global document, CSS */
// The window of a plan that waits for the user, and the one to change its steps by hand. The rules and the
// words are in plan-edit.ts and plan-facts.ts; here is only drawing, and asking the server.
//
// `page` is what the screen lends it, so that the state of the page stays in one place.
import { escapeHtml, renderPixelLoader } from "./design.js";
import { changeText, stopFirst } from "./give-step.ts";
import { refusalText } from "./page-logic.ts";
import { agentPick, fold, PICK, say, warning } from "./panel-parts.js";
import {
  ALL_REMOVED,
  carryOver,
  draftOfPlan,
  editStep,
  fieldProblem,
  isAllRemoved,
  isDraftChanged,
  isStepChanged,
  planNews,
  putBackStep,
  removeQuestion,
  removeSteps,
  setWait,
  stepNames,
  tasksOfDraft,
  waitsNow,
} from "./plan-edit.ts";
import { agentName, agentOptions, factsOf, othersOf, startNote } from "./plan-facts.ts";
import { agentOf, shortTitle } from "./runs.ts";

const opButton = (op, label, data = "", more = "") =>
  `<button type="button" data-action="plan-edit" data-op="${op}" ${data} ${more} class="btn btn-sm">${escapeHtml(label)}</button>`;
const quietButton = (op, label, data, more) =>
  `<button type="button" data-action="plan-edit" data-op="${op}" ${data} ${more} class="btn btn-sm btn-quiet">${escapeHtml(label)}</button>`;
const BIN =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6M10 11v6M14 11v6"/></svg>';
const idData = (id) => `data-id="${escapeHtml(id)}"`;

const factRows = (facts) =>
  `<dl class="facts">${facts
    .map(
      ({ label, text, items = [] }) =>
        `<dt>${escapeHtml(label)}</dt><dd>${escapeHtml(text)}${items.length > 0 ? `<ul class="files">${items.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>` : ""}</dd>`,
    )
    .join("")}</dl>`;

// What is said on top when the plan on screen is not the newest any more.
const newsBox = (news, label) =>
  `<div role="alert" class="note note-warn note-row">
    <p>${escapeHtml(news.text)}</p>
    ${news.canShowNew ? opButton("show-new", label) : ""}
  </div>`;

const choicesNote = ({ choicesProblem }) =>
  choicesProblem === null
    ? renderPixelLoader("Loading what the agents may do...")
    : `<div class="note note-warn note-row"><p>${escapeHtml(choicesProblem)}</p>${opButton("load-choices", "Try again")}</div>`;

export function createPlanWindow(page) {
  const { api, drafts, findRun, getPanel, openPanel, redraw } = page;
  const newestOf = (planId) => findRun(planId)?.plan;
  const newsOf = (planId, revision) => planNews({ revision }, newestOf(planId), page.isReplaced(planId));
  const unsaved = (planId) => {
    const draft = drafts.get(planId);
    return draft !== undefined && isDraftChanged(draft) ? draft : null;
  };

  // ---- The plan ----

  // The plan names the agent that was approved. The user can have given the step to another one since.
  function agentFact({ plan }, task, index) {
    const live = plan.liveTasks?.at(index);
    const reason = changeText(live?.agentChange) ?? task.assignment_reason;
    const { agentLabel } = agentOf(live?.assignedAgent ?? task.assigned_agent);
    const hint = live ? stopFirst(live) : null;
    return { label: "Agent", text: [`${agentLabel}: ${reason}`, hint].filter(Boolean).join(" ") };
  }

  function stepHtml(panel, task, index) {
    const { plan, choices } = panel;
    const numbers = task.dependencies.map((id) => plan.tasks.findIndex((other) => other.id === id) + 1);
    const [title, ...rest] = task.goal.trim().split("\n");
    const more = rest.join("\n").trim();
    const who =
      plan.status === "proposed"
        ? fold(
            panel,
            `who-${task.id}`,
            `<span class="fold-more">Who does this and what may it do?</span> ${escapeHtml(agentName(choices, task.assigned_agent))}`,
            choices === null ? choicesNote(panel) : factRows(factsOf(task, choices)),
          )
        : "";
    return `
      <li class="plan-part">
        <span class="step-number">${index + 1}</span>
        <div class="min-w-0">
          <h4 class="plan-name">${escapeHtml(title)}</h4>
          ${more ? `<p class="say is-soft whitespace-pre-wrap">${escapeHtml(more)}</p>` : ""}
          ${factRows([
            ...(who === "" ? [agentFact(panel, task, index)] : []),
            { label: "May change", text: "", items: task.allowed_files },
            { label: "Done when", text: task.acceptance_test },
            ...(numbers.length > 0 ? [{ label: "Waits for", text: stepNames(numbers) }] : []),
          ])}
          ${who}
        </div>
      </li>`;
  }

  const unsavedBox = warning("You have changes that are not saved. They are not in the plan below.");
  const savedBox = `<p role="status" class="note">Your changes are saved. Nothing has started yet.</p>`;

  function planPanel(panel, button) {
    const { plan, news, choices } = panel;
    const isOpen = plan.status === "proposed" && !news;
    const isUnsaved = isOpen && unsaved(plan.id) !== null;
    const tasks = plan.tasks ?? [];
    const others =
      plan.status === "proposed" && choices !== null
        ? fold(panel, "others", "Who else takes part?", factRows(othersOf(choices)))
        : "";
    const decide = isUnsaved
      ? button("discard", "Throw my changes away") + button("change-steps", "Go on changing", true)
      : button("reject", "Reject") +
        button("change-steps", "Change the steps") +
        button("approve", "Approve only") +
        button("approve-start", "Approve and start", true);
    return {
      title: plan.status === "proposed" ? "Approve this plan?" : "The plan",
      body: `
        ${news ? newsBox(news, "Show the new version") : ""}
        ${isUnsaved ? unsavedBox : ""}
        ${panel.isSaved && !news && !isUnsaved ? savedBox : ""}
        <h3 class="sr-only">Goal</h3><p class="say plan-goal">${escapeHtml(plan.goal)}</p>
        <h3 class="sr-only">Steps</h3><ol class="rows">${tasks.map((task, index) => stepHtml(panel, task, index)).join("")}</ol>
        ${others}`,
      note: isUnsaved
        ? "Save them or throw them away, then you can approve."
        : isOpen
          ? startNote(tasks, choices?.readers)
          : "",
      buttons: isOpen ? decide : "",
    };
  }

  // ---- Changing it ----

  // `box` gets the attributes that tie the hint and the problem to the field.
  function fieldHtml(panel, step, field, { label, hint, box, isGroup = false }) {
    const id = `edit-${field}-${step.id}`;
    const problem = panel.fieldProblem;
    const isWrong = problem?.field === field && problem.stepIds.includes(step.id);
    const ties = `aria-describedby="${escapeHtml(`${id}-hint${isWrong ? ` ${id}-problem` : ""}`)}" ${isWrong ? 'aria-invalid="true"' : ""}`;
    const text = escapeHtml(label);
    const inner = `
      ${isGroup ? `<legend>${text}</legend>` : `<label for="${escapeHtml(id)}" class="field-name">${text}</label>`}
      <p id="${escapeHtml(id)}-hint" class="field-hint">${escapeHtml(hint)}</p>
      ${box(escapeHtml(id), ties)}
      ${isWrong ? `<p id="${escapeHtml(id)}-problem" class="field-problem">${escapeHtml(problem.text)}</p>` : ""}`;
    return isGroup
      ? `<fieldset id="${escapeHtml(id)}" tabindex="-1" ${ties} class="min-w-0 focus:outline-none">${inner}</fieldset>`
      : `<div>${inner}</div>`;
  }

  const textField = (panel, step, field, { rows, max, isMono = false, ...rest }) =>
    fieldHtml(panel, step, field, {
      ...rest,
      box: (id, ties) =>
        `<textarea id="${id}" data-step="${escapeHtml(step.id)}" data-field="${field}" rows="${rows}" ${max ? `maxlength="${max}"` : ""} ${ties} class="field field-area ${isMono ? "is-code" : ""}">\n${escapeHtml(step[field])}</textarea>`,
    });

  function waitsField(panel, draft, step) {
    const others = draft.steps.filter((other) => other.id !== step.id && !other.isRemoved);
    if (others.length === 0) return "";
    const ticked = new Set(waitsNow(draft, step.id));
    return fieldHtml(panel, step, "waitsFor", {
      label: "What does it wait for?",
      hint: "It begins when the ticked steps are done. With nothing ticked it can begin right away.",
      isGroup: true,
      box: () =>
        `<div class="picks">${others
          .map(
            (other) =>
              `<label class="${PICK}"><input type="checkbox" id="wait-${escapeHtml(step.id)}-${escapeHtml(other.id)}" data-step="${escapeHtml(step.id)}" data-wait="${escapeHtml(other.id)}" ${ticked.has(other.id) ? "checked" : ""} /><span class="min-w-0 break-words">${other.number}. ${escapeHtml(shortTitle(other.goal))}</span></label>`,
          )
          .join("")}</div>`,
    });
  }

  function agentField(panel, step) {
    const { choices } = panel;
    return fieldHtml(panel, step, "agent", {
      label: "Which agent does it?",
      hint: "All of them can only work with files. A stronger Claude model uses more of your Claude allowance.",
      isGroup: true,
      box: () =>
        choices === null
          ? choicesNote(panel)
          : `<div class="picks">${agentOptions(choices, step.agent)
              .map((option) =>
                agentPick(
                  option,
                  `name="agent-${escapeHtml(step.id)}" id="agent-${escapeHtml(step.id)}-${escapeHtml(option.id)}" data-step="${escapeHtml(step.id)}" data-agent="${escapeHtml(option.id)}" ${option.id === step.agent ? "checked" : ""}`,
                ),
              )
              .join("")}</div>`,
    });
  }

  const questionHtml = ({ text, withThem }, step) => `
    <div class="note note-warn mt-0! mb-3">
      <p>${escapeHtml(text)}</p>
      <div class="mt-2.5 flex flex-wrap gap-2">
        ${opButton("keep", "Keep it", idData(step.id))}
        ${opButton("remove-one", `Remove only step ${step.number}`, idData(step.id))}
        ${opButton("remove-all", withThem, idData(step.id))}
      </div>
    </div>`;

  function editCard(panel, draft, step) {
    const title = escapeHtml(shortTitle(step.goal) || "No text yet");
    if (step.isRemoved) {
      return `<li class="line-step is-removed">
        <span class="step-number">${step.number}</span>
        <div class="is-wide"><div class="plan-name">${title}</div><div class="line-about">Removed</div></div>
        ${quietButton("put-back", "Put back", idData(step.id), `aria-label="Put step ${step.number} back"`)}
      </li>`;
    }
    const isOpen = panel.openSteps.has(step.id);
    const question = panel.asksAbout === step.id ? removeQuestion(draft, step.id) : null;
    const isWrong = panel.fieldProblem?.stepIds.includes(step.id);
    const isChanged = isStepChanged(draft, step);
    const about = `step ${step.number}`;
    return `
      <li data-edit-step="${escapeHtml(step.id)}">
        <div class="line-step">
          <span class="step-number">${step.number}</span>
          <div class="is-wide">
            <div class="plan-name">${title}</div>
            <div class="line-about"><span>${escapeHtml(agentName(panel.choices, step.agent))}</span>${isChanged ? '<span class="text-iris-text">Changed, not saved</span>' : ""}${isWrong ? '<span class="text-rose">Look at this one</span>' : ""}</div>
          </div>
          ${quietButton("toggle", isOpen ? "Close" : "Change", idData(step.id), `aria-expanded="${isOpen}" aria-label="${isOpen ? "Close" : "Change"} ${about}"`)}
          <button type="button" data-action="plan-edit" data-op="remove" ${idData(step.id)} aria-label="Remove ${about}" title="Remove" class="icon-btn">${BIN}</button>
        </div>
        ${question === null ? "" : questionHtml(question, step)}
        ${
          isOpen
            ? `<div class="edit-fields">
          ${textField(panel, step, "goal", { rows: 4, max: 8000, label: "What should it do?", hint: "The first line is the name of the step." })}
          ${textField(panel, step, "files", { rows: 3, isMono: true, label: "Which files may it change?", hint: "One per line. A whole folder ends with /, such as src/. New files count too." })}
          ${textField(panel, step, "test", { rows: 2, max: 500, label: "How can one tell that it is done?", hint: "The agent and the reviewer read this. The app does not test it by itself." })}
          ${waitsField(panel, draft, step)}
          ${agentField(panel, step)}
        </div>`
            : ""
        }
      </li>`;
  }

  function editPanel(panel, button) {
    const draft = drafts.get(panel.plan.id);
    const { news } = panel;
    return {
      title: "Change the steps",
      body: `
        ${news === null ? "" : newsBox(news, "Take the new version, keep what I typed")}
        ${panel.isCarried ? warning("This is the newest version now, with your changes on top. Look it over before you save.") : ""}
        ${say("Nothing has started yet. When you save, the app checks the plan again.")}
        ${page.hasChat(panel.plan.id) ? '<p class="small-print">If you ask the Lead for a change later, it makes new steps without your changes here.</p>' : ""}
        <ol class="rows mt-3">${draft.steps.map((step) => editCard(panel, draft, step)).join("")}</ol>`,
      // The message is at the top, and the user may be far down.
      note: news === null ? "" : "Read the message at the top first. What you typed stays.",
      buttons:
        button("discard", "Throw my changes away") +
        button("save-plan", "Save the changes", true, news !== null),
    };
  }

  // ---- What the user does ----

  async function loadChoices(panel) {
    panel.choicesProblem = null;
    const reply = await api.get(`/api/plans/${panel.plan.id}/choices`);
    if (reply.ok) panel.choices = reply.data;
    else panel.choicesProblem = `What the agents may do could not be loaded: ${refusalText(reply)}`;
    // The user can have gone from one of the two windows to the other meanwhile.
    const both = [panel.back, getPanel()?.back === panel ? getPanel() : null];
    for (const other of both) {
      if (other) Object.assign(other, { choices: panel.choices, choicesProblem: panel.choicesProblem });
    }
    if ([panel, ...both].includes(getPanel())) redraw();
  }

  const planState = (plan, more = {}) => ({
    ...{ kind: "plan", plan, planId: plan.id, choices: null, choicesProblem: null },
    news: newsOf(plan.id, plan.revision),
    ...more,
  });

  function open(plan, more) {
    openPanel(planState(plan, more));
    if (plan.status === "proposed" && getPanel().choices === null) void loadChoices(getPanel());
  }

  // `stepId`: the step to open at once.
  function openEdit(plan, stepId = null) {
    if (getPanel()?.kind !== "plan") open(plan);
    const back = getPanel();
    back.scrollTop = 0; // what is said there about unsaved changes is at its top
    const draft = unsaved(plan.id) ?? draftOfPlan(plan);
    drafts.set(plan.id, draft);
    const only = draft.steps.length === 1 ? draft.steps[0].id : null;
    openPanel({
      ...{ kind: "edit", plan, back, backLabel: "Back to the plan", isCarried: false },
      ...{ choices: back.choices, choicesProblem: back.choicesProblem, fieldProblem: null, asksAbout: null },
      openSteps: new Set([stepId ?? only].filter((id) => id !== null)),
      news: newsOf(plan.id, draft.revision),
    });
    if (stepId !== null) focusOn(`edit-goal-${stepId}`);
  }

  function focusOn(id) {
    const el = document.getElementById(id);
    el?.focus({ preventScroll: true });
    el?.scrollIntoView({ block: "center" });
  }

  const newestPlan = (panel) => {
    const now = newestOf(panel.plan.id);
    return now !== undefined && now.revision > panel.plan.revision ? now : panel.plan;
  };

  function showNew(panel) {
    const plan = newestPlan(panel);
    if (panel.kind === "plan") {
      open(plan);
      return;
    }
    drafts.set(plan.id, carryOver(drafts.get(plan.id), plan));
    Object.assign(panel, {
      plan,
      news: null,
      isCarried: true,
      fieldProblem: null,
      problem: null,
      scrollTop: 0,
    });
    redraw();
  }

  function discard(panel) {
    drafts.delete(panel.plan.id);
    open(newestPlan(panel), { choices: panel.choices });
  }

  async function save(panel) {
    const planId = panel.plan.id;
    const draft = drafts.get(planId);
    const say = (problem) => {
      panel.problem = problem;
      redraw();
    };
    if (!isDraftChanged(draft)) return say("You have not changed anything yet.");
    if (isAllRemoved(draft)) return say(ALL_REMOVED);
    Object.assign(panel, { isSending: true, problem: null, fieldProblem: null, isCarried: false });
    redraw();
    const body = { revision: draft.revision, tasks: tasksOfDraft(draft) };
    const reply = await api.send("PUT", `/api/plans/${planId}/tasks`, body);
    // Not before this window has settled, or the refresh would take the saved version for news.
    const settle = async (isNew) => {
      if (isNew) await page.refresh();
      panel.isSending = false;
    };
    // Typing goes on while it is sent: such text stays as a change that is not saved.
    const isSame = drafts.get(planId) === draft;
    if (reply.ok) {
      const plan = reply.data;
      if (isSame) drafts.delete(planId);
      else drafts.set(planId, carryOver(drafts.get(planId), plan));
      await settle(true);
      if (getPanel() === panel) open(plan, { choices: panel.choices, isSaved: true });
      return;
    }
    const found = fieldProblem(reply.body, draft);
    if (found !== null) {
      panel.fieldProblem = found;
      for (const id of found.stepIds) panel.openSteps.add(id);
      const names = stepNames(draft.steps.filter((s) => found.stepIds.includes(s.id)).map((s) => s.number));
      panel.problem = `Not saved. Look at ${names}.`;
    } else if (reply.status === 409) {
      panel.problem = "Not saved. What you typed is still here.";
      await settle(true);
      panel.news = newsOf(planId, draft.revision);
      panel.scrollTop = 0;
    } else panel.problem = `Not saved: ${refusalText(reply)}`;
    await settle(false);
    if (getPanel() !== panel) return page.toast(`${panel.problem} Open the plan again to go on.`);
    redraw();
    if (found !== null) focusOn(`edit-${found.field}-${found.stepIds[0]}`);
  }

  function act({ op, id }) {
    const panel = getPanel();
    if (panel === null || panel.isSending) return;
    if (op === "load-choices") return void loadChoices(panel);
    if (op === "show-new") return showNew(panel);
    const planId = panel.plan.id;
    const draft = drafts.get(planId);
    const remove = (ids) => {
      drafts.set(planId, removeSteps(draft, ids));
      panel.asksAbout = null;
    };
    const { openSteps } = panel;
    switch (op) {
      case "toggle":
        if (!openSteps.delete(id)) openSteps.add(id);
        break;
      case "remove":
        if (removeQuestion(draft, id) === null) remove([id]);
        else panel.asksAbout = id;
        break;
      case "remove-one":
        remove([id]);
        break;
      case "remove-all":
        remove(removeQuestion(draft, id)?.ids ?? [id]);
        break;
      case "keep":
        panel.asksAbout = null;
        break;
      case "put-back":
        drafts.set(planId, putBackStep(draft, id));
        break;
      default:
        return;
    }
    panel.problem = null;
    redraw();
    if (op === "toggle" && openSteps.has(id)) return focusOn(`edit-goal-${id}`);
    // The pressed button is gone: go to the one that has taken its place.
    const next = drafts.get(planId).steps.find((step) => step.id === id)?.isRemoved ? "put-back" : "remove";
    const wanted = panel.asksAbout === id ? "keep" : next;
    if (op !== "toggle") {
      document
        .querySelector(
          `#modal-mount [data-action="plan-edit"][data-op="${wanted}"][data-id="${CSS.escape(id)}"]`,
        )
        ?.focus({ preventScroll: true });
    }
  }

  // What is typed goes into the draft at once, so that no redraw and no closed window can lose it.
  function attach(panel, root) {
    if (panel.kind !== "edit") return;
    const planId = panel.plan.id;
    root.addEventListener("input", ({ target }) => {
      const { step, field, wait, agent } = target.dataset;
      const draft = drafts.get(planId);
      if (step === undefined || draft === undefined) return;
      if (field !== undefined) drafts.set(planId, editStep(draft, step, { [field]: target.value }));
      if (wait !== undefined) drafts.set(planId, setWait(draft, step, wait, target.checked));
      if (agent !== undefined) drafts.set(planId, editStep(draft, step, { agent }));
    });
  }

  // News from the server while one of the two windows is open.
  function follow() {
    const panel = getPanel();
    if ((panel?.kind !== "plan" && panel?.kind !== "edit") || panel.isSending) return;
    if (panel.plan.status !== "proposed") return;
    const about = panel.kind === "edit" ? drafts.get(panel.plan.id) : panel.plan;
    if (about === undefined) return;
    const news = newsOf(panel.plan.id, about.revision);
    if (JSON.stringify(news) === JSON.stringify(panel.news)) return;
    panel.news = news;
    redraw();
  }

  // The buttons at the bottom. True if this press was for here.
  function panelAction(panel, op) {
    const own = {
      "change-steps": () => openEdit(panel.plan),
      "save-plan": () => void save(panel),
      discard: () => discard(panel),
    };
    const todo = new Map(Object.entries(own)).get(op);
    todo?.();
    return todo !== undefined;
  }

  const hasUnsaved = (planId) => unsaved(planId) !== null;
  return { planPanel, editPanel, open, openEdit, act, attach, follow, panelAction, hasUnsaved };
}
