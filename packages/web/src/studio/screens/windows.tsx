// The windows over the work: looking at a step or at everything, a finding of the secret scan, taking work
// out again, and the questions before something that cannot be taken back.
import { useState } from "react";
import { notSecretBody, notSecretView } from "../../tessera/not-secret.ts";
import type { Run } from "../../tessera/runs.ts";
import { undoRequest, undoScreen } from "../../tessera/undo.ts";
import { useStudio } from "../context.ts";
import { sentence } from "../lib/connections.ts";
import { previewVersion } from "../lib/preview.ts";
import { QUESTIONS, type WindowName } from "../lib/requests.ts";
import { Ask } from "../ui/Ask.tsx";
import { Button, Problem } from "../ui/controls.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { GiveStep } from "./GiveStep.tsx";
import { MessagesWindow } from "./MessagesWindow.tsx";
import { PlanWindow } from "./PlanWindow.tsx";
import { ReviewFinal } from "./ReviewFinal.tsx";
import { ReviewStep } from "./ReviewStep.tsx";
import { actKey } from "./Work.tsx";

export type OpenWindow = { name: WindowName | "ask"; op: string; taskId: string | null; runId: string };
// Sends the user's decision. Null: it was refused or not answered, and `problem` says why.
export type SendTo = (path: string, body?: unknown) => Promise<{ data: unknown } | null>;

type WorkWindowProps = {
  opened: OpenWindow;
  problem: string | null;
  sendTo: SendTo;
  onOp: (op: string) => Promise<boolean>;
  onSwitch: (op: string) => void; // to another window
  onPreview: () => void;
  onPlanSaved: (revision: number) => void;
  onAsked: (chatId: string) => void; // the Lead got a question, and answers in this chat
  onClose: () => void;
};

export function WorkWindow(props: WorkWindowProps) {
  const { opened, problem, sendTo, onOp, onSwitch, onPreview, onPlanSaved, onAsked, onClose } = props;
  const { state } = useStudio();
  const run = state.runs.find(({ id }) => id === opened.runId);
  const isBusy = state.busy.has(actKey(opened.runId, opened.taskId));
  if (run === undefined) return null;
  const all = { run, isBusy, problem, sendTo, onClose };
  switch (opened.name) {
    case "open-work":
      return opened.taskId ? <ReviewStep {...all} taskId={opened.taskId} onAsked={onAsked} /> : null;
    case "open-change":
      return opened.taskId ? <ReviewStep {...all} taskId={opened.taskId} isOver /> : null;
    case "open-messages":
      return <MessagesWindow run={run} taskId={opened.taskId} onClose={onClose} />;
    case "edit-plan":
      return <PlanWindow run={run} stepId={opened.taskId} onSaved={onPlanSaved} onClose={onClose} />;
    case "give":
      return opened.taskId ? <GiveStep {...all} taskId={opened.taskId} /> : null;
    case "open-final":
      return (
        <ReviewFinal
          {...all}
          onAsked={onAsked}
          onDrop={() => onSwitch("drop-plan")}
          onPreview={previewVersion(run) === null ? null : onPreview}
        />
      );
    case "check-secret":
      return opened.taskId ? (
        <SecretWindow
          {...all}
          taskId={opened.taskId}
          onFix={async () => (await onOp("fix-task")) && onClose()}
        />
      ) : null;
    case "open-undo":
      return <UndoWindow {...all} />;
    default: {
      const question = QUESTIONS.get(opened.op);
      if (question === undefined) return null;
      return (
        <Ask
          {...question}
          isDanger
          isBusy={isBusy}
          problem={problem}
          onYes={async () => (await onOp(opened.op)) && onClose()}
          onClose={onClose}
        />
      );
    }
  }
}

type PartProps = { run: Run; isBusy: boolean; problem: string | null; sendTo: SendTo; onClose: () => void };

// Only the file and the line are shown, never the text that was found.
function SecretWindow({
  run,
  taskId,
  isBusy,
  problem,
  sendTo,
  onFix,
  onClose,
}: PartProps & { taskId: string; onFix: () => void }) {
  const secrets = run.plan.liveTasks?.find(({ id }) => id === taskId)?.secrets;
  const view = secrets ? notSecretView(secrets) : null;
  const body = secrets ? notSecretBody(secrets) : null;
  return (
    <Dialog
      title="Is this really a password or key?"
      onClose={onClose}
      foot={
        view ? (
          <>
            {body ? (
              <Button
                isBusy={isBusy}
                onClick={async () => {
                  if (await sendTo(`/api/tasks/${taskId}/not-secret`, body)) onClose();
                }}
              >
                It is not a secret
              </Button>
            ) : null}
            <Button look="main" off={isBusy} onClick={onFix}>
              Fix it
            </Button>
          </>
        ) : null
      }
    >
      {view ? (
        <div className="window-text">
          <p>The app stopped this step, because its work seems to hold a password or a key at:</p>
          <ul className="files">
            {view.places.map(({ file, line }) => (
              <li key={`${file} ${line}`}>
                {file}, line {line}
              </li>
            ))}
            {view.more ? <li>{view.more}</li> : null}
          </ul>
          {view.folder ? (
            <p className="note">
              The files are in <span className="files">{view.folder}</span>
            </p>
          ) : null}
          <p>{view.text}</p>
          {view.tooMany ? <p className="tone-you">{view.tooMany}</p> : null}
        </div>
      ) : (
        <p>This finding is settled. There is nothing to decide here any more.</p>
      )}
      <Problem>{problem}</Problem>
    </Dialog>
  );
}

function UndoWindow({ run, isBusy, problem, sendTo, onClose }: PartProps) {
  const [ticked, setTicked] = useState<string | null>(null);
  const [done, setDone] = useState<{ leftover: string[] } | null>(null);
  const [pressed, setPressed] = useState("");
  const { final } = run.plan;
  const undo = final?.undo;
  const branch = final?.branch ?? "main";
  if (done) {
    return (
      <Dialog title="It is out of your project again" onClose={onClose}>
        <div className="window-text">
          <p>Your files are as they were without this work.</p>
          {done.leftover.length > 0 ? (
            <div className="tone-you">
              <p>
                These files should be gone but are still on your computer. A program may be using them. You
                can delete them yourself.
              </p>
              <ul className="files">
                {done.leftover.map((file) => (
                  <li key={file}>{file}</li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      </Dialog>
    );
  }
  if (!undo) return null;
  const screen = undoScreen(undo, branch, ticked);

  async function press(op: string) {
    const request = undo ? undoRequest(op, undo, ticked) : null;
    if (request === null) return;
    setPressed(op);
    const reply = await sendTo(`/api/plans/${run.id}${request.path}`, request.body);
    if (reply === null || !op.startsWith("undo") || op === "undo-check" || op === "undo-stop") return;
    const { leftover } = (reply.data ?? {}) as { leftover?: unknown };
    setDone({ leftover: Array.isArray(leftover) ? leftover.map(String) : [] });
  }
  return (
    <Dialog
      title="Take it out of your project again?"
      onClose={onClose}
      foot={
        <>
          <Button look={screen.buttons.length > 0 ? "quiet" : "plain"} onClick={onClose}>
            {screen.close}
          </Button>
          {screen.buttons.map(({ op, label, main, off }) => (
            <Button
              key={op}
              look={op === "undo-anyway" ? "danger" : main ? "main" : "plain"}
              off={off || isBusy}
              isBusy={isBusy && pressed === op}
              onClick={() => void press(op)}
            >
              {label}
            </Button>
          ))}
        </>
      }
    >
      <div className="window-text" role="status">
        <p className={screen.isDanger ? "tone-problem" : undefined}>{screen.text}</p>
        {screen.warning ? <p className="tone-you">{sentence(screen.warning)}</p> : null}
        {screen.findings ? (
          <pre className="found-text" tabIndex={0} aria-label="What the checks found">
            {screen.findings}
          </pre>
        ) : null}
      </div>
      {screen.tick ? (
        <label className="tick">
          <input
            type="checkbox"
            checked={screen.tick.isOn}
            onChange={(event) => setTicked(event.target.checked ? undo.candidate : null)}
          />
          {screen.tick.label}
        </label>
      ) : null}
      <Problem>{problem}</Problem>
    </Dialog>
  );
}
