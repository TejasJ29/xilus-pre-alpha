// The start window: which AI tools are on this computer, and whether they can work for you. Everything else
// about them is on the page "AI tools" of the settings.
import { useRef, useState } from "react";
import {
  gate,
  offersConnect,
  sentence,
  startWords,
  type Connections,
  type Tool,
} from "../lib/connections.ts";
import { routeHash } from "../lib/route.ts";
import { readSaved, writeSaved } from "../lib/saved.ts";
import { spriteFor } from "../lib/sprites.ts";
import { go, useStudio } from "../context.ts";
import { Bar } from "../ui/Bar.tsx";
import { Button, Problem } from "../ui/controls.tsx";
import { AssemblingFigure } from "../ui/Figure.tsx";
import { Floor } from "../ui/Floor.tsx";
import { Guide } from "../ui/Guide.tsx";
import { useNarrow } from "../ui/useNarrow.ts";
import { ConnectDialog } from "./ConnectDialog.tsx";
import { LookAgain } from "./ToolsPart.tsx";

const CONNECT_SEEN = "studio-connect-seen";

// Shown while the first answer is on its way. The server decides which tools there really are.
const EXPECTED: Connections = {
  checkedAt: null,
  isChecking: true,
  isWindows: false,
  crew: null,
  tools: [
    ["claude", "Claude Code"],
    ["opencode", "OpenCode"],
    ["codex", "Codex"],
    ["gemini", "Gemini CLI"],
    ["antigravity", "Antigravity"],
  ].map(([id = "", name = ""]) => ({
    ...{ id, name, maker: "", state: "checking" as const, isSupported: false, isInstalled: null },
    ...{ isSignedIn: null, on: null, isHeldOff: false, version: null, why: null, note: null },
    ...{
      installCommand: null,
      installUrl: null,
      signInCommand: null,
      agents: [],
      models: null,
      leadModels: [],
    },
  })),
};

function ToolWords({ tool, view }: { tool: Tool; view: Connections }) {
  const { status, tone, text, workers, guide } = startWords(tool, view);
  return (
    <div className="tool-words">
      <h2 className="tool-name">{tool.name}</h2>
      <p className={`tool-status tone-${tone}`}>{status}</p>
      <p className="tool-text">{text}</p>
      {workers.length > 0 ? <p className="tool-workers">{workers.join(", ")}</p> : null}
      {guide ? <Guide guide={guide} tool={tool} hasTitle={false} /> : null}
    </div>
  );
}

function Lineup() {
  const { state } = useStudio();
  const stage = useRef<HTMLDivElement>(null);
  const isNarrow = useNarrow();
  const isBusy = state.busy.has("connections");
  const view = state.connections ?? EXPECTED;
  const size = isNarrow ? 5 : 10;
  const lit = isBusy ? [] : view.tools.filter((tool) => tool.state === "ready").map(({ id }) => id);
  const hasFailed = state.connections === null && state.connectionsProblem !== null;
  return (
    <>
      <div className="stage" ref={stage}>
        {isNarrow ? null : <Floor stage={stage} lit={lit.join(" ")} size={size} />}
        <ul className="lineup">
          {view.tools.map((tool) => {
            const { presence } = startWords(tool, view);
            return (
              <li key={tool.id} className={`tool tool-${presence}`}>
                <div className="tool-figure" data-post={tool.id}>
                  <AssemblingFigure
                    name={spriteFor(tool.id)}
                    size={size}
                    look={hasFailed ? "gone" : isBusy ? "looking" : presence}
                  />
                </div>
                {hasFailed ? (
                  <h2 className="tool-name">{tool.name}</h2>
                ) : (
                  <ToolWords tool={tool} view={view} />
                )}
              </li>
            );
          })}
        </ul>
      </div>
      <Problem>{sentence(state.connectionsProblem ?? "")}</Problem>
    </>
  );
}

export function Start() {
  const { state } = useStudio();
  const { open, isYours, text } = gate(state.connections);
  // Null: nobody has opened or closed it yet. Once open it stays, also while the app looks again.
  const [isConnecting, setIsConnecting] = useState<boolean | null>(null);
  if (isConnecting === null && offersConnect(state.connections, readSaved(CONNECT_SEEN) !== null)) {
    setIsConnecting(true);
  }
  function closeConnect() {
    writeSaved(CONNECT_SEEN, "yes");
    setIsConnecting(false);
  }
  return (
    <div className="page start">
      <Bar />
      <main id="main" tabIndex={-1}>
        <h1 className="headline headline-big">Who is here?</h1>
        <p className="lead-text">
          This app has no AI of its own. It hands your work to the AI tools on this computer. These are the
          ones it knows.
        </p>
        <Lineup />
        <p className="promise">
          <a className="link" href={routeHash({ screen: "settings", part: "tools" })}>
            Open AI tools
          </a>{" "}
          to switch them on and off, to choose a model or to add a tool. You sign in inside each
          company&apos;s own tool: this app never asks for a password or a key.
        </p>
        <footer className="start-go">
          <Button look="main" off={!open} aria-describedby="gate" onClick={() => go({ screen: "home" })}>
            Choose what to build
          </Button>
          <Button off={state.connections === null} onClick={() => setIsConnecting(true)}>
            Connect your AI
          </Button>
          <p id="gate" className={isYours ? "gate gate-yours" : "gate"} role="status">
            {text}
          </p>
          <div className="start-again">
            <LookAgain />
          </div>
        </footer>
      </main>
      {isConnecting && state.connections ? (
        <ConnectDialog view={state.connections} onClose={closeConnect} />
      ) : null}
    </div>
  );
}
