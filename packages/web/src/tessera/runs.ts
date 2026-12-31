import { shortTitle } from "../../../core/src/plan/short-title.ts";
import { CAUSE_WORDS } from "../../../core/src/run/cause-words.ts";
import { inLocalTime, pausedLine, type Paused as PauseFacts } from "./allowance.ts";
import { checksChanged } from "./final-steps.ts";
import type { Secrets } from "./not-secret.ts";
import type { UndoView } from "./undo.ts";

export { shortTitle };

// Turns what the server sends about plans into what the Tessera screen draws: "runs" with cards on a
// board. No drawing and no requests here, so the rules can be tested without a browser.

export type CardState =
  | "Waiting"
  | "Starting"
  | "Working"
  | "Checking"
  | "Reviewing"
  | "Waiting for approval"
  | "Done"
  | "Blocked"
  | "Cancelled"
  | "Trying again";

export type CardAction = { op: string; label: string; main: boolean };

export type Card = {
  id: string;
  kind: "lead" | "task" | "final";
  title: string;
  role: string;
  agent: string; // which little figure is drawn
  agentLabel: string;
  why?: string; // one quiet line on why this agent has the step
  detail: string; // the small line under the name
  skills: string[]; // the advice its agent loaded before it began
  state: CardState;
  step: number; // 0 to 5: how many steps are behind it. The server knows no percentages.
  statusLine: string;
  isPaused?: boolean; // shown open: the user should see why it stands still
  blockedReason: string | null;
  asks: string | null; // why this is left to the user, when the Lead accepts the other steps
  dependencies: string[];
  actions: CardAction[];
  column: number;
  row: number;
};

export type PlanTask = {
  id: string;
  goal: string;
  allowed_files: string[];
  acceptance_test: string;
  dependencies: string[];
  role?: string;
  assigned_agent: string;
  assignment_reason: string;
  size?: string;
  size_reason?: string;
};

type Paused = PauseFacts | null;
export type CutOff = { goesOn: "by_itself" | "on_go_on" | "try_again"; why: string | null };

export type CheckResult = "passed" | "failed" | "unclear" | "stopped" | "not_run";
// `project`: the project's own checks. `reviewer`: the second agent, that only reads.
export type Checks = { project: CheckResult; reviewer: CheckResult };

export type LiveTask = {
  allowedFiles?: string[];
  submittedAt?: string | null; // when its newest work was handed in
  retryWaiting?: boolean; // a new try was asked for and starts by itself
  id: string;
  goal: string;
  role: string | null;
  assignedAgent?: string | null;
  status: string;
  dependencies: string[];
  waitingFor: string[];
  blockedReason: string | null;
  secrets?: Secrets | null; // blocked because its work seems to hold a key
  paused: Paused;
  cutOff?: CutOff | null; // blocked only because the app was closed while it ran
  review: string | null;
  failedReviews: number;
  submittedCommit: string | null;
  checkFiles: string[];
  skills?: string[];
  leadAsks?: string | null;
  checks?: Checks; // what the project's checks and the reviewer said about its newest work
  correctionWaits?: boolean; // `leadAsks` is a correction the Lead wants, and its agent has not begun
  approvedBy?: string | null;
  agentProblem?: string | null; // why its agent cannot work on it now
  agentChange?: AgentChange | null; // the last time it got another agent
  size?: { size: string; reason: string | null } | null; // how heavy the Lead judged it
  chosenByUser?: boolean;
  repairing?: string | null; // the app is about to try it again by itself, because of this
  needs?: { text: string; newTry: boolean } | null; // blocked: what the user has to do
  triedAgain?: string | null; // the cause of the last time the app tried again by itself
};

// `why`: set when the app did it by itself.
export type AgentChange = {
  from: string | null;
  to: string;
  at: string;
  hasBegun: boolean;
  why?: string | null;
};

// What one agent wrote to another. `from` and `to`: the id of a task, "lead" or "team".
export type Message = {
  id: number;
  kind: "note" | "question" | "answer";
  from: string;
  to: string;
  text: string;
  timestamp: string;
  reply?: "given" | "coming" | "none"; // only for a question: if an answer came, or still can
};

export type FinalView = {
  state: string;
  branch: string | null;
  candidate: string | null;
  planTip: string | null;
  reason: string | null;
  findings: string | null;
  contents: {
    commits: { commit: string; subject: string; notFromPlan: boolean }[];
    moreCommits: number;
    files: { path: string; notFromPlan: boolean }[];
    moreFiles: number;
    // Counted over all of them, also those that are not in the two lists.
    commitsNotFromPlan?: number;
    filesNotFromPlan?: number;
    checkFiles: string[];
  } | null;
  mainSince: {
    commits: { commit: string; subject: string }[];
    moreCommits: number;
    commitsNotByApp?: number; // of all, listed or not
    isRewritten?: boolean; // where main was when the plan began is not part of it any more
  } | null;
  paused: Paused;
  checks?: Checks; // of the last check of the whole plan, if it is about what is shown
  undo?: UndoView | null; // only for a plan that is, or was, in main
};

// GET /api/plans/:id. Plans in the list, and plans that are not approved, have no live tasks.
export type Plan = {
  basicCheck?: boolean; // the app added a check script, because the project had none
  id: string;
  goal: string;
  template: string | null;
  team?: { addedRoles: { name: string; description: string; isAuto?: boolean }[] } | null;
  status: string;
  tasks: PlanTask[] | null;
  error: string | null;
  revision: number;
  createdAt: string;
  liveTasks?: LiveTask[];
  messages?: Message[];
  final?: FinalView | null;
};

export type Run = {
  id: string;
  title: string;
  goal: string;
  createdAt: string;
  plan: Plan;
  leadDecides: boolean;
  tasks: Card[];
};

const LEAD_ID = "lead";
const FINAL_ID = "final";
const act = (op: string, label: string, main = false): CardAction => ({ op, label, main });

// The first line of a goal is its name, the others say more. A long first line is cut, and is then said in full.
export function headingOf(goal: string): { title: string; rest: string } {
  const [line = "", ...more] = goal.trim().split("\n");
  const title = shortTitle(goal);
  return { title, rest: (title === line ? more : [line, ...more]).join(" ").trim() };
}

// Claude only reports the allowance while one of the app's own agents runs, so a number can be old.
export function allowanceNote(windows: { seenAt: string }[], now = Date.now()): string {
  const newest = Math.max(...windows.map(({ seenAt }) => Date.parse(seenAt)));
  if (!Number.isFinite(newest)) return "Shown once a Claude agent has run.";
  return `Measured ${timeAgo(new Date(newest).toISOString(), now).toLowerCase()}, when a Claude agent last ran.`;
}

export function timeAgo(iso: string, now = Date.now()): string {
  const minutes = Math.floor((now - Date.parse(iso)) / 60_000);
  if (!Number.isFinite(minutes)) return "";
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`;
}

type Look = Pick<Card, "state" | "step" | "statusLine" | "isPaused" | "blockedReason" | "asks" | "actions">;
const look = (state: CardState, step: number, statusLine: string, actions: CardAction[] = []): Look => ({
  state,
  step,
  statusLine,
  blockedReason: null,
  asks: null,
  actions,
});
const blocked = (why: string, actions: CardAction[]): Look => {
  const reason = inLocalTime(why);
  return { ...look("Blocked", 0, reason, actions), blockedReason: reason };
};

const STOP = act("stop", "Stop");
const CANCEL = act("cancel", "Cancel");

export const GIVE_LABEL = "Give this step to another agent";
const give = (main = false) => act("give", GIVE_LABEL, main);
const GIVE = give();
const GIVE_SHORT = act("give", "To another agent"); // beside many others there is no room for more

export const asSentence = (text: string) =>
  `${text.charAt(0).toUpperCase()}${text.slice(1).replace(/[.\s]*$/, "")}.`;

// Why a step stands still, for both pages. When its agent cannot be used, what helps then is said too.
export function stuckText(task: LiveTask, why: string | null): string {
  const problem = task.agentProblem;
  if (!problem) return why ?? "";
  // Some of the server's reasons name it already.
  const helps = /another agent/.test(problem) ? "" : ` ${GIVE_LABEL}.`;
  const said = `${asSentence(problem)}${helps}`;
  return why === null || why.includes(problem) ? said : `${why.replace(/[.\s]*$/, ".")} ${said}`;
}

export const NOT_COLLECTED = "You approved it, but it could not be added to the plan. Approve it again.";
export const LEAD_NOT_COLLECTED =
  "The Lead accepted it, but it could not be added to the plan. Approve it yourself to try again.";

export const CHECKS_CUT_OFF = "The app was restarted while this work was being checked. Press Check again.";

function lookOfReview(task: LiveTask): Look {
  switch (task.review) {
    case "checking":
      return look("Checking", 2, "The project's own checks are running.", [STOP]);
    case "reviewing":
      return look("Reviewing", 3, "The reviewer agent is reading the change.", [STOP]);
    case "lead_deciding":
      return look("Reviewing", 4, "Checks passed. The Lead is deciding if this work is accepted.", [STOP]);
    case "waiting_for_approval":
      return {
        ...look(
          "Waiting for approval",
          4,
          task.leadAsks ?? "Checks and review passed. Look at the change and decide.",
          [act("open-work", "Review", true), GIVE],
        ),
        asks: task.leadAsks ?? null,
      };
    case "approved":
      // Collecting is tried right with the approval, so this only stays when that failed. The server
      // does not try again by itself.
      return look(
        "Waiting for approval",
        4,
        task.approvedBy === "lead" ? LEAD_NOT_COLLECTED : NOT_COLLECTED,
        [act("open-work", "Review", true)],
      );
    default:
      return blocked(CHECKS_CUT_OFF, [act("check", "Check again", true), GIVE, CANCEL]);
  }
}

export const PICKING_UP = "The app was closed while this ran. It goes on by itself.";
const GO_ON = act("go-on-task", "Go on", true);

// A step that was cut off by closing the app. Only one that cannot go on by itself needs the user.
function lookOfCutOff(task: LiveTask, { goesOn, why }: CutOff): Look {
  const isAgentOff = Boolean(task.agentProblem);
  if (goesOn === "by_itself") {
    return look("Waiting", 0, stuckText(task, PICKING_UP), [STOP, CANCEL]);
  }
  const reason = why ?? "The app was closed while this ran.";
  const said = stuckText(task, `${asSentence(reason)} The files written so far are kept.`);
  const main = goesOn === "on_go_on" ? GO_ON : act("retry", "Try again", !isAgentOff);
  return blocked(said, [...(isAgentOff ? [give(true), main] : [main, GIVE_SHORT]), CANCEL]);
}

export const RETRY_WAITS = "The new try waits for its turn. It starts by itself.";

export function lookOfTask(task: LiveTask): Look {
  switch (task.status) {
    case "todo":
      // One that waits for others is not stuck yet, but its agent will be missing when its turn comes.
      if (task.agentProblem) {
        const isNext = task.waitingFor.length === 0;
        const reason = stuckText(task, null);
        const actions = [give(true), CANCEL];
        return isNext ? blocked(reason, actions) : look("Waiting", 0, reason, actions);
      }
      return look(
        "Waiting",
        0,
        task.waitingFor.length > 0
          ? `Waits for ${task.waitingFor.length} other task${task.waitingFor.length === 1 ? "" : "s"}.`
          : "Ready. Starts when a place is free.",
        [GIVE, CANCEL],
      );
    case "claimed":
      return look("Starting", 0, "Loading the skills that fit, and getting its own folder.", [STOP]);
    case "working":
      return look("Working", 1, "The agent is changing files in its own folder.", [STOP]);
    case "review":
      return lookOfReview(task);
    case "done":
      return look(
        "Done",
        5,
        `${task.approvedBy === "lead" ? "The Lead accepted it" : "Approved"}. It is part of the plan now.`,
        [act("open-change", "See the change")],
      );
    case "cancelled":
      return look("Cancelled", 0, "Cancelled.");
    default:
      return lookOfBlocked(task);
  }
}

function lookOfBlocked(task: LiveTask): Look {
  // Its agent cannot be used, so trying again with it would only be refused.
  const isAgentOff = Boolean(task.agentProblem);
  // A pause is no failure, so it is not shown in red. "try_again": it cannot go on where it was, so waiting
  // would not help.
  if (task.repairing) {
    // Calm: nothing is asked of the user. Stop keeps it where it is.
    return look("Trying again", 0, "Trying again by itself.", [STOP, CANCEL]);
  }
  if (task.paused !== null) {
    const anew = task.paused.goesOn === "try_again" ? [act("retry", "Try again", !isAgentOff)] : [];
    const line = stuckText(task, pausedLine(task.paused));
    const actions = isAgentOff ? [give(true), ...anew, CANCEL] : [...anew, GIVE, CANCEL];
    return { ...look("Waiting", 0, line, actions), isPaused: true };
  }
  if (task.retryWaiting !== true && task.cutOff) return lookOfCutOff(task, task.cutOff);
  if (task.retryWaiting === true) {
    return look("Waiting", 0, stuckText(task, RETRY_WAITS), [give(isAgentOff), CANCEL]);
  }
  // Where building it again cannot change anything, there is no Fix it.
  if (task.needs && !task.needs.newTry && !task.secrets) {
    const main =
      task.submittedCommit === null ? act("retry", "Try again", true) : act("check", "Check again", true);
    return blocked(stuckText(task, task.needs.text), [main, ...(isAgentOff ? [give()] : []), CANCEL]);
  }
  // A finding comes first: saying that it is no secret needs no agent.
  const finding = task.secrets ? [act("check-secret", "Check the finding", true)] : [];
  const isGiveMain = isAgentOff && finding.length === 0;
  const again = [act("fix-task", "Fix it", !task.secrets && !isAgentOff), act("retry", "Try again")];
  const why = task.blockedReason ?? "Blocked, without a reason.";
  const said = task.needs ? `${asSentence(why)} ${task.needs.text}` : why;
  return blocked(stuckText(task, said), [
    ...finding,
    ...(isAgentOff ? [give(isGiveMain), ...again] : [...again, GIVE_SHORT]),
    // Only finished work can be checked again; the server refuses it otherwise.
    ...(task.submittedCommit === null ? [] : [act("check", "Check again")]),
    CANCEL,
  ]);
}

function lookOfLead(plan: Plan, leadDecides: boolean): Look {
  const count = plan.tasks?.length ?? 0;
  const tasks = `${count} task${count === 1 ? "" : "s"}`;
  switch (plan.status) {
    case "planning":
      return look("Working", 1, "Reading the project and splitting the goal into tasks.");
    case "proposed":
      return look("Waiting for approval", 4, `Proposes ${tasks}. Nothing has started.`, [
        act("open-plan", "Review plan", true),
      ]);
    case "failed":
      return blocked(plan.error ?? "The plan could not be made.", []);
    case "rejected":
      return look("Cancelled", 0, "You rejected this plan.", [act("open-plan", "Show plan")]);
    default: {
      const waits = needsStart(plan, leadDecides);
      const line = waits && wasStarted(plan) ? STANDS_STILL : `Plan with ${tasks} approved.`;
      return look("Done", 5, line, [
        ...(waits ? [act("start", "Start", true)] : []),
        act("open-plan", "Show plan"),
      ]);
    }
  }
}

const isReady = (task: LiveTask) => task.status === "todo" && task.waitingFor.length === 0;

// Its checks passed, and nobody has decided on it or said why the user must. Or the Lead wants a correction
// that has not begun.
export const waitsForLead = (task: LiveTask) =>
  task.review === "waiting_for_approval" && (!task.leadAsks || task.correctionWaits === true);

// Not started yet, or the app was started again. Tasks that wait for others start by themselves, so Start
// is only for one that is ready. With Auto on the Lead looks at finished work right away, except after a
// restart: then that waits for Start too.
const needsStart = ({ liveTasks = [] }: Plan, leadDecides: boolean) =>
  (liveTasks.some(isReady) && !liveTasks.some(isBusy)) || (leadDecides && liveTasks.some(waitsForLead));

export const wasStarted = ({ liveTasks = [] }: Plan) =>
  liveTasks.some(({ status }) => status !== "todo" && status !== "cancelled");
export const STANDS_STILL = "Since the restart nothing of it runs. Press Start to go on.";
const LEAD_HAS_NOT_LOOKED = "The Lead has not looked at this yet. Press Start, or decide yourself.";
const START_CORRECTS = "Press Start to have this corrected, or decide yourself.";

// With Auto on, for a step that Start hands to the Lead or to its agent.
const lookOfWaiting = ({ leadAsks }: LiveTask) => ({
  statusLine: leadAsks ? START_CORRECTS : LEAD_HAS_NOT_LOOKED,
  asks: leadAsks ? `${START_CORRECTS}\n${leadAsks}` : null,
  actions: [act("open-work", "Review"), GIVE],
});

const isBusy = (task: LiveTask) =>
  task.status === "claimed" ||
  task.status === "working" ||
  (task.status === "review" && ["checking", "reviewing", "lead_deciding"].includes(task.review ?? ""));

// The plan stays "Done" whatever the undo checks said: nothing changes until the user wants it to.
// Sends the plan's own branch to GitHub, after a window that says what goes where.
const PULL_REQUEST = act("open-pr", "Open a pull request");

function lookOfMerged(undo: UndoView | null, main: string): Look {
  const details = act("open-final", "Details");
  if (undo === null) return look("Done", 5, `This plan is in ${main}.`, [details, PULL_REQUEST]);
  const open = act("open-undo", "Undo");
  if (undo.state === "checking") {
    return look("Checking", 2, "Checking your project without this plan.", [act("stop-undo", "Stop"), open]);
  }
  const about = new Map([
    ["waiting_for_ok", " The checks without it passed."],
    ["checks_failed", " The checks fail without it."],
  ]);
  return look("Done", 5, `This plan is in ${main}.${about.get(undo.state) ?? ""}`, [details, open]);
}

export const CHECKS_CHANGED = "This plan changes the checks themselves. Look closely before your final OK.";

export function lookOfFinal(final: FinalView): Look {
  const main = final.branch ?? "main";
  const drop = act("drop-plan", "Drop");
  switch (final.state) {
    case "needs_check":
      if (final.paused !== null) return { ...look("Waiting", 0, pausedLine(final.paused)), isPaused: true };
      return look("Waiting for approval", 1, `All tasks are done. Check them together with ${main}.`, [
        act("check-plan", "Check plan", true),
        drop,
      ]);
    case "checking":
      return look("Checking", 2, "Checking everything together.", [act("stop-check-plan", "Stop")]);
    case "reviewing":
      return look("Reviewing", 3, "The reviewer agent is reading the whole plan.", [
        act("stop-check-plan", "Stop"),
      ]);
    case "waiting_for_ok":
      return look("Waiting for approval", 4, `Everything passed. Your final OK brings it into ${main}.`, [
        act("open-final", "Review", true),
        PULL_REQUEST,
      ]);
    case "failed":
      return blocked(final.reason ?? final.findings ?? "The whole plan did not pass its checks.", [
        ...(final.findings === null ? [] : [act("fix-plan", "Fix it", true)]),
        act("check-plan", "Check again", final.findings === null),
        act("open-final", "Details"),
        drop,
      ]);
    case "merged":
      return lookOfMerged(final.undo ?? null, main);
    case "undone":
      return look("Cancelled", 0, `Was in ${main} and was taken out again.`);
    case "dropped":
      return look("Cancelled", 0, "You dropped this plan.");
    default:
      return look("Waiting", 0, "Comes when all tasks are done.");
  }
}

const AGENT_NAMES = new Map([
  ["claude", "Claude"],
  ["codex", "Codex"],
  ["opencode", "OpenCode"],
]);

// "claude-sonnet" is drawn as Claude and named "Claude Sonnet".
export function agentOf(id: string | undefined): { agent: string; agentLabel: string } {
  const [tool = "", ...model] = (id ?? "").split("-");
  const agent = AGENT_NAMES.get(tool);
  if (agent === undefined) return { agent: "Agent", agentLabel: id ?? "Agent" };
  const words = model.map((word) => word.charAt(0).toUpperCase() + word.slice(1));
  return { agent, agentLabel: [agent, ...words].join(" ") };
}

export function sizeLine(size: string | undefined, reason: string | null | undefined): string {
  if (size === undefined) return "";
  const what = `A ${size} step`;
  return reason ? `${what}: ${reason.replace(/[.\s]*$/, "")}.` : `${what}.`;
}

// The small letters under the agent: why a step is tried again, was tried again, or has this agent.
export function noteOf(task: LiveTask): string {
  if (task.repairing) return asSentence(task.repairing);
  const cause = CAUSE_WORDS.get(task.triedAgain ?? "");
  const again = cause === undefined ? "" : `Tried again by itself, because ${cause}.`;
  return [whyThisAgent(task), again].filter(Boolean).join(" ");
}

// Why the step has its agent, in one line. A handing over says more than the size.
export function whyThisAgent({ agentChange, chosenByUser, size }: LiveTask): string {
  if (agentChange?.why) {
    const { from } = agentChange;
    const before = from === null ? "" : ` ${agentOf(from).agentLabel} had it before.`;
    return `${agentChange.why}${before}`;
  }
  if (chosenByUser) return "You chose this agent.";
  return sizeLine(size?.size, size?.reason);
}

type Unplaced = Omit<Card, "column" | "row">;

// Each card goes one column to the right of the last card it depends on.
export function place(cards: Unplaced[]): Card[] {
  const byId = new Map(cards.map((card) => [card.id, card]));
  const columns = new Map<string, number>();
  function columnOf(id: string, above: string[]): number {
    const known = columns.get(id);
    if (known !== undefined) return known;
    // The server refuses circles; this only keeps an odd reply from hanging the page.
    const before = (byId.get(id)?.dependencies ?? []).filter((d) => byId.has(d) && !above.includes(d));
    const column = Math.max(-1, ...before.map((d) => columnOf(d, [...above, id]))) + 1;
    columns.set(id, column);
    return column;
  }
  const used = new Map<number, number>();
  return cards.map((card) => {
    const column = columnOf(card.id, []);
    const row = used.get(column) ?? 0;
    used.set(column, row + 1);
    return { ...card, column, row };
  });
}

// An agent the user added is shown by the name they gave it. Its id is "added-1", "added-2", ...
function roleName(plan: Plan, role: string | null | undefined): string {
  const number = Number(/^added-(\d+)$/.exec(role ?? "")?.[1] ?? 0);
  return (number > 0 ? plan.team?.addedRoles.at(number - 1)?.name : undefined) ?? role ?? "Builder";
}

const isCancelled = (task: LiveTask) => task.status === "cancelled";
const isAllCancelled = ({ liveTasks = [] }: Plan) => liveTasks.length > 0 && liveTasks.every(isCancelled);
const NEVER_STARTS = "It builds on a step that was cancelled, so it can never start. Cancel it too.";

function taskCards(plan: Plan, leadDecides: boolean): Unplaced[] {
  const planned = plan.tasks ?? [];
  if (plan.liveTasks === undefined) {
    const isOpen = plan.status === "proposed";
    return planned.map((task) => ({
      id: task.id,
      kind: "task",
      title: task.goal,
      role: roleName(plan, task.role),
      ...agentOf(task.assigned_agent),
      why: sizeLine(task.size, task.size_reason),
      detail: task.allowed_files.join(", "),
      skills: [],
      ...look(isOpen ? "Waiting" : "Cancelled", 0, isOpen ? "Proposed. Not started." : "Never started."),
      dependencies: task.dependencies.length > 0 ? task.dependencies : [LEAD_ID],
    }));
  }
  const isIdle = needsStart(plan, leadDecides);
  const cancelled = new Set(plan.liveTasks.filter(isCancelled).map((task) => task.id));
  return plan.liveTasks.map((task, index) => {
    // The server only starts a task when all it builds on is done, and a cancelled one never is.
    const canNeverStart = task.status === "todo" && task.waitingFor.some((id) => cancelled.has(id));
    // Approving makes the live tasks in the order of the plan. The goal is compared to be sure.
    const source = planned.at(index)?.goal === task.goal ? planned.at(index) : undefined;
    return {
      id: task.id,
      kind: "task",
      title: task.goal,
      role: roleName(plan, task.role),
      // The plan names the agent that was approved. The user can have given the step to another one since.
      ...agentOf(task.assignedAgent ?? source?.assigned_agent),
      why: noteOf(task),
      detail: (source?.allowed_files ?? task.allowedFiles ?? []).join(", "),
      skills: task.skills ?? [],
      ...(canNeverStart ? blocked(NEVER_STARTS, [CANCEL]) : lookOfTask(task)),
      ...(isIdle && isReady(task) && !task.agentProblem ? { statusLine: "Ready. Press Start." } : {}),
      ...(leadDecides && waitsForLead(task) ? lookOfWaiting(task) : {}),
      dependencies: task.dependencies.length > 0 ? task.dependencies : [LEAD_ID],
    };
  });
}

// For the last look before the final OK: "everything passed" says less then.
export const changesChecks = (plan: Plan) =>
  plan.final?.state === "waiting_for_ok" && checksChanged(plan) !== null;

// `leadDecides`: Auto is on, and nothing keeps the Lead from looking at finished steps now.
export function runFromPlan(plan: Plan, { leadDecides = false, now = Date.now() } = {}): Run {
  const lead: Unplaced = {
    id: LEAD_ID,
    kind: "lead",
    title: "Split the goal into tasks",
    role: "plans the work",
    agent: "Lead",
    agentLabel: "Lead",
    detail: "reads only",
    skills: [],
    ...lookOfLead(plan, leadDecides),
    dependencies: [],
  };
  const tasks = taskCards(plan, leadDecides);
  const cards = [lead, ...tasks];
  if (plan.final) {
    const needed = new Set(tasks.flatMap((task) => task.dependencies));
    cards.push({
      id: FINAL_ID,
      kind: "final",
      title: `Bring the plan into ${plan.final.branch ?? "main"}`,
      role: "whole plan",
      agent: "Reviewer",
      agentLabel: "Final check",
      detail: plan.final.branch ?? "main",
      skills: [],
      ...(isAllCancelled(plan)
        ? look("Cancelled", 0, "Every step was cancelled, so there is nothing to bring in.")
        : lookOfFinal(plan.final)),
      ...(changesChecks(plan) ? { statusLine: CHECKS_CHANGED } : {}),
      dependencies: tasks.filter((task) => !needed.has(task.id)).map((task) => task.id),
    });
  }
  return {
    id: plan.id,
    title: shortTitle(plan.goal),
    goal: plan.goal,
    createdAt: timeAgo(plan.createdAt, now),
    plan,
    leadDecides,
    tasks: place(cards),
  };
}

// One word for the whole run, for the list on the left. What needs the user comes first.
export function summaryState(run: Run): CardState {
  const has = (...states: CardState[]) => run.tasks.some((task) => states.includes(task.state));
  if (has("Blocked")) return "Blocked";
  if (has("Waiting for approval")) return "Waiting for approval";
  if (has("Starting", "Working", "Checking", "Reviewing")) return "Working";
  const end = run.plan.final?.state;
  // "undone": its tasks are still done, but nothing of it is in the project any more.
  if (run.plan.status === "rejected" || end === "dropped" || end === "undone") return "Cancelled";
  if (isAllCancelled(run.plan)) return "Cancelled";
  return has("Waiting") ? "Waiting" : "Done";
}
