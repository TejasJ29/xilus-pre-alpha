// The page "AI tools" of the settings: the one place where the user sees everything about each tool, switches
// agents on and off, and chooses the model of a tool that has many. The words come from connectors.ts, which
// the Tessera page uses too. Names of models come from programs: they are drawn as text, as everything here.
import { useState } from "react";
import {
  cardOf,
  INTRO,
  modelGroups,
  needsQuestion,
  priceText,
  questionFor,
  SWITCHES_MEAN,
  type Card,
} from "../../tessera/connectors.ts";
import { timeAgo } from "../../tessera/runs.ts";
import { useAct, useStudio } from "../context.ts";
import { sentence, toolLook, type Connections, type Tool } from "../lib/connections.ts";
import { spriteFor } from "../lib/sprites.ts";
import { Button, Problem, Switch } from "../ui/controls.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { AssemblingFigure, Figure } from "../ui/Figure.tsx";
import { Guide } from "../ui/Guide.tsx";

// Also in the bar of the start window.
export function LookAgain() {
  const { studio, state } = useStudio();
  const { run, problem, isBusy } = useAct("connections");
  const { connections, connectionsProblem } = state;
  const isFirst = connections === null && connectionsProblem === null;
  const isLooking = isBusy || isFirst || connections?.isChecking === true;
  const looked = connections?.checkedAt ? timeAgo(connections.checkedAt).toLowerCase() : "";
  return (
    <>
      <Button
        icon="again"
        isBusy={isLooking}
        onClick={() => void (connections === null ? studio.loadConnections() : run((it) => it.sendCheck()))}
      >
        {isLooking ? "Looking" : "Check again"}
      </Button>
      {looked && !isLooking ? <span className="note">Last looked {looked}</span> : null}
      <Problem>{problem === null ? null : sentence(problem)}</Problem>
    </>
  );
}

function AgentSwitch({ agent }: { agent: Card["agents"][number] }) {
  const { studio } = useStudio();
  const { run, problem, isBusy } = useAct(`switch:${agent.id}`);
  return (
    <li>
      <Switch
        label={agent.name}
        isOn={agent.on}
        isBusy={isBusy}
        isLocked={agent.isLocked}
        note={agent.hint ?? undefined}
        onChange={(on) => void run(() => studio.sendSwitch(agent.id, on))}
      />
      <Problem>{problem === null ? null : sentence(problem)}</Problem>
    </li>
  );
}

// Asked before a tool of another company gets work, and before it gets another model.
function ModelQuestion({ tool, onClose }: { tool: Tool; onClose: () => void }) {
  const { studio } = useStudio();
  const { run, problem, isBusy } = useAct(`tool:${tool.id}`);
  const agreed = tool.models?.agreed ?? "";
  const [picked, setPicked] = useState(agreed);
  const groups = tool.models ? modelGroups(tool.models) : [];
  // A model the user agreed to once may be gone by now.
  const isOffered = tool.models?.offers.some(({ id }) => id === picked) === true;
  const { title, points, button, canAgree } = questionFor(tool, picked);
  return (
    <Dialog
      title={title}
      figure={<Figure name={spriteFor(tool.id)} size={4} />}
      onClose={onClose}
      foot={
        <>
          <Button onClick={onClose}>{isBusy ? "Close" : "Not now"}</Button>
          <Button
            look="main"
            isBusy={isBusy}
            off={!canAgree}
            onClick={async () => {
              if ((await run(() => studio.sendTool(tool.id, true, picked))) !== null) onClose();
            }}
          >
            {isBusy ? "Checking its limits" : button}
          </Button>
        </>
      }
    >
      <div className="model-question">
        <label htmlFor="tool-model">Model</label>
        <select
          id="tool-model"
          className="field"
          value={isOffered ? picked : ""}
          disabled={isBusy}
          onChange={(event) => setPicked(event.target.value)}
        >
          <option value="">Choose a model</option>
          {groups.map(({ title: group, models }) => (
            <optgroup key={group} label={group}>
              {models.map(({ id, price }) => (
                <option key={id} value={id}>{`${id} (${priceText(price)})`}</option>
              ))}
            </optgroup>
          ))}
        </select>
        <h3>What this means</h3>
        <ul className="tiles-list">
          {points.map((point) => (
            <li key={point}>{point}</li>
          ))}
        </ul>
        <p className="note" role="status">
          {isBusy
            ? "The app is looking whether it keeps its limits. This can take up to a minute. You may close this window; it goes on."
            : ""}
        </p>
        <Problem>{problem === null ? null : sentence(problem)}</Problem>
      </div>
    </Dialog>
  );
}

// Also in the window "Connect your AI".
export function ToolSwitch({ tool, card }: { tool: Tool; card: Card }) {
  const { studio } = useStudio();
  const [isAsking, setIsAsking] = useState(false);
  const { run, problem, isBusy } = useAct(`tool:${tool.id}`);
  if (card.toolSwitch === null) return null;
  const { on, isLocked } = card.toolSwitch;
  return (
    <>
      <Switch
        label={tool.name}
        isOn={on}
        isBusy={isBusy || tool.models?.isProving}
        isLocked={isLocked}
        onChange={(next) =>
          next && needsQuestion(tool) ? setIsAsking(true) : void run(() => studio.sendTool(tool.id, next))
        }
      />
      {card.model === null ? null : (
        <div className="tool-model">
          <p className="note">Its model</p>
          <p className="model-name">{card.model}</p>
          <Button off={!card.canChangeModel} isBusy={isBusy} onClick={() => setIsAsking(true)}>
            Change the model
          </Button>
        </div>
      )}
      {isAsking ? (
        <ModelQuestion tool={tool} onClose={() => setIsAsking(false)} />
      ) : (
        <Problem>{problem === null ? null : sentence(problem)}</Problem>
      )}
    </>
  );
}

function ToolRow({ tool, view }: { tool: Tool; view: Connections }) {
  const { state } = useStudio();
  const card = cardOf(tool, view);
  const look = toolLook(tool, view);
  const isLooking = state.busy.has("connections");
  return (
    <li className={`tool-row tool-${look.presence}`}>
      <div className="tool-post">
        <AssemblingFigure
          name={spriteFor(tool.id)}
          size={tool.isSupported ? 7 : 4}
          look={isLooking ? "looking" : look.presence}
        />
      </div>
      <div className="tool-about">
        <h3 className="tool-name">
          {tool.name}
          {tool.maker && tool.maker !== tool.name ? <span className="note"> by {tool.maker}</span> : null}
        </h3>
        {tool.isSupported ? (
          <>
            <p className={`tool-status tone-${look.tone}`}>{look.status}</p>
            <p className="tool-text">{card.text}</p>
          </>
        ) : null}
        <dl className="tool-facts">
          {/* Who gets new steps is what the switches beside it say. */}
          {card.facts.slice(0, tool.isSupported ? 2 : 1).map(({ label, value }) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value.replace(/\.+$/, "")}</dd>
            </div>
          ))}
        </dl>
        {card.note ? <p className="tool-text">{card.note}</p> : null}
        {card.guide ? <Guide guide={card.guide} tool={tool} /> : null}
      </div>
      {tool.isSupported ? (
        <div className="tool-switches" role="group" aria-label={`Who may work: ${tool.name}`}>
          <p className="note">May get new steps</p>
          <ToolSwitch tool={tool} card={card} />
          {card.agents.length > 0 ? (
            <ul>
              {card.agents.map((agent) => (
                <AgentSwitch key={agent.id} agent={agent} />
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

export function ToolsPart() {
  const { state } = useStudio();
  const view = state.connections;
  const list = (isSupported: boolean) => view?.tools.filter((tool) => tool.isSupported === isSupported) ?? [];
  const others = list(false);
  return (
    <>
      <p className="settings-intro">{INTRO}</p>
      <div className="look-again">
        <LookAgain />
      </div>
      <Problem>{sentence(state.connectionsProblem ?? "")}</Problem>
      {view === null ? null : (
        <>
          <ul className="tool-rows">
            {list(true).map((tool) => (
              <ToolRow key={tool.id} tool={tool} view={view} />
            ))}
          </ul>
          <p className="settings-intro">{SWITCHES_MEAN}</p>
          {others.length > 0 ? (
            <section className="tools-later" aria-labelledby="tools-later">
              <h2 id="tools-later" className="section-title">
                Not supported yet
              </h2>
              <p className="settings-intro">
                The app looks whether these are here, but cannot give them work yet. You do not have to do
                anything.
              </p>
              <ul className="tool-rows">
                {others.map((tool) => (
                  <ToolRow key={tool.id} tool={tool} view={view} />
                ))}
              </ul>
            </section>
          ) : null}
        </>
      )}
    </>
  );
}
