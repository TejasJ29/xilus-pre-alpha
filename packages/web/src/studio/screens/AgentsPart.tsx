// How many agents work at the same time: automatic, or a number the user picks. It counts at once.
import {
  agentChoices,
  agentsText,
  settingFrom,
  workingText,
  type AgentsAtOnce,
} from "../../tessera/agents-at-once.ts";
import { useAct, useStudio } from "../context.ts";
import { Problem } from "../ui/controls.tsx";
import { Figure } from "../ui/Figure.tsx";
import { useNarrow } from "../ui/useNarrow.ts";

// One place for each agent the app allows. The lit ones can be used now, and who works stands on one.
// Decoration: the sentence under it says the same.
function Places({ view }: { view: AgentsAtOnce }) {
  const size = useNarrow() ? 3 : 4;
  return (
    <div className="places" aria-hidden="true">
      {Array.from({ length: Math.max(view.most, view.working) }, (_, i) => (
        <span key={i} className={i < view.now ? "place is-open" : "place"}>
          {i < view.working ? <Figure name="builder" size={size} isWorking /> : null}
        </span>
      ))}
    </div>
  );
}

export function AgentsPart() {
  const { studio, state } = useStudio();
  const { run, problem, isBusy } = useAct("agents-at-once");
  const view = state.agentsAtOnce;
  if (view === null) {
    return (
      <p className="note" role="status">
        {state.connection === "reconnecting" ? "The app does not answer." : "Loading"}
      </p>
    );
  }
  const isPaused = Boolean(state.allowance?.pause);
  return (
    <>
      <p className="settings-intro">
        More agents finish sooner. Claude agents then also use up your Claude allowance faster, and your
        computer has more to do. Automatic finds a number that fits.
      </p>
      <Places view={view} />
      <p className="places-text">{workingText(view, isPaused)}</p>
      <div className="at-once">
        <h2 id="at-once" className="section-title">
          Agents at work at once
        </h2>
        <div className="at-once-choices" role="group" aria-labelledby="at-once">
          {agentChoices(view).map(([value, label]) => {
            const isChosen = value === String(view.setting);
            return (
              <button
                key={value}
                type="button"
                className="template"
                aria-pressed={isChosen}
                aria-disabled={isBusy || undefined}
                onClick={(event) => {
                  if (isBusy || event.detail > 1 || isChosen) return;
                  void run(() => studio.sendAgentsAtOnce(settingFrom(value)));
                }}
              >
                {label}
              </button>
            );
          })}
        </div>
        <p role="status">{agentsText(view, isPaused)}</p>
        <Problem>{problem}</Problem>
      </div>
    </>
  );
}
