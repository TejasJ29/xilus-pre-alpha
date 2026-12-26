// Asks the Lead about one task whose work passed the checks and the review. Whatever goes wrong here can
// only mean that the user decides: the work is fine, so it is never blocked for lack of an answer.
import { replaceHidden } from "../hidden-chars.ts";
import { MAX_FIX_ROUNDS } from "../storage/task-states.ts";
import { approvalMode } from "../storage/approval-mode.ts";
import { latestTaskEvent } from "../storage/events.ts";
import { getPlan } from "../storage/plans.ts";
import { allowedPlaces } from "../storage/secrets.ts";
import { listPlanTasks, userNotes } from "../storage/tasks.ts";
import { askLead, type LeadConfig, type LeadRun } from "../team/ask-lead.ts";
import {
  buildDecisionPrompt,
  leadDecision,
  openCorrection,
  readDecision,
  saveDecision,
  type LeadDecision,
} from "../team/lead-decision.ts";
import { shortGoal } from "../team/team-view.ts";
import { checkFilesOf } from "./check-scripts.ts";
import { checkNothingLeft, inReviewCopy } from "./check-steps.ts";
import { changedFiles, noFixReason, repoOf, type CheckJob, type Work } from "./check-work.ts";
import { hidesLines, mark, marksBroughtIn, marksIn } from "./diff-marks.ts";
import { plainText, shortReason } from "./findings.ts";
import { AllowancePaused, passGate } from "./pausing.ts";
import { taskDifference } from "./plan-contents.ts";

const TRIES = 2;
const NO_DECISION = "The Lead gave no clear answer, so you decide. The checks and the review passed.";

const checkFilesOfWork = (job: CheckJob, work: Work) =>
  checkFilesOf(repoOf(job), work.baseCommit, changedFiles(job, work));

function promptFor(job: CheckJob, work: Work, removedFiles: string[]): string {
  const { db } = job;
  const { task } = work;
  const steps = task.planId === null ? [] : listPlanTasks(db, task.planId);
  const findings = latestTaskEvent(db, task.id, "review_result")?.payload.findings;
  return buildDecisionPrompt({
    task,
    planGoal: (task.planId === null ? null : getPlan(db, task.planId)?.goal) ?? task.goal,
    otherSteps: steps.filter(({ id }) => id !== task.id).map(({ goal }) => shortGoal(goal)),
    userNotes: userNotes(db, task.id),
    checkFiles: checkFilesOfWork(job, work),
    reviewer: plainText(typeof findings === "string" ? findings : "", 3000),
    difference: taskDifference(repoOf(job), work),
    notSecret: allowedPlaces(db, task.id),
    removedFiles,
  });
}

// The user can take the decisions back at any time.
const isManual = ({ db }: CheckJob) => approvalMode(db) === "manual";

async function askOnce(job: CheckJob, work: Work, lead: LeadConfig): Promise<LeadRun | null> {
  const { db, control, checks } = job;
  const run = await job.agentPlaces.use(control, () =>
    inReviewCopy(control, repoOf(job), checks.scratchDir, work.commit, (folder, removedFiles) =>
      // Pressed while the copy was made: there was no run to end yet, so none may start.
      isManual(job)
        ? Promise.resolve({ text: null, mayStillRun: false })
        : askLead(
            db,
            { taskId: work.task.id, agentId: "lead", prompt: promptFor(job, work, removedFiles), folder },
            lead,
            (stop) => (control.stopAgent = stop),
          ),
    ),
  );
  return run ?? null; // ended while it waited: the caller sees why
}

// What must be looked at again after the Lead has looked.
type Look = {
  checkValid: () => void; // throws if the work is not wanted, or not the same, any more
  changeOfMain: () => string | null; // what happened to main since the checks began, in words
};

// As marks. Also in the names of the files.
function hiddenCharacters(job: CheckJob, work: Work, difference: string): string[] {
  const names = changedFiles(job, work).map((name) => replaceHidden(name, "", mark));
  return [...new Set([...marksBroughtIn(difference), ...marksIn(names.join("\n"))])];
}

// Why the Lead's APPROVE is not enough, or null. Plain code, so that no text in the work can talk its way
// around it. The Lead still looks first: a CHANGE counts, and the user gets its words.
function onlyForUser(job: CheckJob, work: Work, look: Look): string | null {
  const files = checkFilesOfWork(job, work);
  if (files.length > 0) return `it changes files that decide what the checks do (${files.join(", ")})`;
  const { text, cutFiles } = taskDifference(repoOf(job), work);
  if (cutFiles > 0 || hidesLines(text))
    return "the Lead was not shown all of it: it is too large, or no text";
  const hidden = hiddenCharacters(job, work, text);
  if (hidden.length > 0) {
    const shown = hidden.slice(0, 3).join(", ") + (hidden.length > 3 ? " and others" : "");
    return `it brings in characters that a screen does not show (${shown}), which can make code look different from what it does`;
  }
  const main = look.changeOfMain();
  return main === null ? null : `something changed meanwhile, by you or maybe by a program: ${main}`;
}

// A correction is one of the task's fix rounds, so the Lead and the agent cannot go on for ever.
function noChange(job: CheckJob, work: Work): string | null {
  if (work.task.failedReviews >= MAX_FIX_ROUNDS) return `the agent has used its ${MAX_FIX_ROUNDS} fix rounds`;
  return noFixReason(job, work);
}

const leaveToUser = (why: string, leadSaid: string): LeadDecision => ({
  decision: "ask",
  text: leadSaid === "" ? why : `${why} The Lead said:\n${leadSaid}`,
});

// Work the Lead left to the user is the user's from then on, also when its checks run again: the Lead could
// say something else the second time. New work of the agent is a new commit.
export function isLeftToUser({ db }: CheckJob, { task, commit }: Work): boolean {
  const correction = openCorrection(db, task.id);
  if (correction?.hasBegun) {
    // It was sent back for a correction and is here again, still the same commit. Once more would not end.
    const why = "The Lead wants a correction, but the work is still as it was. You decide.";
    saveDecision(db, task.id, commit, leaveToUser(why, correction.text));
    return true;
  }
  return leadDecision(db, task.id)?.decision === "ask";
}

// The correction the Lead asked for before the app was closed, or before the work was checked again. Its agent
// has not begun, so it still has to; the Lead is not asked twice about the same work.
export function waitingCorrection(job: CheckJob, work: Work): LeadDecision | null {
  const correction = openCorrection(job.db, work.task.id);
  if (correction === null) return null;
  const why = noChange(job, work);
  if (why === null) return { decision: "change", text: correction.text };
  const said = leaveToUser(`The Lead wants a correction, but ${why}. You decide.`, correction.text);
  saveDecision(job.db, work.task.id, work.commit, said);
  return said;
}

// The user switched to Manual when the Lead had said already what it wants corrected: the user sees it.
export function takeBack({ db }: CheckJob, { task, commit }: Work, leadSaid: string): void {
  const why = "The Lead wants a correction, but you switched to Manual, so you decide.";
  saveDecision(db, task.id, commit, leaveToUser(why, leadSaid));
}

// Null: the user took the decision back meanwhile, so nothing is decided.
export async function askForDecision(
  job: CheckJob,
  work: Work,
  lead: LeadConfig,
  look: Look,
): Promise<LeadDecision | null> {
  const { db, control } = job;
  let said: LeadDecision | null = null;
  for (let tries = 0; tries < TRIES && said === null;) {
    let run: LeadRun | null = null;
    const ended = { byUser: false };
    control.endLead = () => {
      ended.byUser = true;
      control.stopAgent();
    };
    try {
      run = await askOnce(job, work, lead);
    } catch (err) {
      if (err instanceof AllowancePaused && !isManual(job)) throw err;
      console.error(`the Lead could not look at task ${work.task.id}: ${shortReason(err)}`);
    }
    if (run?.mayStillRun) checkNothingLeft(control, "the Lead, or something it started,", null);
    look.checkValid();
    said = readDecision(run?.text ?? null);
    if (isManual(job)) {
      if (said?.decision === "change") takeBack(job, work, said.text);
      return null;
    }
    // Switched to Manual and back: that was no try.
    if (!ended.byUser) tries += 1;
    // Claude may have refused to go on: the checks run again after the pause.
    if (said === null) passGate(control.pauseNow, { kind: "check" });
  }
  said ??= { decision: "ask", text: NO_DECISION };
  const { decision, text } = said;
  if (decision !== "ask") {
    const why = decision === "approve" ? onlyForUser(job, work, look) : noChange(job, work);
    const wants = decision === "approve" ? "accepts this work" : "wants a correction";
    if (why !== null) said = leaveToUser(`The Lead ${wants}, but ${why}. You decide.`, text);
  }
  saveDecision(db, work.task.id, work.commit, said);
  return said;
}
