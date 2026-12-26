// The work of one agent: what was made, was it checked, what a yes means. Also to look at it afterwards.
import { useEffect, useRef, useState } from "react";
import { checksOfStep } from "../../tessera/final-steps.ts";
import { changeWarnings } from "../../tessera/review-answers.ts";
import { waitsForLead, type Run } from "../../tessera/runs.ts";
import { useDraft, useStudio } from "../context.ts";
import { sentence } from "../lib/connections.ts";
import { isCurrentStep, isForYou, type Difference } from "../lib/review.ts";
import { checksOf, mayStillRun } from "../lib/server-extras.ts";
import { spriteFor } from "../lib/sprites.ts";
import { askOf, doneWords, STILL_RUNS, stepTitle, waitsForStart } from "../lib/work.ts";
import { Button, Problem } from "../ui/controls.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { Figure } from "../ui/Figure.tsx";
import { AskLead } from "./AskLead.tsx";
import {
  Checked,
  ChecksChanged,
  Files,
  Note,
  Question,
  RawDifference,
  useFold,
  Warnings,
} from "./ReviewParts.tsx";
import type { SendTo } from "./windows.tsx";

type ReviewStepProps = {
  run: Run;
  taskId: string;
  isBusy: boolean;
  problem: string | null;
  sendTo: SendTo;
  isOver?: boolean; // it is part of the plan already, so it can only be looked at
  back?: string; // where closing leads to, when it was opened from another window
  onAsked?: (chatId: string) => void;
  onClose: () => void;
};

// Where finished work is now, for a window in which nothing can be decided.
function whereItIs(run: Run, isFromFinal: boolean): string {
  switch (run.plan.final?.state) {
    case "merged":
      return "It is in your project.";
    case "undone":
      return "It was in your project and was taken out again.";
    case "dropped":
      return "You gave this work up, so it is not in your project.";
    default:
      return isFromFinal
        ? "It is not in your project yet."
        : "It is not in your project yet. At the end you are asked about everything together.";
  }
}

export function ReviewStep({
  run,
  taskId,
  isBusy,
  problem,
  sendTo,
  isOver = false,
  back,
  onAsked,
  onClose,
}: ReviewStepProps) {
  const { studio } = useStudio();
  const [difference, setDifference] = useState<Difference | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [times, setTimes] = useState(0);
  const [note, setNote] = useDraft(`note ${taskId}`); // null: the user has not said that something is wrong
  const [missing, setMissing] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const index = run.plan.liveTasks?.findIndex(({ id }) => id === taskId) ?? -1;
  const task = run.plan.liveTasks?.[index];
  const warnings = difference === null ? [] : changeWarnings(difference);
  const doubt = { changedChecks: (task?.checkFiles.length ?? 0) > 0, hasWarning: warnings.length > 0 };
  const fold = useFold(doubt.changedChecks || doubt.hasWarning);

  useEffect(() => {
    let isOver = false;
    setDifference(null);
    setFailed(null);
    void studio.api.get(`/api/tasks/${taskId}/difference`).then((reply) => {
      if (isOver) return;
      if (reply.ok) setDifference(reply.data as Difference);
      else setFailed(reply.error);
    });
    return () => void (isOver = true);
  }, [studio, taskId, times]);

  if (task === undefined) return null;
  const isCurrent = difference !== null && isCurrentStep(task, difference);
  const isWaiting = !isOver && isForYou(task);
  const ask = askOf(task, run.leadDecides);
  const files = difference?.files ?? [];

  async function decide(path: string, body: unknown) {
    if ((await sendTo(path, body)) === null) return; // what was typed stays
    studio.drafts.delete(`note ${taskId}`);
    onClose();
  }
  function sendBack() {
    if (note === null) {
      setNote("");
      return requestAnimationFrame(() => box.current?.focus());
    }
    if (note.trim() === "") {
      setMissing(true);
      return box.current?.focus();
    }
    void decide(`/api/tasks/${taskId}/send-back`, { commit: difference?.commit, note: note.trim() });
  }

  return (
    <Dialog
      isWide
      title={`Step ${index + 1}: ${stepTitle(task.goal)}`}
      figure={<Figure name={spriteFor(task.role)} size={4} />}
      onClose={onClose}
      foot={
        isWaiting ? (
          <>
            {note === null ? null : (
              <Button look="quiet" onClick={() => setNote(null)}>
                Never mind
              </Button>
            )}
            <Button
              look={note === null ? "plain" : "main"}
              off={!isCurrent || isBusy}
              isBusy={isBusy && note !== null}
              onClick={sendBack}
            >
              {note === null ? "Something is wrong" : "Send it back"}
            </Button>
            {note === null ? (
              <Button
                look="main"
                off={!isCurrent}
                isBusy={isBusy}
                onClick={() => void decide(`/api/tasks/${taskId}/approve`, { commit: difference?.commit })}
              >
                Yes, keep it
              </Button>
            ) : null}
          </>
        ) : back === undefined ? null : (
          <Button onClick={onClose}>{back}</Button>
        )
      }
    >
      {isOver ? (
        <p>
          {doneWords(task)}. {whereItIs(run, back !== undefined)}
        </p>
      ) : isWaiting ? null : (
        <p className="tone-you">This step has moved on. There is nothing to decide here at the moment.</p>
      )}
      {mayStillRun(task) ? <p className="tone-you">{STILL_RUNS}</p> : null}
      {ask ? (
        <div className="step-ask">
          <h4>{ask.title}</h4>
          <p className="said">{ask.text}</p>
        </div>
      ) : null}
      {isWaiting && run.leadDecides && waitsForLead(task) ? <p>{waitsForStart(task)}</p> : null}
      <ChecksChanged said={checksOfStep(task)} />
      <Warnings texts={warnings} />
      <Question title="What was made?">
        {failed !== null ? (
          <>
            <Problem>{`The changes could not be loaded. ${sentence(failed)}`}</Problem>
            <Button onClick={() => setTimes(times + 1)}>Load them again</Button>
          </>
        ) : difference === null ? (
          <p className="note" role="status">
            Loading the changes
          </p>
        ) : (
          <>
            {files.length > 0 ? (
              <>
                <p>
                  {files.length + (difference.moreFiles ?? 0) === 1
                    ? "One file was changed:"
                    : `${files.length + (difference.moreFiles ?? 0)} files were changed:`}
                </p>
                <Files files={files} more={difference.moreFiles} />
              </>
            ) : null}
            <RawDifference difference={difference} fold={fold} />
          </>
        )}
      </Question>
      {/* Not before the change is here: until then nobody knows if there is a warning to go with it. */}
      {difference === null && failed === null ? null : (
        <Question title="Was it checked?">
          <Checked checks={checksOf(task)} isPassed={isWaiting || isOver} doubt={doubt} />
        </Question>
      )}
      {isOver ? null : (
        <Question title="What happens if you say yes?">
          <p>
            This step counts as done, and steps that wait for it can start. Your project does not change yet:
            at the end you are asked once more, about everything together.
          </p>
        </Question>
      )}
      {isWaiting && onAsked ? <AskLead run={run} taskId={taskId} onAsked={onAsked} /> : null}
      {note === null || !isWaiting ? null : (
        <Note
          label="What should be different? The agent reads this and corrects it."
          value={note}
          boxRef={box}
          onText={(text) => {
            setNote(text);
            setMissing(false);
          }}
        />
      )}
      <Problem>{missing ? "Say what should be different first." : problem}</Problem>
      {isWaiting && difference !== null && !isCurrent ? (
        <p className="tone-you">
          There is newer work than what you see here.{" "}
          <button type="button" className="link" onClick={() => setTimes(times + 1)}>
            Show the newest
          </button>
        </p>
      ) : null}
    </Dialog>
  );
}
