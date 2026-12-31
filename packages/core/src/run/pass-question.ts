// An agent ended its run with a question. The app asks whoever it is for, and saves both, so that the
// agent's next run finds them in its prompt (team/team-view.ts). Runs in the place the agent has.
import { mkdirSync } from "node:fs";
import { userSaidFor } from "../chat/lead-chat-store.ts";
import { getPlan } from "../storage/plans.ts";
import type { Database } from "../storage/db.ts";
import { LEAD, saveMessage } from "../storage/messages.ts";
import type { FolderWork } from "../storage/pauses.ts";
import { checksPassed, latestSubmission, listPlanTasks, type Task } from "../storage/tasks.ts";
import { buildAnswerPrompt, readAnswer, type TeammateWork } from "../team/answer-question.ts";
import { askLead, type LeadConfig, type LeadRun } from "../team/ask-lead.ts";
import type { FoundMessage } from "../team/read-messages.ts";
import { shortGoal, teammate } from "../team/team-view.ts";
import { stopText, type BuildControl, type Folder } from "./build-task.ts";
import { checkNothingLeft, inReviewCopy } from "./check-steps.ts";
import { shortReason } from "./findings.ts";
import { AllowancePaused, passGate } from "./pausing.ts";

type Place = {
  db: Database;
  control: BuildControl;
  lead: LeadConfig;
  scratchDir: string;
  emptyHooksDir?: string;
};

// Work that was refused, that is being corrected or whose checks still run is in the log as handed in too.
function howFar(db: Database, { id, status }: Task, hasWork: boolean): TeammateWork {
  if (!hasWork) return "none";
  const hasPassed = status === "done" || (status === "review" && checksPassed(db, id));
  return hasPassed ? "finished" : "not_passed";
}

// Throws only when the agent must not go on: it was stopped, or something may live on. Without an answer
// it goes on too, and is told so.
export async function passQuestionOn(
  { db, control, lead, scratchDir, emptyHooksDir }: Place,
  task: Task,
  { baseCommit }: Folder,
  { step, text }: FoundMessage,
  goOnWith: FolderWork,
): Promise<void> {
  const plan = task.planId === null ? null : getPlan(db, task.planId);
  // Never so: only tasks of a plan are run. Without a saved question the agent could ask for ever.
  if (plan === null) throw new Error("the task has no plan, so nobody can answer its question");
  // Before the question is saved: after the pause the agent asks it again, and it has not used one up.
  passGate(control.pauseNow, goOnWith);
  const mate = teammate(db, task, step);
  const work = mate === null ? null : latestSubmission(db, mate.id);
  const to = mate?.id ?? LEAD;
  saveMessage(db, task.id, { kind: "question", from: task.id, to, text });

  const prompt = buildAnswerPrompt({
    planGoal: plan.goal,
    steps: listPlanTasks(db, plan.id).map(({ goal }) => shortGoal(goal)),
    asker: task,
    teammate: mate === null ? null : { goal: mate.goal, work: howFar(db, mate, work !== null) },
    question: text,
    userSaid: userSaidFor(db, plan.id),
  });
  let run: LeadRun | null = null;
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the app's own data folder
    mkdirSync(scratchDir, { recursive: true });
    const repo = { projectDir: plan.projectDir, emptyHooksDir };
    const request = { taskId: task.id, agentId: mate === null ? "lead" : "teammate", prompt };
    run = await inReviewCopy(
      control,
      repo,
      scratchDir,
      work?.commit ?? baseCommit,
      (folder) => askLead(db, { ...request, folder }, lead, (stop) => (control.stopAgent = stop)),
      goOnWith,
    );
  } catch (err) {
    if (err instanceof AllowancePaused) throw err;
    console.error(`no answer to a question of task ${task.id}: ${shortReason(err)}`);
  }
  if (run?.mayStillRun) checkNothingLeft(control, "the agent that answers a question", null);
  if (control.stopped) throw new Error(stopText(control));
  const answer = readAnswer(run?.text ?? null);
  if (answer !== null) saveMessage(db, task.id, { kind: "answer", from: to, to: task.id, text: answer });
}
