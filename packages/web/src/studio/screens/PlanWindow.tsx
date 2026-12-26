// Changing the steps of a plan by hand, before anything has started. The rules are in tessera/plan-edit.ts.
// The server checks every change again and decides.
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  carryOver,
  draftOfPlan,
  editStep,
  fieldProblem,
  isAllRemoved,
  isDraftChanged,
  isStepChanged,
  planNews,
  putBackStep,
  removeQuestion,
  removeSteps,
  setWait,
  stepNames,
  tasksOfDraft,
  waitsNow,
  type Field as FieldName,
  type FieldProblem,
  type PlanDraft,
  type StepDraft,
} from "../../tessera/plan-edit.ts";
import { agentName, agentOptions } from "../../tessera/plan-facts.ts";
import { agentOf, type Plan, type Run } from "../../tessera/runs.ts";
import { useIsHere, useStudio } from "../context.ts";
import { sentence } from "../lib/connections.ts";
import { ALL_REMOVED, chatAbout, footLine, NOT_CHANGED, SAVED, unsavedDraft } from "../lib/plan.ts";
import { stepTitle } from "../lib/work.ts";
import { Button } from "../ui/controls.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { TextBox } from "../ui/TextBox.tsx";
import { ChoicesMissing, useChoices, type Choices } from "./PlanParts.tsx";
import { actKey } from "./Work.tsx";

type PlanWindowProps = {
  run: Run;
  stepId: string | null; // the step to open at once
  onSaved: (revision: number) => void;
  onClose: () => void;
};

const idOf = (what: string, stepId: string) => `edit-${what}-${stepId}`;

export function PlanWindow({ run, stepId, onSaved, onClose }: PlanWindowProps) {
  const { studio, state } = useStudio();
  const isHere = useIsHere();
  const { hasChat, isReplaced } = chatAbout(state.chats, run.id);
  // The version the user began with. It stays on the screen until they ask for a newer one.
  const [first, setFirst] = useState(() => unsavedDraft(state.planDrafts, run.id) ?? draftOfPlan(run.plan));
  const draft = state.planDrafts.get(run.id) ?? first;
  const [open, setOpen] = useState<ReadonlySet<string>>(() => {
    const [only, ...rest] = draft.steps;
    const id = stepId ?? (rest.length === 0 ? only?.id : undefined);
    return new Set(id === undefined ? [] : [id]);
  });
  const [asksAbout, setAsksAbout] = useState<string | null>(null);
  const [wrong, setWrong] = useState<FieldProblem | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [isCarried, setIsCarried] = useState(false);
  const [isSavedInPart, setIsSavedInPart] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const choices = useChoices(run.id, wrong?.field === "agent");
  const top = useRef<HTMLParagraphElement>(null);

  // Where the keyboard goes once the change is drawn: the pressed button is often gone by then.
  const next = useRef<string | null>(stepId === null ? null : idOf("goal", stepId));
  useEffect(() => {
    if (next.current === null) return;
    const element = document.getElementById(next.current);
    next.current = null;
    element?.focus({ preventScroll: true });
    element?.scrollIntoView({ block: "center" });
  });
  // Changed and changed back is no change, so it must not wait here for the user.
  useEffect(
    () => () => {
      if (unsavedDraft(studio.read().planDrafts, run.id) === null) studio.keepPlanDraft(run.id, null);
    },
    [studio, run.id],
  );

  const isChanged = isDraftChanged(draft);
  // While it is being saved, the newer version is the user's own.
  const news = isSending ? null : planNews(draft, run.plan, isReplaced);
  const line = footLine({ news, problem, isCarried, isSavedInPart }, isChanged);

  function settle() {
    setProblem(null);
    setWrong(null);
    setIsCarried(false);
    setIsSavedInPart(false);
  }
  function write(changed: PlanDraft) {
    studio.keepPlanDraft(run.id, changed);
    settle();
  }
  function toggle(id: string) {
    const isOpen = open.has(id);
    setOpen(new Set(isOpen ? [...open].filter((one) => one !== id) : [...open, id]));
    if (!isOpen) next.current = idOf("goal", id);
  }
  function remove(ids: string[], pressed: string) {
    write(removeSteps(draft, ids));
    setAsksAbout(null);
    next.current = idOf("back", pressed);
  }
  function askToRemove(id: string) {
    if (removeQuestion(draft, id) === null) return remove([id], id);
    setAsksAbout(id);
    next.current = idOf("keep", id);
  }
  function takeNew() {
    settle();
    if (isChanged) {
      studio.keepPlanDraft(run.id, carryOver(draft, run.plan));
      setIsCarried(true);
    } else {
      studio.keepPlanDraft(run.id, null);
      setFirst(draftOfPlan(run.plan));
    }
    top.current?.scrollIntoView({ block: "end" });
  }
  function discard() {
    studio.keepPlanDraft(run.id, null);
    onClose();
  }

  // Why it was not saved. All that was typed stays.
  function refused(reply: { status: number; body?: unknown }, error: string, sent: PlanDraft) {
    const found = fieldProblem(reply.body, sent);
    if (found === null) {
      return reply.status === 409
        ? "Not saved. What you typed is still here."
        : `Not saved. ${sentence(error)}`;
    }
    setWrong(found);
    setOpen((now) => new Set([...now, ...found.stepIds]));
    next.current = idOf(found.field, found.stepIds[0] ?? "");
    const numbers = sent.steps.filter(({ id }) => found.stepIds.includes(id)).map(({ number }) => number);
    return `Not saved. Look at ${stepNames(numbers)}.`;
  }
  async function save() {
    if (!isChanged) return setProblem(NOT_CHANGED);
    if (isAllRemoved(draft)) return setProblem(ALL_REMOVED);
    settle();
    setAsksAbout(null);
    setIsSending(true);
    const body = { revision: draft.revision, tasks: tasksOfDraft(draft) };
    const done = await studio.act(actKey(run.id, null), () =>
      studio.api.send("PUT", `/api/plans/${run.id}/tasks`, body),
    );
    setIsSending(false);
    if (done === null) return setProblem("Not saved: something else is being done with this plan.");
    if (!done.ok) {
      const why = refused(done.reply, done.error, draft);
      if (isHere.current) return setProblem(why);
      return studio.notify(`${why} Press Change the steps to go on.`);
    }
    const plan = done.data as Plan;
    // Typing goes on while it is sent: such text stays, as a change that is not saved.
    const typed = studio.read().planDrafts.get(run.id);
    const rest = typed === undefined || typed === draft ? null : carryOver(typed, plan);
    const isAllSaved = rest === null || !isDraftChanged(rest);
    studio.keepPlanDraft(run.id, isAllSaved ? null : rest);
    if (!isHere.current) return studio.notify(SAVED, "plain");
    if (isAllSaved) return onSaved(plan.revision);
    setIsSavedInPart(true);
  }

  return (
    <Dialog
      isWide
      title="Change the steps"
      onClose={onClose}
      foot={
        <>
          {line ? (
            <p className={`foot-line tone-${line.tone}`} role={line.tone === "problem" ? "alert" : "status"}>
              {line.text}
            </p>
          ) : null}
          <div className="foot-start">
            {isChanged ? (
              <Button look="quiet" off={isSending} onClick={discard}>
                Throw my changes away
              </Button>
            ) : null}
          </div>
          {news === null ? (
            <Button look="main" isBusy={isSending} onClick={() => void save()}>
              Save the changes
            </Button>
          ) : news.canShowNew ? (
            <Button look="main" onClick={takeNew}>
              {isChanged ? "Take the new version, keep what I typed" : "Show the new version"}
            </Button>
          ) : (
            <Button onClick={onClose}>Close</Button>
          )}
        </>
      }
    >
      <p className="note" ref={top}>
        Nothing has started yet. When you save, the app checks the plan again.
        {hasChat
          ? " If you ask the Lead for a change later, it makes new steps without your changes here."
          : ""}
      </p>
      <ol className="edit-steps">
        {draft.steps.map((step) => (
          <EditStep
            key={step.id}
            {...{ draft, step, choices, wrong, write }}
            isOpen={open.has(step.id)}
            isAsking={asksAbout === step.id}
            onToggle={() => toggle(step.id)}
            onRemove={() => askToRemove(step.id)}
            onRemoveNow={(ids) => remove(ids, step.id)}
            onKeep={() => {
              setAsksAbout(null);
              next.current = idOf("remove", step.id);
            }}
            onPutBack={() => {
              write(putBackStep(draft, step.id));
              next.current = idOf("remove", step.id);
            }}
          />
        ))}
      </ol>
    </Dialog>
  );
}

type EditStepProps = {
  draft: PlanDraft;
  step: StepDraft;
  choices: Choices;
  wrong: FieldProblem | null;
  isOpen: boolean;
  isAsking: boolean;
  write: (draft: PlanDraft) => void;
  onToggle: () => void;
  onRemove: () => void;
  onRemoveNow: (ids: string[]) => void;
  onKeep: () => void;
  onPutBack: () => void;
};

function EditStep(props: EditStepProps) {
  const { draft, step, choices, wrong, isOpen, isAsking } = props;
  const { id, number } = step;
  const title = stepTitle(step.goal) || "No text yet";
  if (step.isRemoved) {
    return (
      <li className="edit-step is-removed">
        <div className="edit-head">
          <span className="note">{number}</span>
          <div className="edit-words">
            <h3>
              <s>{title}</s>
            </h3>
            <p className="note">Removed</p>
          </div>
          <Button id={idOf("back", id)} aria-label={`Put step ${number} back`} onClick={props.onPutBack}>
            Put back
          </Button>
        </div>
      </li>
    );
  }
  const question = isAsking ? removeQuestion(draft, id) : null;
  return (
    <li className="edit-step">
      <div className="edit-head">
        <span className="note">{number}</span>
        <div className="edit-words">
          <h3>{title}</h3>
          <p className="note">
            {choices.choices ? agentName(choices.choices, step.agent) : agentOf(step.agent).agentLabel}
            {isStepChanged(draft, step) ? <span className="tone-good">. Changed, not saved</span> : null}
          </p>
        </div>
        <div className="buttons">
          <Button
            aria-expanded={isOpen}
            aria-label={`${isOpen ? "Close" : "Change"} step ${number}`}
            onClick={props.onToggle}
          >
            {isOpen ? "Close" : "Change"}
          </Button>
          <Button
            look="quiet"
            id={idOf("remove", id)}
            aria-label={`Remove step ${number}`}
            onClick={props.onRemove}
          >
            Remove
          </Button>
        </div>
      </div>
      {question ? (
        <div className="step-ask">
          <p>{question.text}</p>
          <div className="buttons">
            <Button id={idOf("keep", id)} onClick={props.onKeep}>
              Keep it
            </Button>
            <Button onClick={() => props.onRemoveNow([id])}>Remove only step {number}</Button>
            <Button onClick={() => props.onRemoveNow(question.ids)}>{question.withThem}</Button>
          </div>
        </div>
      ) : null}
      {isOpen ? <Fields {...{ draft, step, choices, wrong }} write={props.write} /> : null}
    </li>
  );
}

type FieldsProps = Pick<EditStepProps, "draft" | "step" | "choices" | "wrong" | "write">;

function Fields({ draft, step, choices, wrong, write }: FieldsProps) {
  const { id } = step;
  const others = draft.steps.filter((other) => other.id !== id && !other.isRemoved);
  const waits = waitsNow(draft, id);
  const about = { stepId: id, wrong };
  return (
    <div className="edit-fields">
      <Field
        {...about}
        name="goal"
        label="What should it do?"
        hint="The first line is the name of the step."
        box={(ties) => (
          <TextBox
            {...ties}
            className="field"
            rows={3}
            sendsOn="never"
            value={step.goal}
            onText={(goal) => write(editStep(draft, id, { goal }))}
          />
        )}
      />
      <Field
        {...about}
        name="files"
        label="Which files may it change?"
        hint="One per line. A whole folder ends with /, such as src/. New files count too."
        box={(ties) => (
          <TextBox
            {...ties}
            className="field files"
            rows={2}
            sendsOn="never"
            spellCheck={false}
            value={step.files}
            onText={(files) => write(editStep(draft, id, { files }))}
          />
        )}
      />
      <Field
        {...about}
        name="test"
        label="How can one tell that it is done?"
        hint="The agent and the reviewer read this. The app does not test it by itself."
        box={(ties) => (
          <TextBox
            {...ties}
            className="field"
            rows={2}
            sendsOn="never"
            value={step.test}
            onText={(test) => write(editStep(draft, id, { test }))}
          />
        )}
      />
      {others.length > 0 ? (
        <Field
          {...about}
          isGroup
          name="waitsFor"
          label="What does it wait for?"
          hint="It begins when the ticked steps are done. With nothing ticked it can begin right away."
          box={() =>
            others.map((other) => (
              <label key={other.id} className="pick">
                <input
                  type="checkbox"
                  checked={waits.includes(other.id)}
                  onChange={({ target }) => write(setWait(draft, id, other.id, target.checked))}
                />
                <span>
                  {other.number}. {stepTitle(other.goal) || "No text yet"}
                </span>
              </label>
            ))
          }
        />
      ) : null}
      <Field
        {...about}
        isGroup
        name="agent"
        label="Which agent does it?"
        hint="All of them can only work with files. A stronger Claude model uses more of your Claude allowance."
        box={() =>
          choices.choices === null ? (
            <ChoicesMissing {...choices} />
          ) : (
            <>
              {choices.choices.agents.length === 0 ? (
                <p>No agent can be used right now. Look at AI tools in the settings.</p>
              ) : null}
              {agentOptions(choices.choices, step.agent).map((agent) => (
                <label key={agent.id} className="pick">
                  <input
                    type="radio"
                    name={idOf("agents", id)}
                    checked={agent.id === step.agent}
                    disabled={agent.isOff}
                    onChange={() => write(editStep(draft, id, { agent: agent.id }))}
                  />
                  <span>
                    {agent.name}
                    <span className={`note${agent.isOff ? " tone-you" : ""}`}>{agent.text}</span>
                  </span>
                </label>
              ))}
            </>
          )
        }
      />
    </div>
  );
}

// What ties the hint and the problem to the box, for a screen reader.
type Ties = { id: string; "aria-describedby": string; "aria-invalid": boolean };
type FieldProps = {
  stepId: string;
  name: FieldName;
  label: string;
  hint: string;
  wrong: FieldProblem | null;
  isGroup?: boolean; // several small boxes instead of one
  box: (ties: Ties) => ReactNode;
};

function Field({ stepId, name, label, hint, wrong, isGroup = false, box }: FieldProps) {
  const id = idOf(name, stepId);
  const problem = wrong?.field === name && wrong.stepIds.includes(stepId) ? wrong.text : null;
  const describedBy = `${id}-hint${problem === null ? "" : ` ${id}-problem`}`;
  const ties = { id, "aria-describedby": describedBy, "aria-invalid": problem !== null };
  return (
    <div className="edit-field">
      <div>
        {isGroup ? <h4 id={`${id}-label`}>{label}</h4> : <label htmlFor={id}>{label}</label>}
        <p id={`${id}-hint`} className="note">
          {hint}
        </p>
      </div>
      {isGroup ? (
        <div
          id={id}
          className="picks"
          role="group"
          tabIndex={-1}
          aria-labelledby={`${id}-label`}
          aria-describedby={describedBy}
        >
          {box(ties)}
          <FieldSaid id={id} text={problem} />
        </div>
      ) : (
        <div>
          {box(ties)}
          <FieldSaid id={id} text={problem} />
        </div>
      )}
    </div>
  );
}

const FieldSaid = ({ id, text }: { id: string; text: string | null }) =>
  text === null ? null : (
    <p id={`${id}-problem`} className="problem">
      {text}
    </p>
  );
