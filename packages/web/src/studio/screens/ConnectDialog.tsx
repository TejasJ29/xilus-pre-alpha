// The window "Connect your AI": opens by itself in the start window for who is new, or when the tool nothing
// works without is not ready. One step after the other, with the words and commands of the page "AI tools".
import { cardOf } from "../../tessera/connectors.ts";
import { go, useStudio } from "../context.ts";
import { connectList, gate, startWords, type Connections, type Tool } from "../lib/connections.ts";
import { spriteFor } from "../lib/sprites.ts";
import { Button } from "../ui/controls.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { Figure } from "../ui/Figure.tsx";
import { Guide } from "../ui/Guide.tsx";
import { LookAgain, ToolSwitch } from "./ToolsPart.tsx";

function Head({ tool, view }: { tool: Tool; view: Connections }) {
  const { presence, status, tone } = startWords(tool, view);
  return (
    <>
      <Figure name={spriteFor(tool.id)} size={4} look={presence === "lit" ? "lit" : "dim"} />
      <div className="connect-name">
        <h4 className="tool-name">{tool.name}</h4>
        <p className={`tool-status tone-${tone}`}>{status}</p>
      </div>
    </>
  );
}

function Needed({ tool, view }: { tool: Tool; view: Connections }) {
  const { text, workers, guide } = startWords(tool, view);
  return (
    <div className="connect-tool">
      <Head tool={tool} view={view} />
      <div className="connect-words">
        <p className="tool-text">{text}</p>
        {workers.length > 0 ? <p>{workers.join(", ")}</p> : null}
        {guide ? <Guide guide={guide} tool={tool} hasTitle={false} /> : null}
      </div>
    </div>
  );
}

function Extra({ tool, view }: { tool: Tool; view: Connections }) {
  const card = cardOf(tool, view);
  // A switch that cannot be used yet would only be in the way of the steps.
  const hasSwitch = card.toolSwitch !== null && (card.toolSwitch.on || !card.toolSwitch.isLocked);
  return (
    <li className="connect-tool">
      <Head tool={tool} view={view} />
      <div className="connect-words">
        {hasSwitch || card.guide === null ? <p className="tool-text">{card.text}</p> : null}
        {hasSwitch ? <ToolSwitch tool={tool} card={card} /> : null}
        {card.guide === null ? null : <Guide guide={{ ...card.guide, isOptional: true }} tool={tool} />}
        {card.note ? <p className="note">{card.note}</p> : null}
      </div>
    </li>
  );
}

export function ConnectDialog({ view, onClose }: { view: Connections; onClose: () => void }) {
  const { state } = useStudio();
  const { needed, extras } = connectList(view);
  const { open, isYours, text } = gate(state.connections);
  return (
    <Dialog
      title="Connect your AI"
      onClose={onClose}
      foot={
        <>
          <p className={isYours ? "gate gate-yours connect-gate" : "gate connect-gate"} role="status">
            {text}
          </p>
          <LookAgain />
          {open ? (
            <Button
              look="main"
              onClick={() => {
                onClose();
                go({ screen: "home" });
              }}
            >
              Choose what to build
            </Button>
          ) : (
            <Button onClick={onClose}>Not now</Button>
          )}
        </>
      }
    >
      <div className="connect">
        <p className="tool-text">
          The app works with your own accounts. You sign in inside each company&apos;s own tool: never type a
          password or a key in here.
        </p>
        {needed ? (
          <section>
            <h3>1. {needed.name}: it leads the work</h3>
            <Needed tool={needed} view={view} />
          </section>
        ) : null}
        {extras.length > 0 ? (
          <section>
            <h3>
              {needed ? "2. More builders, if you like" : "Your AI tools. One that can lead is enough."}
            </h3>
            <ul>
              {extras.map((tool) => (
                <Extra key={tool.id} tool={tool} view={view} />
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    </Dialog>
  );
}
