// The user gives a step of a running plan to another agent. What it says is in tessera/give-step.ts, for both
// pages; if it is possible is decided by the server.
import { useId, useState } from "react";
import { giveBody, giveFirst, GIVE_LABEL, giveView } from "../../tessera/give-step.ts";
import type { Run } from "../../tessera/runs.ts";
import { stepTitle } from "../lib/work.ts";
import { Button, Problem } from "../ui/controls.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { ChoicesMissing, useChoices } from "./PlanParts.tsx";
import type { SendTo } from "./windows.tsx";

type GiveStepProps = {
  run: Run;
  taskId: string;
  isBusy: boolean;
  problem: string | null;
  sendTo: SendTo;
  onClose: () => void;
};

export function GiveStep({ run, taskId, isBusy, problem, sendTo, onClose }: GiveStepProps) {
  const [picked, setPicked] = useState<string | null>(null);
  const id = useId();
  const task = run.plan.liveTasks?.find((one) => one.id === taskId);
  // Agents can be switched on and off while this is open.
  const loaded = useChoices(run.id, `${problem} ${task?.agentProblem}`);
  const { choices } = loaded;
  if (task === undefined) return null;
  const first = giveFirst(task);
  if (first !== null) {
    return (
      <Dialog title={GIVE_LABEL} onClose={onClose} foot={<Button onClick={onClose}>Close</Button>}>
        <p>{first}</p>
        <Problem>{problem}</Problem>
      </Dialog>
    );
  }
  const view = choices ? giveView(task, choices, picked) : null;
  return (
    <Dialog
      title={GIVE_LABEL}
      onClose={onClose}
      foot={
        <>
          <Button look="quiet" onClick={onClose}>
            Leave it as it is
          </Button>
          <Button
            look="main"
            off={!view?.button}
            isBusy={isBusy}
            onClick={async () => {
              if (picked === null || !view?.button) return;
              if (await sendTo(`/api/tasks/${taskId}/agent`, giveBody(task, picked))) onClose();
            }}
          >
            {view?.button ?? "Pick an agent first"}
          </Button>
        </>
      }
    >
      <h3>{stepTitle(task.goal)}</h3>
      {view === null ? (
        <ChoicesMissing {...loaded} />
      ) : (
        <>
          <p>
            {view.now} has it now. {view.why ? <span className="tone-you">{view.why}</span> : null}
          </p>
          <div className="picks" role="group" aria-label="Which agent gets it?">
            {view.options.length === 0 ? (
              <p className="tone-you">
                No other agent can be used now. Switch one on in the settings, under AI tools.
              </p>
            ) : null}
            {view.options.map((agent) => (
              <label key={agent.id} className="pick">
                <input
                  type="radio"
                  name={id}
                  checked={agent.id === picked}
                  onChange={() => setPicked(agent.id)}
                />
                <span>
                  {agent.name}
                  <span className="note">{agent.text}</span>
                </span>
              </label>
            ))}
          </div>
          {view.company ? <p className="tone-you">{view.company}</p> : null}
          <p className="note">{view.happens}</p>
        </>
      )}
      <Problem>{problem}</Problem>
    </Dialog>
  );
}
