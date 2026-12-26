// The work: every step on its own track, from Waiting to Done, with the figure of its agent standing where
// it is. The thin lines at the left join a step with the ones it waits for.
import { useEffect, useId, useRef, useState } from "react";
import { factsOf, othersOf } from "../../tessera/plan-facts.ts";
import type { PlanTask, Run } from "../../tessera/runs.ts";
import { useStudio } from "../context.ts";
import { agentWarning, chatAbout, planWords, SAVED, startWords, unsavedDraft } from "../lib/plan.ts";
import { noPlanBecause } from "../lib/requests.ts";
import { HELD_BACK } from "../lib/review.ts";
import { roleName, withRoleNames } from "../lib/roles.ts";
import { saidIn } from "../lib/messages.ts";
import { spriteFor } from "../lib/sprites.ts";
import {
  canStart,
  finalStep,
  needsYou,
  STATIONS,
  stepsOf,
  wires,
  workState,
  type Step,
  type StepButton,
} from "../lib/work.ts";
import { stepsText } from "../lib/words.ts";
import { ApprovalSwitch } from "../ui/Approval.tsx";
import { Button, Problem } from "../ui/controls.tsx";
import { Figure } from "../ui/Figure.tsx";
import { SaidList } from "./MessagesWindow.tsx";
import { ChoicesMissing, Facts, useChoices, type Choices } from "./PlanParts.tsx";

export type Press = (op: string, taskId: string | null) => void;
// What the last press led to, by actKey: why it did not work, or what it waits for (`isWait`).
export type Said = { op: string; text: string; isWait: boolean };
export type Problems = ReadonlyMap<string, Said>;
// The same key for every button of one piece of work, so two of them can never be pressed at once.
export const actKey = (runId: string, taskId: string | null) => `work ${runId} ${taskId ?? "all"}`;

const LAST = STATIONS.length - 1;
const placeAt = (at: number) => `${(at / LAST) * 100}%`;

function Track({ step }: { step: Step }) {
  const { at, mood, isEnded } = step;
  return (
    <div className={`track mood-${mood}${isEnded ? " is-ended" : ""}`} aria-hidden="true">
      <div className="track-inner">
        <div className="track-line">
          <span className="track-full" style={{ width: placeAt(at) }} />
          {STATIONS.map((name, index) => (
            <i
              key={name}
              className={`station${index < at || mood === "done" ? " is-behind" : ""}${index === at ? " is-here" : ""}`}
              style={{ left: placeAt(index) }}
            />
          ))}
        </div>
        <span className="track-figure" style={{ left: placeAt(at) }}>
          <Figure
            name={spriteFor(step.role)}
            size={3}
            look={isEnded || (mood === "quiet" && at === 0) ? "dim" : "lit"}
            isWorking={mood === "busy"}
          />
        </span>
      </div>
    </div>
  );
}

function Wires({ row }: { row: ReturnType<typeof wires>[number] }) {
  if (row.length === 0) return null;
  return (
    <div className="wires" aria-hidden="true">
      {row.map((wire, lane) => (
        <span key={lane} className="lane">
          {wire?.up ? <i className="wire-up" /> : null}
          {wire?.down ? <i className="wire-down" /> : null}
          {wire?.touch ? <i className={wire.isEnd ? "wire-end" : "wire-dot"} /> : null}
        </span>
      ))}
    </div>
  );
}

type StepRowProps = {
  step: Step;
  run: Run;
  row: ReturnType<typeof wires>[number];
  press: Press;
  said: Said | undefined;
  choices?: Choices; // only while the plan waits for Start
};

function StepRow({ step, run, row, press, said, choices }: StepRowProps) {
  const { state } = useStudio();
  const [isOpen, setIsOpen] = useState(false);
  const [pressed, setPressed] = useState("");
  const id = useId();
  const taskId = step.id === "final" ? null : step.id;
  const isBusy = state.busy.has(actKey(run.id, taskId));
  const { more } = step;
  const planned = choices ? run.plan.tasks?.find((task) => task.id === step.id) : undefined;
  const warning =
    step.warning ?? (planned && choices ? agentWarning(planned.assigned_agent, choices.choices) : null);
  const isBusyWith = (op: string) => isBusy && pressed === op;
  function pressOne(op: string) {
    setPressed(op);
    press(op, taskId);
  }
  // The one thing to do is a button right under the reason. The others stay out of the way, and ending a
  // step for good is only among its details.
  // Its next try has been asked for already.
  const isWaiting = said?.isWait === true;
  const main = needsYou(step) && !isWaiting ? step.buttons.find((button) => button.main) : undefined;
  const others = step.buttons.filter(
    (button) => button !== main && !(isWaiting && ["fix-task", "retry", "give"].includes(button.op)),
  );
  const isHidden = ({ op }: StepButton) => op === "cancel" && more !== null;
  const link = ({ op, label }: StepButton) => (
    <button
      key={op}
      type="button"
      className="link note"
      aria-disabled={isBusy || undefined}
      aria-describedby={`${id}-title`}
      onClick={(event) => (isBusy || event.detail > 1 ? undefined : pressOne(op))}
    >
      {isBusyWith(op) ? "One moment" : label}
    </button>
  );
  return (
    <li
      id={`step-${step.id}`}
      className={`step mood-${isWaiting ? "quiet" : step.mood}${step.isEnded ? " is-ended" : ""}`}
    >
      <Wires row={row} />
      <div className="step-words">
        <h3 id={`${id}-title`} className="step-title">
          {step.number === null ? null : <span className="step-number">{step.number}</span>}
          <span>{step.title}</span>
        </h3>
        <p className="step-status">{isWaiting ? "Waiting" : step.status}</p>
        {isWaiting ? (
          <p className="step-detail" role="status">
            {said.text}
          </p>
        ) : step.detail ? (
          <p className="step-detail">{step.detail}</p>
        ) : null}
        {step.found ? (
          <details className="step-found">
            <summary className="link">{step.found.title}</summary>
            {step.found.text === null ? (
              <p className="step-detail">{HELD_BACK}</p>
            ) : (
              <pre className="found-text" tabIndex={0} aria-label={step.found.title}>
                {step.found.text}
              </pre>
            )}
          </details>
        ) : null}
        {step.ask ? (
          <div className="step-ask">
            <h4>{step.ask.title}</h4>
            <p className="is-short">{step.ask.text}</p>
          </div>
        ) : null}
        {warning ? <p className="step-warning">{warning}</p> : null}
        {main ? (
          <div className="buttons step-buttons">
            <Button
              look="main"
              isBusy={isBusyWith(main.op)}
              off={isBusy}
              aria-describedby={`${id}-title`}
              onClick={() => pressOne(main.op)}
            >
              {main.label}
            </Button>
          </div>
        ) : null}
        {/* After a refusal the new state often gives the same reason. */}
        <Problem>{isWaiting || said?.text === step.detail ? undefined : said?.text}</Problem>
      </div>
      <Track step={isWaiting ? { ...step, mood: "quiet" } : step} />
      <div className="step-who">
        <p className={`note${planned ? " is-alone" : ""}`}>
          {roleName(step.role, step.roleName, run.plan.template, state.templates)}
          {step.agent ? `, ${step.agent}` : ""}
          {step.after.length > 0 && !step.status.startsWith("Waits")
            ? `. Builds on ${stepsText(step.after)}`
            : ""}
        </p>
        {more ? (
          <button
            type="button"
            className="link note"
            aria-expanded={isOpen}
            aria-controls={`${id}-more`}
            onClick={() => setIsOpen(!isOpen)}
          >
            {isOpen ? "Hide the details" : planned ? "What it does and may do" : "Details"}
          </button>
        ) : null}
        {planned ? link({ op: "edit-plan", label: "Change this step", main: false }) : null}
        {step.talks ? link({ op: "open-messages", label: step.talks, main: false }) : null}
        {others.filter((button) => !isHidden(button)).map(link)}
        {step.skills.length > 0 ? (
          <p className="note step-skills" title="Advice its agent read before it began">
            Skills: {step.skills.join(", ")}
          </p>
        ) : null}
      </div>
      {more && isOpen ? (
        <div id={`${id}-more`} className="step-extra">
          <dl className="step-more">
            {more.goal ? (
              <>
                <dt>What to do</dt>
                <dd className="step-goal">{more.goal}</dd>
              </>
            ) : null}
            <dt>May change</dt>
            <dd>
              <ul className="files">
                {more.files.map((file) => (
                  <li key={file}>{file}</li>
                ))}
              </ul>
            </dd>
            {more.test ? (
              <>
                <dt>Done when</dt>
                <dd>{more.test}</dd>
              </>
            ) : null}
            {more.why && !choices?.choices ? (
              <>
                <dt>Why this agent</dt>
                <dd>{more.why}</dd>
              </>
            ) : null}
            {more.hint ? (
              <>
                <dt>Its agent</dt>
                <dd>{more.hint}</dd>
              </>
            ) : null}
            {others.some(isHidden) ? (
              <>
                <dt>Not needed?</dt>
                <dd>{others.filter(isHidden).map(link)}</dd>
              </>
            ) : null}
          </dl>
          {planned && choices ? (
            <>
              <h4>Who does this and what may it do?</h4>
              {choices.choices ? (
                <dl className="step-more">
                  <Facts
                    facts={factsOf(
                      planned,
                      withRoleNames(choices.choices, run.plan.template, state.templates),
                    )}
                  />
                </dl>
              ) : (
                <ChoicesMissing {...choices} />
              )}
            </>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

const SHOWN = 3;

function Messages({ run, onAll }: { run: Run; onAll: () => void }) {
  const said = saidIn(run);
  if (said.length === 0) return null;
  return (
    <section className="between" aria-label="What the agents wrote to each other">
      <h3 className="section-title">Between the agents</h3>
      <SaidList said={said.slice(-SHOWN)} isShort />
      <button type="button" className="link" onClick={onAll}>
        {said.length === 1 ? "Read it in full" : `Read all ${said.length} in full`}
      </button>
    </section>
  );
}

function showStep(id: string | null) {
  const row = document.getElementById(`step-${id}`);
  row?.scrollIntoView({ block: "center" });
  row?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
}

// Steps can still be finished, so it matters who approves them.
const isOpen = ({ plan }: Run) =>
  plan.status === "proposed" ||
  (plan.status === "approved" &&
    (plan.liveTasks?.some(({ status }) => status !== "done" && status !== "cancelled") ?? false));

type WorkProps = {
  run: Run;
  press: Press;
  problems: Problems;
  savedRevision: number | null; // of the steps the user has just changed by hand
  others: { id: string; label: string }[]; // other plans of the same chat
  onOther: (id: string) => void;
  hasChat: boolean;
  hasPreview: boolean;
  onPreview: () => void;
};

export function Work(props: WorkProps) {
  const { run, press, problems, savedRevision, others, onOther, hasChat, hasPreview, onPreview } = props;
  const { studio, state: all } = useStudio();
  const isBusy = all.busy.has(actKey(run.id, null));
  // A refused Start is shown beside Start, the others at the row they belong to.
  const isAtTop = (op: string) => ["start", "reject"].includes(op);
  const planProblem = problems.get(actKey(run.id, null));
  const topProblem = planProblem && isAtTop(planProblem.op) ? planProblem.text : undefined;
  const finalProblem = planProblem && !isAtTop(planProblem.op) ? planProblem : undefined;
  const steps = stepsOf(run);
  const final = finalStep(run);
  const isProposed = run.plan.status === "proposed";
  const isUnsaved = unsavedDraft(all.planDrafts, run.id) !== null;
  const state = planWords(workState(run), run.plan.status, {
    isUnsaved,
    isReplaced: chatAbout(all.chats, run.id).isReplaced,
  });
  const choices = useChoices(isProposed ? run.id : null, topProblem);
  const rows = wires(steps);
  const { goal } = run;
  return (
    <div className={`work mood-${state.mood}`}>
      <header className="work-head">
        <div className="work-words" role="status">
          <h1 className="headline">{state.headline}</h1>
          <p>
            {state.text}
            {state.waiting ? (
              <>
                {" "}
                <button type="button" className="link" onClick={() => showStep(state.waiting)}>
                  Show it
                </button>
              </>
            ) : null}
          </p>
        </div>
        <div className="buttons">
          {isProposed && !isUnsaved ? (
            <>
              <Button look="quiet" off={isBusy} onClick={() => press("reject", null)}>
                Turn it down
              </Button>
              <Button off={isBusy} onClick={() => press("edit-plan", null)}>
                Change the steps
              </Button>
            </>
          ) : null}
          {hasPreview ? <Button onClick={onPreview}>Open the preview</Button> : null}
          {(isProposed && !isUnsaved) || canStart(run) ? (
            <Button look="main" isBusy={isBusy} onClick={() => press("start", null)}>
              Start
            </Button>
          ) : null}
        </div>
      </header>
      <Problem>{topProblem}</Problem>
      {isProposed && !isUnsaved ? <StartNote tasks={run.plan.tasks ?? []} choices={choices.choices} /> : null}
      {isUnsaved ? (
        <Unsaved
          isProposed={isProposed}
          onGoOn={() => press("edit-plan", null)}
          onDiscard={() => studio.keepPlanDraft(run.id, null)}
        />
      ) : null}
      {isProposed ? (
        <PlanNews
          revision={run.plan.revision}
          savedRevision={savedRevision}
          isQuiet={isUnsaved || topProblem !== undefined}
        />
      ) : null}
      {isOpen(run) ? <ApprovalSwitch /> : null}
      {run.plan.status === "failed" ? (
        <>
          <p className="step-detail">{noPlanBecause(run.plan.error)}</p>
          {hasChat ? (
            <p className="step-detail">You can try again in the chat, or change what you asked for.</p>
          ) : null}
        </>
      ) : null}
      {run.plan.status === "planning" ? (
        <div className="planning">
          <Figure name="lead" size={8} isWorking />
        </div>
      ) : null}
      {steps.length > 0 ? (
        <>
          <div className="stations" aria-hidden="true">
            <div className="track-inner">
              {STATIONS.map((name, index) => (
                <span key={name} style={{ left: placeAt(index) }}>
                  {name}
                </span>
              ))}
            </div>
          </div>
          <ol className="steps">
            {steps.map((step, index) => (
              <StepRow
                key={step.id}
                step={step}
                run={run}
                row={rows[index] ?? []}
                press={press}
                said={problems.get(actKey(run.id, step.id))}
                choices={isProposed ? choices : undefined}
              />
            ))}
            {final ? (
              <StepRow
                step={final}
                run={run}
                row={(rows[0] ?? []).map(() => null)}
                press={press}
                said={finalProblem}
              />
            ) : null}
          </ol>
        </>
      ) : null}
      {isProposed && choices.choices ? (
        <details className="others">
          <summary className="link">Who else takes part?</summary>
          <dl className="step-more">
            <Facts facts={othersOf(choices.choices)} />
          </dl>
        </details>
      ) : null}
      <Messages run={run} onAll={() => press("open-messages", null)} />
      <footer className="work-foot">
        <details>
          <summary className="link note">What the Lead was asked to plan</summary>
          <p className="said">{goal}</p>
        </details>
        {others.length > 0 ? (
          <p className="note">
            Other plans in this chat:{" "}
            {others.map(({ id, label }) => (
              <button key={id} type="button" className="link" onClick={() => onOther(id)}>
                {label}
              </button>
            ))}
          </p>
        ) : null}
      </footer>
    </div>
  );
}

// Beside Start, and never behind something to open: what it costs, and to whom the code goes.
function StartNote({ tasks, choices }: { tasks: PlanTask[]; choices: Choices["choices"] }) {
  const { text, isYours } = startWords(tasks, choices?.readers);
  return <p className={`work-note${isYours ? " tone-you" : " note"}`}>{text}</p>;
}

// Steps changed by hand that are in no plan yet. Before they are settled the plan cannot start: it would do
// something else than the user typed.
function Unsaved(props: { isProposed: boolean; onGoOn: () => void; onDiscard: () => void }) {
  const { isProposed, onGoOn, onDiscard } = props;
  return (
    <div className="work-note unsaved">
      <p className="tone-you">
        {isProposed
          ? "You have changes that are not saved. They are not in the steps below. Save them or throw them away, then you can start."
          : "You had begun to change these steps. Your changes were not saved, and it is too late for them now."}
      </p>
      <div className="buttons">
        <Button look="quiet" onClick={onDiscard}>
          Throw my changes away
        </Button>
        <Button look={isProposed ? "main" : "plain"} onClick={onGoOn}>
          {isProposed ? "Go on changing" : "See what I typed"}
        </Button>
      </div>
    </div>
  );
}

type PlanNewsProps = { revision: number; savedRevision: number | null; isQuiet: boolean };

// The steps on the screen are always the newest ones. When they are not the ones the user began to read,
// that is said, so that nobody presses Start for something they have not seen.
function PlanNews({ revision, savedRevision, isQuiet }: PlanNewsProps) {
  const [first] = useState(revision);
  const line = useRef<HTMLParagraphElement>(null);
  const isSaved = revision === savedRevision;
  // The user may have opened the window from a step far below.
  useEffect(() => {
    if (isSaved) line.current?.scrollIntoView({ block: "center" });
  }, [isSaved]);
  if (isQuiet || !(isSaved || revision > Math.max(first, savedRevision ?? 0))) return null;
  return (
    <p ref={line} className={`work-note tone-${isSaved ? "good" : "you"}`} role="status">
      {isSaved ? SAVED : "This plan was changed in another window. You see its newest version."}
    </p>
  );
}

// Before there is a plan.
export function NoWork({ text }: { text: string }) {
  return (
    <div className="no-work">
      <div className="crew-gone" aria-hidden="true">
        <Figure name="frontend" size={6} look="dim" />
        <Figure name="backend" size={6} look="dim" />
        <Figure name="reviewer" size={6} look="dim" />
      </div>
      <p>{text}</p>
    </div>
  );
}
