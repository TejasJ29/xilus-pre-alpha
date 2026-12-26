// All steps together, before they go into the project. This is the last and the most important yes.
import { useRef, useState } from "react";
import { checksChanged, finalSteps } from "../../tessera/final-steps.ts";
import { mainNews } from "../../tessera/review-answers.ts";
import type { FinalView, LiveTask, Run } from "../../tessera/runs.ts";
import { useDraft, useStudio } from "../context.ts";
import { sentence } from "../lib/connections.ts";
import { isCurrentFinal, strangersIn } from "../lib/review.ts";
import { checksOf, mayStillRun } from "../lib/server-extras.ts";
import { doneWords, STILL_RUNS, stepTitle } from "../lib/work.ts";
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
  Technical,
  useFold,
  type FoldState,
} from "./ReviewParts.tsx";
import { ReviewStep } from "./ReviewStep.tsx";
import type { SendTo } from "./windows.tsx";

type ReviewFinalProps = {
  run: Run;
  isBusy: boolean;
  problem: string | null;
  sendTo: SendTo;
  onDrop: () => void;
  onPreview: (() => void) | null;
  onAsked: (chatId: string) => void;
  onClose: () => void;
};

const names = (list: string[], more: number) => ({ files: list, more });

function Contents({ final, fold }: { final: FinalView; fold: FoldState }) {
  const { contents, mainSince, branch } = final;
  const strange = strangersIn(contents);
  const since = mainSince?.commits.map(({ subject }) => subject) ?? [];
  const files = contents === null ? 0 : contents.files.length + contents.moreFiles;
  if (contents === null && since.length === 0) return null;
  return (
    <>
      {strange ? (
        <div className="tone-you">
          <p>Some of it was not made by these agents. Make sure that you know where it comes from:</p>
          <Files files={strange.names} more={strange.more} />
        </div>
      ) : null}
      <Technical fold={fold} what={files === 1 ? "1 changed file" : `${files} changed files`}>
        {contents === null ? null : (
          <>
            <h4>Files</h4>
            <Files
              {...names(
                contents.files.map(({ path }) => path),
                contents.moreFiles,
              )}
            />
            <h4>Saved changes, step by step</h4>
            <Files
              {...names(
                contents.commits.map(({ subject }) => subject),
                contents.moreCommits,
              )}
            />
          </>
        )}
        {since.length > 0 ? (
          <>
            <h4>New in {branch ?? "your project"} since this work began</h4>
            <Files {...names(since, mainSince?.moreCommits ?? 0)} />
          </>
        ) : null}
      </Technical>
    </>
  );
}

// With Auto on, this is where the user first sees what the Lead approved.
function Steps({ run, onLook }: { run: Run; onLook: (task: LiveTask) => void }) {
  const tasks = run.plan.liveTasks ?? [];
  const changed = new Set(
    finalSteps(run.plan).flatMap(({ id, changesChecks }) => (changesChecks ? [id] : [])),
  );
  return (
    <ol className="final-steps">
      {tasks.map((task, index) => (
        <li key={task.id}>
          <span className="note">{index + 1}</span>
          <div>
            <p>{stepTitle(task.goal)}</p>
            <p className="note">
              {task.status === "done"
                ? doneWords(task)
                : task.status === "cancelled"
                  ? "Cancelled"
                  : "Not done"}
              {changed.has(task.id) ? <span className="tone-you">. Changed the checks</span> : null}
            </p>
          </div>
          {task.status === "done" ? (
            <button
              type="button"
              className="link note"
              aria-label={`See the change of step ${index + 1}`}
              onClick={() => onLook(task)}
            >
              See the change
            </button>
          ) : null}
        </li>
      ))}
    </ol>
  );
}

export function ReviewFinal(props: ReviewFinalProps) {
  const { run, isBusy, problem, sendTo, onDrop, onPreview, onAsked, onClose } = props;
  const { studio } = useStudio();
  const now = run.plan.final;
  // What the user looks at stays the same until they ask for the newer one, so a yes is about this.
  const [seen, setSeen] = useState<FinalView | null>(now ?? null);
  const [note, setNote] = useDraft(`note ${run.id}`);
  const [looked, setLooked] = useState<LiveTask | null>(null); // the step whose change lies over this window
  const [missing, setMissing] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const fold = useFold(strangersIn(seen?.contents ?? null) !== null);
  if (!seen) return null;
  const isCurrent = isCurrentFinal(now, seen);
  const main = seen.branch ?? "main";
  const changed = checksChanged({ ...run.plan, final: seen });
  const news = mainNews(seen);
  const isWaiting = seen.state === "waiting_for_ok";
  const isFailed = seen.state === "failed";
  const isDone = seen.state === "merged";
  const canFix = (isWaiting || isFailed) && seen.planTip !== null;
  const checks = checksOf(seen);
  const hasFindings = seen.findings !== null || checks?.from != null;
  const url = `/api/plans/${run.id}`;

  function fix() {
    if (note === null && !hasFindings) {
      setNote("");
      return requestAnimationFrame(() => box.current?.focus());
    }
    // With findings the agent knows what is wrong already, so more words are welcome but not needed.
    if (!hasFindings && note?.trim() === "") {
      setMissing(true);
      return box.current?.focus();
    }
    void sendTo(`${url}/fix`, { commit: seen?.planTip, note: note?.trim() ?? "" }).then((reply) => {
      if (reply === null) return; // what was typed stays
      studio.drafts.delete(`note ${run.id}`);
      onClose();
    });
  }
  async function merge() {
    if (await sendTo(`${url}/merge`, { candidate: seen?.candidate })) onClose();
  }

  const window = (
    <Dialog
      isWide
      title={
        isWaiting
          ? "Put it into your project?"
          : isDone
            ? "What went into your project"
            : "Everything together"
      }
      figure={<Figure name="reviewer" size={4} />}
      onClose={onClose}
      foot={
        isWaiting || isFailed ? (
          <>
            <div className="foot-start">
              {note === null ? (
                <Button look="quiet" off={!isCurrent || isBusy} onClick={onDrop}>
                  Give up this work
                </Button>
              ) : (
                <Button look="quiet" onClick={() => setNote(null)}>
                  Never mind
                </Button>
              )}
            </div>
            {onPreview && note === null ? <Button onClick={onPreview}>Try it out</Button> : null}
            {canFix ? (
              <Button
                look={isFailed || note !== null ? "main" : "plain"}
                off={!isCurrent || isBusy}
                isBusy={isBusy && (isFailed || note !== null)}
                onClick={fix}
              >
                {hasFindings
                  ? "Fix these problems"
                  : note === null
                    ? "Something is wrong"
                    : "Ask for this change"}
              </Button>
            ) : null}
            {isWaiting && note === null ? (
              <Button
                look="main"
                off={!isCurrent || seen.contents === null || seen.candidate === null}
                isBusy={isBusy}
                onClick={() => void merge()}
              >
                Yes, put it in
              </Button>
            ) : null}
          </>
        ) : null
      }
    >
      {isCurrent ? null : (
        <p className="tone-you">
          This has changed since you opened it.{" "}
          <button type="button" className="link" onClick={() => setSeen(now ?? null)}>
            Show how it is now
          </button>
        </p>
      )}
      {seen.reason ? <p className={isFailed ? "tone-problem" : "tone-you"}>{sentence(seen.reason)}</p> : null}
      {mayStillRun(seen) ? <p className="tone-you">{STILL_RUNS}</p> : null}
      <ChecksChanged said={changed} />
      <Question title="What was made?">
        <Steps run={run} onLook={setLooked} />
        {seen.contents === null && isWaiting ? (
          <p className="tone-you">
            The app could not list what changes, so it cannot go in like this. Close this window and open it
            again.
          </p>
        ) : null}
        <Contents final={seen} fold={fold} />
      </Question>
      <Question title="Was it checked?">
        <Checked
          checks={checks}
          isPassed={isWaiting || isDone}
          doubt={{ changedChecks: changed !== null }}
          findings={seen.findings}
        />
      </Question>
      {isWaiting ? (
        <Question title="What happens if you say yes?">
          <p>
            The files of your project change, in {main} on this computer. Nothing is sent to the internet. You
            can have it taken out again later.
          </p>
        </Question>
      ) : null}
      {news === null ? null : (
        <Question title="What else is new in your project?">
          <p>{news}</p>
        </Question>
      )}
      {canFix ? <AskLead run={run} taskId={null} onAsked={onAsked} /> : null}
      {canFix && (note !== null || hasFindings) ? (
        <Note
          label={
            hasFindings
              ? "Anything to add? You can leave this empty."
              : "What should be different? An agent corrects it."
          }
          value={note ?? ""}
          boxRef={box}
          onText={(text) => {
            setNote(text);
            setMissing(false);
          }}
        />
      ) : null}
      <Problem>{missing ? "Say what should be different first." : problem}</Problem>
    </Dialog>
  );
  return (
    <>
      {window}
      {looked ? (
        <ReviewStep
          {...{ run, isBusy, sendTo }}
          taskId={looked.id}
          problem={null}
          isOver
          back="Back to everything"
          onClose={() => setLooked(null)}
        />
      ) : null}
    </>
  );
}
