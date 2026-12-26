/* global document */
// The window in which the user gives a step to another agent. The words are in give-step.ts; here is only
// drawing, and asking the server. `page` is what the screen lends it.
import { escapeHtml, renderPixelLoader } from "./design.js";
import { giveBody, giveFirst, GIVE_LABEL, giveView } from "./give-step.ts";
import { refusalText } from "./page-logic.ts";
import { agentPick, heading, warning } from "./panel-parts.js";
import { shortTitle } from "./runs.ts";

const text = (words) => `<p class="mt-2 text-xs leading-relaxed text-[#D4D4D8]">${escapeHtml(words)}</p>`;

export function createGiveWindow({ api, liveTask, getPanel, openPanel, closePanel, redraw, send, toast }) {
  const isMine = (panel) => panel?.kind === "give";
  const taskOf = ({ runId, taskId }) => liveTask(runId, taskId);
  // All that the window says about the step. When it changes, the window has to be drawn anew.
  const keyOf = (task) =>
    JSON.stringify([
      ...[task?.status, task?.review, task?.assignedAgent, task?.agentProblem, task?.submittedCommit],
    ]);

  // Agents can be switched on and off meanwhile, so this is asked each time.
  async function loadChoices(panel) {
    const reply = await api.get(`/api/plans/${panel.runId}/choices`);
    if (reply.ok) panel.choices = reply.data;
    panel.choicesProblem = reply.ok ? null : `The agents could not be loaded: ${refusalText(reply)}`;
    if (getPanel() === panel) redraw();
  }

  function open(runId, taskId) {
    openPanel({
      ...{ kind: "give", runId, taskId, picked: null, choices: null, choicesProblem: null },
      drawn: keyOf(liveTask(runId, taskId)),
    });
    void loadChoices(getPanel());
  }

  function choicesHtml({ choices, choicesProblem, picked }, view) {
    if (choices === null) {
      return choicesProblem === null ? renderPixelLoader("Loading the agents...") : warning(choicesProblem);
    }
    if (view.options.length === 0) {
      return warning("No other agent can be used now. Switch one on in the settings, under Connectors.");
    }
    const picks = view.options.map((option) =>
      agentPick(
        option,
        `name="give-agent" id="give-${escapeHtml(option.id)}" data-give="${escapeHtml(option.id)}" ${option.id === picked ? "checked" : ""}`,
      ),
    );
    return `<fieldset><legend class="sr-only">Which agent gets it?</legend><div class="space-y-1.5">${picks.join("")}</div></fieldset>`;
  }

  function draw(panel, button) {
    const task = taskOf(panel);
    const first = task === undefined ? "This step is gone." : giveFirst(task);
    if (first !== null)
      return { title: GIVE_LABEL, body: text(first), note: "", buttons: "", close: "Close" };
    const none = { agents: [], unavailable: [] };
    const view = giveView(task, panel.choices ?? none, panel.picked);
    return {
      title: GIVE_LABEL,
      body: `
        ${heading(shortTitle(task.goal))}
        ${text(`${view.now} has it now.`)}
        ${view.why === null ? "" : warning(view.why)}
        ${heading("Which agent gets it?")}
        ${choicesHtml(panel, view)}
        ${view.company === null ? "" : warning(view.company)}
        ${heading("What happens then")}
        ${text(view.happens)}`,
      note: "",
      buttons: button("give", escapeHtml(view.button ?? "Pick an agent first"), true, view.button === null),
      close: "Leave it as it is",
    };
  }

  function attach(panel) {
    if (!isMine(panel)) return;
    for (const box of document.querySelectorAll("[data-give]")) {
      box.addEventListener("change", () => {
        panel.picked = box.dataset.give;
        redraw();
      });
    }
  }

  // True if the press belongs to this window.
  function panelAction(panel, op) {
    if (!isMine(panel) || op !== "give") return false;
    const task = taskOf(panel);
    if (task === undefined || panel.picked === null) return true;
    const body = giveBody(task, panel.picked);
    void send(panel, `/api/tasks/${panel.taskId}/agent`, body, (data) => {
      closePanel(panel);
      toast(data);
    }).then(() => {
      // Refused: perhaps because the agent was switched off meanwhile.
      if (getPanel() === panel) void loadChoices(panel);
    });
    return true;
  }

  // The step can move on while the window is open, for example because its turn has come.
  function follow() {
    const panel = getPanel();
    if (!isMine(panel) || panel.isSending || keyOf(taskOf(panel)) === panel.drawn) return;
    panel.drawn = keyOf(taskOf(panel));
    panel.problem = null;
    redraw();
    void loadChoices(panel);
  }

  return { open, draw, attach, panelAction, follow };
}
