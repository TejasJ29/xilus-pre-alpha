// Turns a chat with the Lead, and the plans that came out of it, into what the chat shows. No drawing and
// no requests here, so the rules can be tested without a browser. The words are for someone who does not
// program: no commits, branches or worktrees.
import { inLocalTime } from "./allowance.ts";
import {
  changesChecks,
  CHECKS_CHANGED,
  shortTitle,
  STANDS_STILL,
  summaryState,
  waitsForLead,
  wasStarted,
  type Card,
  type CardState,
  type LiveTask,
  type Run,
} from "./runs.ts";

export const MAX_CHAT_TEXT = 8000; // the server's own limit

export type ChatSummary = {
  id: string;
  title: string;
  template: string;
  createdAt: string;
  planIds: string[]; // oldest first
  state?: Turn["state"]; // of its newest answer
  turns?: number;
  pinned?: boolean;
  archived?: boolean;
};

export type Proposal = {
  summary: string[];
  planId: string | null;
  planProblem: string | null;
  draft?: string | null; // plan mode: the written plan, while the user has not said to use it
};

// What the Lead wants an agent to correct. `step`: its number in the plan, or null for the whole work.
export type Fix = { planId: string; step: number | null; note: string };

export type ChatFile = { id: string; name: string; kind: "image" | "text"; size: number };

export type Turn = {
  text: string;
  files?: ChatFile[];
  planMode?: boolean;
  askedAt: string;
  answeredAt: string | null;
  state: "answering" | "ready" | "failed";
  reason: string | null;
  pausedUntil: string | null;
  answer: { message: string; choices: string[]; proposal: Proposal | null; fix?: Fix | null } | null;
};

export type Chat = { id: string; template: string; state: Turn["state"]; turns: Turn[] };

export type ChatButton = { op: string; label: string; main: boolean; taskId: string | null };
export type Tone = "busy" | "waits" | "done" | "problem" | "quiet";
export type Step = {
  id?: string; // once it is there to be done
  title: string;
  status: string;
  tone: Tone;
  problem: string | null;
  asks: string | null; // why the user has to decide on it
  buttons: ChatButton[];
};

export type PlanCard = {
  planId: string | null;
  revision: number | null; // what Start approves: exactly the version on this card
  title: string;
  status: string;
  tone: Tone;
  problem: string | null;
  summary: string[];
  draft?: string; // shown in place of the summary
  newAgents: { name: string; description: string }[]; // created by the Lead for this work
  steps: Step[];
  buttons: ChatButton[];
};

export type ChatItem =
  | { kind: "user"; key: string; text: string; files?: ChatFile[] }
  | { kind: "lead"; key: string; text: string; choices: string[] }
  | { kind: "answering"; key: string }
  | { kind: "waiting"; key: string; text: string; files?: ChatFile[] } // written while the Lead answers
  | { kind: "problem"; key: string; text: string; buttons: ChatButton[] }
  | { kind: "fix"; key: string; planId: string; note: string; button: ChatButton | null }
  | { kind: "plan"; key: string; card: PlanCard };

const button = (op: string, label: string, main = false, taskId: string | null = null): ChatButton => ({
  op,
  label,
  main,
  taskId,
});
const CHANGE = button("change", "Change something");

const STEP_WORDS = new Map<CardState, [string, Tone]>([
  ["Waiting", ["Next in line", "quiet"]],
  ["Starting", ["Getting ready", "busy"]],
  ["Working", ["Building", "busy"]],
  ["Checking", ["Checking it", "busy"]],
  ["Reviewing", ["A second agent is looking it over", "busy"]],
  ["Waiting for approval", ["Ready for you to look at", "waits"]],
  ["Done", ["Done", "done"]],
  ["Blocked", ["Stuck, needs your help", "problem"]],
  ["Cancelled", ["Cancelled", "quiet"]],
]);

// The buttons of a step that matter in the chat. Stopping and cancelling stay on the board.
const STEP_BUTTONS = new Map([
  ["open-work", "Look at it"],
  ["open-change", "See the change"],
  ["check-secret", "Check the finding"],
  ["fix-task", "Fix it"],
  ["retry", "Try again"],
  ["give", "Give it to another agent"],
  ["check", "Check again"],
]);
const FINAL_BUTTONS = new Map([
  ["fix-plan", "Fix these problems"],
  ["check-plan", "Check everything"],
  ["open-final", "Look at the result"],
  ["open-pr", "Open a pull request"],
  ["open-undo", "Undo this plan"],
  ["stop-undo", "Stop the checks"],
]);

// Then the report about it is whole.
const OVER = new Set(["merged", "undone", "dropped"]);

// All steps are collected, so there is something to look at.
const PREVIEW_STATES = new Set(["needs_check", "waiting_for_ok", "failed", "merged"]);

function buttonsOf(card: Card, labels: Map<string, string>): ChatButton[] {
  return card.actions.flatMap(({ op, main }) => {
    const label = labels.get(op);
    return label === undefined ? [] : [button(op, label, main, card.id)];
  });
}

const isLeftToLead = (run: Run, live: LiveTask | undefined) =>
  run.leadDecides && live !== undefined && waitsForLead(live);

function stepOf(card: Card, run: Run): Step {
  const live = run.plan.liveTasks?.find((task) => task.id === card.id);
  const [words, tone]: [string, Tone] = STEP_WORDS.get(card.state) ?? [card.state, "quiet"];
  let status = words;
  if (card.state === "Waiting" && live !== undefined) {
    if (live.agentProblem) status = "Its agent cannot be used now";
    else if (live.paused || live.retryWaiting) status = card.statusLine;
    else if (live.waitingFor.length > 0) status = "Waits for an earlier step";
  }
  if (live?.review === "approved") status = card.statusLine;
  if (isLeftToLead(run, live)) {
    const lead = live?.correctionWaits ? "wants a correction" : "has not looked at it yet";
    status = `Passed its checks. The Lead ${lead}`;
  }
  // It can never start, and cancelling is all that is left to do.
  const isStranded = card.state === "Blocked" && !card.actions.some(({ op }) => op !== "cancel");
  // Nobody has to think about the agent of a step that is all right, so it is offered on the board only.
  const needsAgent = card.state === "Blocked" || card.actions.some(({ op, main }) => op === "give" && main);
  const buttons = buttonsOf(card, isStranded ? new Map([["cancel", "Cancel this step"]]) : STEP_BUTTONS);
  return {
    id: card.id,
    title: shortTitle(card.title),
    status,
    tone,
    problem: card.blockedReason,
    asks: card.asks,
    buttons: buttons.filter(({ op }) => op !== "give" || needsAgent),
  };
}

const FIX_HELP =
  "Press Fix these problems and an agent corrects them. You can also write here what is wrong. Look at the result shows what was found.";

type Progress = Pick<PlanCard, "title" | "status" | "tone" | "problem" | "buttons">;

function finalProgress(card: Card, run: Run): Progress | null {
  const final = run.plan.final;
  const isFinished = final?.state === "merged";
  const preview = button("open-preview", "Open preview", isFinished, card.id);
  const hasPreview =
    PREVIEW_STATES.has(final?.state ?? "") && (final?.candidate ?? final?.planTip ?? null) !== null;
  const report = button("open-report", "How it went", false);
  const buttons = [
    ...(hasPreview ? [preview] : []),
    ...buttonsOf(card, FINAL_BUTTONS),
    ...(OVER.has(final?.state ?? "") ? [report] : []),
  ];
  const say = (title: string, status: string, tone: Tone, problem: string | null = null): Progress => ({
    title,
    status,
    tone,
    problem,
    buttons,
  });
  switch (final?.state) {
    case "needs_check":
      return final.paused
        ? say("Almost there", card.statusLine, "quiet")
        : say("All steps are done", "One last check of everything together", "waits");
    case "checking":
    case "reviewing":
      return say("Almost there", "Checking everything together", "busy");
    case "waiting_for_ok":
      return say(
        "Everything passed",
        changesChecks(run.plan) ? CHECKS_CHANGED : "Waiting for your final OK",
        "waits",
      );
    case "failed":
      return final.findings === null
        ? say("The last check did not pass", "Needs your help", "problem", card.blockedReason)
        : say("The last check found problems", "Needs your help", "problem", FIX_HELP);
    case "merged":
      if (final.undo?.state === "checking") {
        return say("Finished", "Checking your project without this plan", "busy");
      }
      return say(
        "Finished",
        hasPreview ? "It is in your project. Open preview shows it here." : "It is in your project",
        "done",
      );
    case "undone":
      return say("Taken out again", "It was removed from your project", "quiet");
    case "dropped":
      return say("Given up", "You dropped this work", "quiet");
    default:
      return null; // steps are still open
  }
}

// The server's words for a plan that broke a rule are for developers.
const plainProblem = (problem: string) =>
  /^(?:plan is invalid|tasks? |the answer is not)/.test(problem)
    ? `The steps did not pass Xilus's own check, also on a second try. Press Try again. (${problem})`
    : problem;

// After Start: the same card tells how the work goes.
function progress(run: Run): Progress {
  const finalCard = run.tasks.find((card) => card.kind === "final");
  const end = finalCard === undefined ? null : finalProgress(finalCard, run);
  if (end !== null) return end;
  const has = (...states: CardState[]) =>
    run.tasks.some((card) => card.kind === "task" && states.includes(card.state));
  const isReadyToStart = run.tasks.some((card) => card.actions.some(({ op }) => op === "start"));
  const buttons = isReadyToStart ? [button("start", "Start", true, "lead")] : [];
  const say = (title: string, status: string, tone: Tone) => ({
    title,
    status,
    tone,
    problem: null,
    buttons,
  });
  const isUsersTurn = run.plan.liveTasks?.some(
    (task) =>
      (task.review === "waiting_for_approval" || task.review === "approved") && !isLeftToLead(run, task),
  );
  if (isUsersTurn) return say("Your turn", "Something is ready for you to look at", "waits");
  if (has("Blocked")) return say("Your turn", "A step is stuck", "problem");
  if (has("Starting", "Working", "Checking", "Reviewing", "Trying again")) {
    return say("Your agents are at work", "You can keep writing here meanwhile", "busy");
  }
  if (summaryState(run) === "Cancelled") return say("Cancelled", "Every step was cancelled", "quiet");
  if (isReadyToStart && wasStarted(run.plan)) return say("Waiting for Start", STANDS_STILL, "waits");
  if (isReadyToStart) return say("Ready to start", "Nothing is running", "waits");
  return say("Waiting", "Nothing is running right now", "quiet");
}

// Never true while it is still worked out or not loaded yet.
const hasFailed = ({ planId, planProblem, draft }: Proposal, runs: Run[]) =>
  planId === null
    ? planProblem !== null || draft != null // one that is only written down replaces nothing
    : runs.some((run) => run.id === planId && run.plan.status === "failed");

// Only the newest proposal can be changed or asked for again.
type Place = {
  isNewest: boolean;
  isFirst: boolean;
  newerFailed: boolean; // every newer one, so an earlier plan that still waits is the best there is
};

function planCard(proposal: Proposal, place: Place, run: Run | undefined): PlanCard {
  const { isNewest, isFirst, newerFailed } = place;
  const base = {
    planId: proposal.planId,
    revision: null,
    summary: proposal.summary,
    newAgents: (run?.plan.team?.addedRoles ?? []).filter((agent) => agent.isAuto),
    steps: [],
    problem: null,
    buttons: [],
  };
  const title = "Here is what you will get";
  const failed = (problem: string): PlanCard => ({
    ...base,
    title,
    status: isFirst ? "The steps could not be worked out" : "The newer version could not be worked out",
    tone: "problem",
    problem: plainProblem(inLocalTime(problem)),
    buttons: isNewest ? [button("retry-plan", "Try again", true), CHANGE] : [],
  });
  const replaced: PlanCard = { ...base, title, status: "Replaced by a newer version below", tone: "quiet" };

  if (proposal.planId === null) {
    if (!isNewest) return replaced;
    if (proposal.draft != null) {
      const buttons = [button("retry-plan", "Use this plan", true), CHANGE];
      const status = "Only written down. Nothing is made of it yet";
      return { ...base, title: "The plan", draft: proposal.draft, status, tone: "waits", buttons };
    }
    return proposal.planProblem === null
      ? { ...base, title, status: "Working out the steps", tone: "busy" }
      : failed(proposal.planProblem);
  }
  if (run === undefined) return { ...base, title, status: "Loading", tone: "quiet" };

  const { plan } = run;
  const steps = run.tasks.filter((card) => card.kind === "task").map((card) => stepOf(card, run));
  const details = button("open-plan", "Show details", false, "lead");
  switch (plan.status) {
    case "planning":
      return { ...base, title, status: "Working out the steps", tone: "busy" };
    case "failed":
      return failed(plan.error ?? "No reason was given.");
    case "rejected":
      return isNewest ? { ...base, title, status: "You turned this down", tone: "quiet" } : replaced;
    case "proposed": {
      const open = {
        ...base,
        title,
        revision: plan.revision,
        steps: steps.map((s) => ({ ...s, status: "" })),
      };
      // Only on a card that can be started: each step can be changed by hand first.
      const changeable = open.steps.map((step, index) => ({
        ...step,
        buttons: [button("edit-step", "Change", false, plan.tasks?.[index]?.id ?? null)],
      }));
      const start = button("start-plan", "Start", true);
      if (isNewest) {
        const buttons = [start, CHANGE, details];
        return { ...open, steps: changeable, status: "Nothing has started yet", tone: "waits", buttons };
      }
      // The server closes it only once a newer one is ready. Until then it must not be started by mistake.
      return newerFailed
        ? {
            ...open,
            steps: changeable,
            status: "Earlier version. Nothing has started yet",
            tone: "waits",
            buttons: [start, details],
          }
        : { ...open, status: "Earlier version. A newer one is on its way", tone: "quiet" };
    }
    default:
      return { ...base, revision: plan.revision, steps, ...progress(run) };
  }
}

// The button that has a fix done, or null when that work cannot be corrected (any more).
// `offeredAt`: the Lead talked about the work of that time. Work that is newer has the fix in it already.
export function fixButton({ step, planId }: Fix, offeredAt: string | null, runs: Run[]): ChatButton | null {
  const plan = runs.find((run) => run.id === planId)?.plan;
  if (plan?.status !== "approved") return null;
  const about = step === null ? plan.liveTasks : plan.liveTasks?.slice(step - 1, step);
  if (about?.some(({ submittedAt }) => submittedAt && offeredAt && submittedAt > offeredAt)) return null;
  if (step === null) {
    const isOpen = ["failed", "needs_check", "waiting_for_ok"].includes(plan.final?.state ?? "");
    return isOpen ? button("send-fix", "Fix it", true) : null;
  }
  const task = plan.liveTasks?.[step - 1];
  const isOpen =
    (task?.status === "blocked" && task.paused === null && !task.cutOff) ||
    task?.review === "waiting_for_approval";
  return task !== undefined && isOpen ? button("send-fix", "Fix it", true, task.id) : null;
}

export function chatItems(chat: Chat, runs: Run[]): ChatItem[] {
  const proposals = chat.turns.flatMap((turn) => turn.answer?.proposal ?? []);
  return chat.turns.flatMap((turn, index): ChatItem[] => {
    const isLast = index === chat.turns.length - 1;
    const items: ChatItem[] = [
      { kind: "user", key: `${index}-user`, text: turn.text, files: turn.files ?? [] },
    ];
    if (turn.state === "answering") items.push({ kind: "answering", key: `${index}-answering` });
    if (turn.state === "failed") {
      items.push({
        kind: "problem",
        key: `${index}-problem`,
        text: inLocalTime(turn.reason ?? "There is no answer."),
        buttons: isLast ? [button("resend", "Send again", true)] : [],
      });
    }
    if (turn.answer === null) return items;
    const { message, choices, proposal, fix } = turn.answer;
    // Old choices would answer a question that is over.
    items.push({ kind: "lead", key: `${index}-lead`, text: message, choices: isLast ? choices : [] });
    if (fix) {
      const fixNow = isLast ? fixButton(fix, turn.answeredAt, runs) : null;
      items.push({ kind: "fix", key: `${index}-fix`, planId: fix.planId, note: fix.note, button: fixNow });
    }
    if (proposal) {
      const run = runs.find((r) => r.id === proposal.planId);
      const at = proposals.indexOf(proposal);
      const newer = proposals.slice(at + 1);
      const place = {
        isNewest: newer.length === 0,
        isFirst: at === 0,
        newerFailed: newer.every((other) => hasFailed(other, runs)),
      };
      items.push({ kind: "plan", key: `${index}-plan`, card: planCard(proposal, place, run) });
    }
    return items;
  });
}

// A message that is on its way, shown at once in the place it will have.
export type Pending = { text: string; files: ChatFile[] };
export const withPending = (items: ChatItem[], turns: number, pending: Pending | null): ChatItem[] =>
  pending === null
    ? items
    : [
        ...items,
        { kind: "user", key: `${turns}-user`, ...pending },
        { kind: "answering", key: `${turns}-answering` },
      ];

// What a screen reader hears when something new is there: the newest answer or the newest state of the work.
export function announcement(items: ChatItem[], speaker = "Lead"): string {
  const last = items.at(-1);
  switch (last?.kind) {
    case "lead":
      return `${speaker}: ${last.text.replace(/[*`#]+/g, "")}`; // without the marks
    case "problem":
      return `No answer: ${last.text}`;
    case "fix":
      return last.button === null ? "" : "The Lead offers to have this fixed.";
    case "plan":
      return `${last.card.title}. ${last.card.status}.`;
    case "answering":
      return `The ${speaker} is thinking.`;
    default:
      return "";
  }
}

// Whether the next message is sent in plan mode: what the user pressed, or else what the last one was.
export const isPlanMode = (pressed: boolean | undefined, chat: Pick<Chat, "turns"> | null): boolean =>
  pressed ?? chat?.turns.at(-1)?.planMode ?? false;

// The plan a chat is about: the newest, or an earlier one that is still going on when the newest failed.
export function currentPlanId(planIds: string[], runs: Run[]): string | null {
  const newest = planIds.at(-1) ?? null;
  const find = (id: string | null) => runs.find((run) => run.id === id);
  if (find(newest)?.plan.status !== "failed") return newest;
  const isGoingOn = (run: Run) =>
    ["proposed", "approved"].includes(run.plan.status) && !["Done", "Cancelled"].includes(summaryState(run));
  const earlier = planIds.findLast((id) => {
    const run = find(id);
    return run !== undefined && isGoingOn(run);
  });
  return earlier ?? newest;
}

// The badge in the list of chats. Null: there is no work yet, only talk.
export function chatState(summary: ChatSummary, runs: Run[]): CardState | null {
  const run = runs.find((r) => r.id === currentPlanId(summary.planIds, runs));
  return run === undefined ? null : summaryState(run);
}

// Runs that were started before there were chats.
export function runsWithoutChat(chats: ChatSummary[], runs: Run[]): Run[] {
  const known = new Set(chats.flatMap((chat) => chat.planIds));
  return runs.filter((run) => !known.has(run.id));
}
