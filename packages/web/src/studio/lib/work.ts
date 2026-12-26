// What the work screen says about a plan: where every step stands, whose move it is, and who waits for whom.
// No drawing and no requests here. Which buttons are possible comes from runs.ts, which both pages share.
import { pausedLine } from "../../tessera/allowance.ts";
import {
  changesChecks,
  GIVE_LABEL,
  RETRY_WAITS,
  stuckText,
  waitsForLead,
  wasStarted,
  type Card,
  type FinalView,
  type LiveTask,
  type Run,
} from "../../tessera/runs.ts";
import { changeText, stopFirst } from "../../tessera/give-step.ts";
import { sentence } from "./connections.ts";
import { talksWith, waitsForAnswer } from "./messages.ts";
import { foundBy, type Found } from "./review.ts";
import { checksOf, isApprovedByLead, leadAsks, mayStillRun } from "./server-extras.ts";
import { stepsText } from "./words.ts";

// The places on a step's track, from left to right. "Decision" is yours, or the Lead's with Auto on.
export const STATIONS = ["Waiting", "Building", "Checks", "Reviewer", "Decision", "Done"] as const;

// you: a decision waits. problem: it is stuck, and only you can help. busy: an agent or a check runs.
export type Mood = "you" | "problem" | "busy" | "quiet" | "done";
export type StepButton = { op: string; label: string; main: boolean };

// `goal`: only when the title is not all of it. `test` and `why`: unknown for a step the app added itself,
// to fix what the last check found.
// `hint`: how it can get another agent, while its own one is at work.
export type StepMore = {
  goal: string | null;
  files: string[];
  test: string | null;
  why: string | null;
  hint: string | null;
};

// `title`: why these words are here.
export type Ask = { title: string; text: string };

export type Step = {
  id: string; // of the task; "final" for the whole work
  number: number | null;
  title: string;
  more: StepMore | null; // what lies behind "Details"
  role: string; // the server's id, which decides the figure
  roleName: string;
  agent: string;
  at: number; // index in STATIONS
  mood: Mood;
  status: string;
  detail: string | null;
  ask: Ask | null; // the Lead's own words about it
  skills: string[]; // what its agent read before it began
  talks: string | null; // whom it wrote with
  warning: string | null;
  found: Found | null; // what the checks or the reviewer wrote, for a step that is stuck
  after: number[]; // numbers of the steps it builds on
  buttons: StepButton[];
  isEnded: boolean; // cancelled or given up
};

const LABELS = new Map([
  ["open-work", "Look at it"],
  ["open-change", "See the change"],
  ["check-secret", "Look at the finding"],
  ["fix-task", "Fix it"],
  ["retry", "Start this step over"],
  ["give", GIVE_LABEL],
  ["check", "Check again"],
  ["stop", "Stop"],
  ["cancel", "Cancel this step"],
  ["check-plan", "Check everything"],
  ["stop-check-plan", "Stop the check"],
  ["fix-plan", "Fix these problems"],
  ["open-final", "Look at it"],
  ["drop-plan", "Give up this work"],
  ["open-undo", "Take it out again"],
  ["stop-undo", "Stop the check"],
]);

export function doneWords(task: LiveTask): string {
  if (isApprovedByLead(task)) return "Done, approved by the Lead";
  return task.approvedBy === "user" ? "Done, approved by you" : "Done";
}

// Pressing Stop is no failure: nothing is wrong with the work, it only did not go on.
const wasStopped = (reason: string | null) => /^the user stopped /.test(reason ?? "");
// After a restart paused work waits for a press. The line under the top bar offers Continue once it can go on.
const WAITS_FOR_CONTINUE = "When the pause is over, press Continue at the top.";
const pauseText = (paused: NonNullable<LiveTask["paused"]>) =>
  paused.goesOn === "on_continue" && !paused.why ? WAITS_FOR_CONTINUE : sentence(pausedLine(paused));

const STOPPED = "You stopped it. Its files are kept.";
// The server's words when its builder ended with the app itself.
const APP_ENDED = "the builder was stopped";

const buttonsOf = (card: Card): StepButton[] =>
  card.actions.flatMap(({ op, main }) => {
    const label = LABELS.get(op);
    return label === undefined ? [] : [{ op, label, main }];
  });

export const STILL_RUNS =
  "Something that was started for this work may still be running on your computer. Restart the computer if you are not sure.";

const AGENT_OFF = "Its agent cannot be used";

// A step that can never start has one thing left to do, so that is its main button.
const NEVER_STARTS = "Cannot start";

// The first line names a step. The rest is written for the agent and can be very long.
export function stepTitle(goal: string): string {
  const line = goal.trim().split("\n")[0]?.trim() ?? "";
  if (line.length <= 120) return line;
  return `${line.slice(0, 118).replace(/\s+\S*$/, "")}…`;
}

type Place = Pick<Step, "at" | "mood" | "status" | "detail"> & { isEnded?: boolean };
const place = (at: number, mood: Mood, status: string, detail: string | null = null): Place => ({
  ...{ at, mood, status, detail },
});

// Said on its row and in its window: a restart came before the Lead had looked, or before its correction.
export const waitsForStart = (task: LiveTask) =>
  task.correctionWaits === true
    ? "Press Start to have it corrected, or decide yourself."
    : "The Lead has not looked at it yet. Press Start, or decide yourself.";

export function askOf(task: LiveTask, leadDecides: boolean): Ask | null {
  const text = leadAsks(task);
  if (text === null) return null;
  const isCorrection = leadDecides && task.correctionWaits === true;
  return { title: isCorrection ? "What the Lead wants" : "Why you decide this one", text };
}

function placeOfReview(task: LiveTask, leadDecides: boolean): Place {
  switch (task.review) {
    case "checking":
      return place(2, "busy", "Being checked", "Your project's own checks are running.");
    case "reviewing":
      return place(3, "busy", "Being reviewed", "A second agent reads the work.");
    case "lead_deciding":
      return place(4, "busy", "The Lead is deciding", "The checks passed. The Lead looks at the work now.");
    case "waiting_for_approval":
      return leadDecides && waitsForLead(task)
        ? place(4, "quiet", "Waits for Start", waitsForStart(task))
        : place(4, "you", "Ready for you to look at");
    case "approved":
      // Approving also adds the work to the plan, so this only stays when that did not work, and the app
      // does not try it again by itself.
      return place(
        4,
        "you",
        "Needs your yes once more",
        `${isApprovedByLead(task) ? "The Lead" : "You"} approved it, but it could not be added to the rest of the work.`,
      );
    default:
      return place(2, "problem", "The checks were cut off");
  }
}

type Around = { waitsFor: number[]; cancelled: number[]; isIdle: boolean; run: Run };

function placeOfTask(task: LiveTask, { waitsFor, cancelled, isIdle, run }: Around): Place {
  switch (task.status) {
    case "todo":
      if (cancelled.length > 0) {
        return place(
          0,
          "problem",
          NEVER_STARTS,
          `It builds on ${stepsText(cancelled)}, which was cancelled. Cancel this one too.`,
        );
      }
      if (task.agentProblem) {
        const detail = sentence(stuckText(task, null));
        return waitsFor.length > 0
          ? place(0, "quiet", `Waits for ${stepsText(waitsFor)}`, detail)
          : place(0, "problem", AGENT_OFF, detail);
      }
      return waitsFor.length > 0
        ? place(0, "quiet", `Waits for ${stepsText(waitsFor)}`)
        : place(0, "quiet", "Next in line", isIdle ? null : "It starts as soon as an agent is free.");
    case "claimed":
      return place(1, "busy", "Getting ready", "It gets its own copy of your project to work in.");
    case "working": {
      const asked = waitsForAnswer(run, task.id);
      if (asked !== null)
        return place(1, "busy", "Building", `It asked ${asked} something. The answer is on its way.`);
      return task.failedReviews > 0
        ? place(1, "busy", "Correcting", `Round ${task.failedReviews} of 3, after a check found problems.`)
        : place(1, "busy", "Building");
    }
    case "review":
      return placeOfReview(task, run.leadDecides);
    case "done":
      return place(5, "done", doneWords(task));
    case "cancelled":
      return { ...place(0, "quiet", "Cancelled"), isEnded: true };
    default: {
      const checks = checksOf(task);
      const at = checks?.reviewer === "failed" ? 3 : checks?.project === "failed" ? 2 : 1;
      // Nothing goes on by itself then, also when it only waited or was paused.
      if (task.agentProblem && !task.secrets) {
        const why = task.paused === null ? task.blockedReason : pauseText(task.paused);
        return place(at, "problem", AGENT_OFF, sentence(stuckText(task, why)));
      }
      // It was asked for already, so there is nothing to press.
      if (task.retryWaiting) return place(at, "quiet", "Waiting", RETRY_WAITS);
      if (task.paused !== null) return place(at, "quiet", "Paused", pauseText(task.paused));
      if (task.secrets) return place(2, "problem", "May hold a password or key");
      if (wasStopped(task.blockedReason)) return place(at, "you", "Stopped", STOPPED);
      if (task.blockedReason === APP_ENDED) {
        return place(at, "you", "Stopped", "It stopped when the app was closed. Its files are kept.");
      }
      // The reason comes first, also when the checks passed: the app stopped it all the same.
      return place(at, "problem", "Stuck", sentence(task.blockedReason ?? "No reason was given."));
    }
  }
}

export function stepsOf(run: Run): Step[] {
  const cards = run.tasks.filter(({ kind }) => kind === "task");
  const numbers = new Map(cards.map((card, index) => [card.id, index + 1]));
  const live = new Map((run.plan.liveTasks ?? []).map((task) => [task.id, task]));
  const numbersOf = (ids: string[]) => ids.flatMap((id) => numbers.get(id) ?? []).toSorted((a, b) => a - b);
  const isIdle = canStart(run);
  // Nothing of it is in the project, so its finished steps must not shine as if it were.
  const isGone = ["undone", "dropped"].includes(run.plan.final?.state ?? "");
  return cards.map((card): Step => {
    const task = live.get(card.id);
    const waiting = task?.waitingFor ?? [];
    const cancelled = numbersOf(waiting.filter((id) => live.get(id)?.status === "cancelled"));
    const { isEnded = false, ...at } = task
      ? placeOfTask(task, { waitsFor: numbersOf(waiting), cancelled, isIdle, run })
      : place(0, "quiet", run.plan.status === "proposed" ? "Not started" : "Never started");
    const planned = run.plan.tasks?.find((source) => source.goal === card.title);
    const files = planned?.allowed_files ?? task?.allowedFiles;
    const title = stepTitle(card.title);
    return {
      id: card.id,
      number: numbers.get(card.id) ?? null,
      title,
      more: files
        ? {
            goal: title === card.title.trim() ? null : card.title.trim(),
            files,
            test: planned?.acceptance_test ?? null,
            why: changeText(task?.agentChange) ?? planned?.assignment_reason ?? null,
            hint: task ? stopFirst(task) : null,
          }
        : null,
      role: task?.role ?? planned?.role ?? "builder",
      roleName: card.role,
      agent: card.agentLabel,
      ...at,
      ask: task ? askOf(task, run.leadDecides) : null,
      skills: card.skills,
      talks: talksWith(run, card.id),
      warning: task && mayStillRun(task) ? STILL_RUNS : null,
      found:
        task?.status === "blocked" && task.paused === null && !task.retryWaiting
          ? foundBy(checksOf(task))
          : null,
      after: numbersOf(card.dependencies),
      buttons: task
        ? buttonsOf(card).map((one) => {
            if (at.status === NEVER_STARTS) return { ...one, main: true };
            // There is nothing to fix: the agent goes on in the same working copy.
            return one.op === "fix-task" && at.status === "Stopped" ? { ...one, label: "Carry on" } : one;
          })
        : [],
      isEnded: isEnded || isGone,
    };
  });
}

// The window can be closed while the project is checked without this work, so the end is said here too.
function afterUndoCheck(undo: FinalView["undo"] | null): string | null {
  switch (undo?.state) {
    case "waiting_for_ok":
      return "The checks passed without this work, so it can be taken out. Nothing has changed yet.";
    case "checks_failed":
      return "The checks of your project fail without this work. It is still in.";
    case "needs_check":
      return undo.reason ? sentence(undo.reason) : null;
    default:
      return null;
  }
}

export const CHECKS_CHANGED =
  "This work changed the checks themselves, so they may miss something. Look closely before you say yes.";

function placeOfFinal(final: FinalView, isCheckChanged: boolean): Place {
  switch (final.state) {
    case "needs_check":
      return final.paused !== null
        ? place(1, "quiet", "Paused", pauseText(final.paused))
        : place(
            1,
            "you",
            "Ready for the last check",
            final.reason ? sentence(final.reason) : "Every step is done. Now everything is checked together.",
          );
    case "checking":
      return place(2, "busy", "Being checked", "Your project's own checks run on everything together.");
    case "reviewing":
      return place(3, "busy", "Being reviewed", "A second agent reads all of it.");
    case "waiting_for_ok":
      return place(
        4,
        "you",
        "Ready for your OK",
        isCheckChanged ? CHECKS_CHANGED : "Say yes, and it goes into your project.",
      );
    case "failed":
      if (wasStopped(final.reason)) {
        return place(
          1,
          "you",
          "The last check was stopped",
          "You stopped it. Check everything when you like.",
        );
      }
      return place(
        checksOf(final)?.reviewer === "failed" ? 3 : 2,
        "problem",
        "The last check found problems",
        sentence(final.reason ?? "No reason was given."),
      );
    case "merged":
      return final.undo?.state === "checking"
        ? place(5, "busy", "In your project", "Your project is being checked without this work.")
        : place(5, "done", "In your project", afterUndoCheck(final.undo ?? null));
    case "undone":
      return { ...place(5, "quiet", "Taken out of your project again"), isEnded: true };
    case "dropped":
      return { ...place(0, "quiet", "Given up"), isEnded: true };
    default:
      return place(0, "quiet", "Comes when every step is done");
  }
}

const isAllCancelled = ({ plan: { liveTasks = [] } }: Run) =>
  liveTasks.length > 0 && liveTasks.every(({ status }) => status === "cancelled");

export function finalStep(run: Run): Step | null {
  const card = run.tasks.find(({ kind }) => kind === "final");
  const { final } = run.plan;
  if (card === undefined || !final) return null;
  const { isEnded = false, ...at } = isAllCancelled(run)
    ? { ...place(0, "quiet", "Nothing to bring together"), isEnded: true }
    : placeOfFinal(final, changesChecks(run.plan));
  return {
    id: "final",
    number: null,
    title: "Everything together",
    more: null,
    role: "reviewer",
    roleName: "Last check",
    agent: "",
    ...at,
    ask: null,
    skills: [],
    talks: null,
    warning: mayStillRun(final) ? STILL_RUNS : null,
    found: null, // its window shows it
    after: [],
    buttons: buttonsOf(card),
    isEnded,
  };
}

// Changes when a step (or without `taskId` the whole work) moves on. What was said about a press before
// that is old then.
export function stateKey(run: Run | undefined, taskId: string | null): string {
  if (run === undefined) return "";
  const { final } = run.plan;
  if (taskId === null) {
    return [run.plan.status, final?.state, final?.candidate, final?.undo?.state].join(" ");
  }
  const task = run.plan.liveTasks?.find(({ id }) => id === taskId);
  const about = [task?.status, task?.review, task?.submittedCommit, task?.blockedReason];
  return [...about, task?.assignedAgent, task?.agentProblem].join(" ");
}

export const needsYou = ({ mood }: Pick<Step, "mood">) => mood === "you" || mood === "problem";

// `waiting`: the first step that waits for the user.
export type WorkState = { mood: Mood; headline: string; text: string; waiting: string | null };

// The whole of it in one headline and one sentence. What needs the user comes first.
export function workState(run: Run): WorkState {
  const say = (mood: Mood, headline: string, text: string, waiting: string | null = null): WorkState => ({
    ...{ mood, headline, text, waiting },
  });
  switch (run.plan.status) {
    case "planning":
      return say("busy", "Making a plan", "The Lead reads your project and works out the steps.");
    case "proposed":
      return say("you", "Ready to start", "Nothing has started yet. Look at the steps and press Start.");
    case "failed":
      return say("problem", "No plan", "The steps could not be worked out.");
    case "rejected":
      return say("quiet", "Turned down", "You turned this plan down. Nothing was built.");
  }
  // Not in the list of plans, only in the plan itself.
  if (run.plan.liveTasks === undefined) return say("quiet", "Loading", "");
  const steps = stepsOf(run);
  const final = finalStep(run);
  if (final?.id && ["merged", "undone", "dropped"].includes(run.plan.final?.state ?? "")) {
    if (final.mood === "done") return say("done", "Finished", "It is in your project.");
    if (final.mood === "busy") return say("busy", "Finished", final.detail ?? "");
    return say(
      "quiet",
      run.plan.final?.state === "undone" ? "Taken out" : "Given up",
      run.plan.final?.state === "undone" ? "It is no longer in your project." : "You gave this work up.",
    );
  }
  if (isAllCancelled(run))
    return say("quiet", "Cancelled", "Every step was cancelled, so nothing was built.");
  const all = final ? [...steps, final] : steps;
  const waiting = all.filter(needsYou);
  const [only] = waiting;
  // Nothing goes on by itself after a restart, so that is said too.
  const isRestarted = canStart(run) && wasStarted(run.plan);
  const more = isRestarted ? " Press Start for the rest." : "";
  if (waiting.length > 1) {
    return say("you", "Your turn", `${waiting.length} things wait for you.${more}`, only?.id);
  }
  if (only) {
    const what = only.number === null ? only.status : `Step ${only.number}: ${lower(only.status)}`;
    return say(only.mood, "Your turn", `${what}.${more}`, only.id);
  }
  const busy = all.filter(({ mood }) => mood === "busy").length;
  if (busy > 0) {
    return say(
      "busy",
      "At work",
      `${busy === 1 ? "1 step is" : `${busy} steps are`} moving. Nothing needs you.`,
    );
  }
  if (all.some(({ status }) => status === "Paused")) {
    const waits = all.some(({ detail }) => detail === WAITS_FOR_CONTINUE);
    return say("quiet", "Paused", waits ? WAITS_FOR_CONTINUE : "Your Claude allowance is running low.");
  }
  if (isRestarted) {
    return say(
      "you",
      "Waiting for Start",
      "The app was started again, and nothing goes on by itself. Press Start and the work goes on.",
    );
  }
  if (canStart(run))
    return say("you", "Ready to start", "Nothing is running. Press Start and the agents begin.");
  return say("quiet", "Waiting", "Nothing is running right now.");
}

const lower = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

// Approved but nothing runs although something could: Start is offered again.
export const canStart = (run: Run) =>
  run.tasks.some((card) => card.kind === "lead" && card.actions.some(({ op }) => op === "start"));

// The thin lines at the left of the steps. Every step that waits for others gets a line of its own, which
// starts at the first of them and ends at itself. For each row: which lines go up, go down, or touch it.
export type Wire = { up: boolean; down: boolean; touch: boolean; isEnd: boolean };

export function wires(steps: Pick<Step, "number" | "after">[]): (Wire | null)[][] {
  const rowOf = new Map(steps.map(({ number }, row) => [number, row]));
  const lines = steps.flatMap(({ after }, end) => {
    const starts = after.flatMap((number) => rowOf.get(number) ?? []).filter((row) => row < end);
    return starts.length === 0 ? [] : [{ starts, first: Math.min(...starts), end }];
  });
  // A line that begins after another one ended can use the same place.
  const lanes: { end: number }[][] = [];
  const laneOf = lines.map((line) => {
    const free = lanes.findIndex((lane) => lane.every(({ end }) => end < line.first));
    if (free === -1) return lanes.push([line]) - 1;
    lanes.at(free)?.push(line);
    return free;
  });
  return steps.map((_, row) =>
    lanes.map((_lane, lane) => {
      const line = lines.find((candidate, i) => {
        return laneOf.at(i) === lane && candidate.first <= row && row <= candidate.end;
      });
      if (line === undefined) return null;
      const isEnd = row === line.end;
      return { up: row > line.first, down: !isEnd, touch: isEnd || line.starts.includes(row), isEnd };
    }),
  );
}
