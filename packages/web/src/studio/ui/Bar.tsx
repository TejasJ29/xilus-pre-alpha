// The one line at the top of every screen: where you are, whether the app is there, and the way elsewhere.
import type { ReactNode } from "react";
import { agentsText, slotsText } from "../../tessera/agents-at-once.ts";
import { percentOf } from "../../tessera/allowance.ts";
import { routeHash } from "../lib/route.ts";
import { useStudio } from "../context.ts";
import { openOtherPage, TESSERA } from "../../other-page.ts";
import { PauseLine } from "./Pause.tsx";

// The name of the app, laid from tiles: a T of light and violet ones.
export function Mark() {
  return (
    <svg width="20" height="20" viewBox="0 0 5 5" shapeRendering="crispEdges" aria-hidden="true">
      <path className="tile-b" d="M0 0h1v1h-1zM1 0h1v1h-1zM3 0h1v1h-1zM2 2h1v1h-1zM2 4h1v1h-1z" />
      <path className="tile-v" d="M2 0h1v1h-1zM4 0h1v1h-1zM2 1h1v1h-1zM2 3h1v1h-1z" />
      <path className="tile-s" d="M0 1h1v1h-1zM4 1h1v1h-1z" />
    </svg>
  );
}

// The other page of this app. It shows the same work.
export function TesseraLink({ className, children }: { className: string; children: ReactNode }) {
  return (
    <a
      className={className}
      href={TESSERA}
      title="The other page of this app. It shows the same work."
      onClick={(event) => openOtherPage(event.nativeEvent, TESSERA)}
      onAuxClick={(event) => openOtherPage(event.nativeEvent, TESSERA)}
    >
      {children}
    </a>
  );
}

export function Bar({ children, end }: { children?: ReactNode; end?: ReactNode }) {
  const { state } = useStudio();
  return (
    <>
      <header className="bar">
        <a className="bar-home" href={routeHash({ screen: "home" })} aria-label="Studio, home">
          <Mark />
          <span className="bar-name">Studio</span>
        </a>
        <div className="bar-middle">
          {children ?? (state.project ? <span className="bar-project">{state.project}</span> : null)}
        </div>
        <div className="bar-end">
          {end ? <AgentsLink /> : null}
          {end}
          <TesseraLink className="bar-link bar-other">Tessera</TesseraLink>
        </div>
      </header>
      <PauseLine />
    </>
  );
}

// Across the whole page while the app does not answer, because then nothing on the screen can be trusted.
export function LostLine() {
  const { state } = useStudio();
  if (state.connection !== "reconnecting") return null;
  return (
    <p className="lost" role="status">
      No answer from the app on this computer. This page keeps trying. What you see may be old.
    </p>
  );
}

const TILES = 10;

// Ten tiles, one for each tenth that is used.
export function Meter({ percent }: { percent: number }) {
  const full = Math.min(TILES, Math.ceil(percent / TILES));
  return (
    <span className="meter" aria-hidden="true">
      {Array.from({ length: TILES }, (_, i) => (
        <i key={i} className={i < full ? "is-full" : ""} />
      ))}
    </span>
  );
}

// "2/4": agents that really work, and how many can at the same time.
function AgentsLink() {
  const { state } = useStudio();
  const view = state.agentsAtOnce;
  if (view === null) return null;
  return (
    <a
      className="bar-link bar-agents"
      href={routeHash({ screen: "settings", part: "agents" })}
      title={agentsText(view, Boolean(state.allowance?.pause))}
    >
      <span aria-hidden="true">
        {slotsText(view)} agents<span className="bar-agents-word"> at work</span>
      </span>
      <span className="sr-only">
        {view.working} of {view.now} agents at work
      </span>
    </a>
  );
}

export function AllowanceLink() {
  const { state } = useStudio();
  const { allowance } = state;
  if (allowance === null) return null;
  const percent = percentOf(allowance, "five_hour");
  const isPaused = allowance.pause !== null;
  if (percent === null && !isPaused) return null;
  return (
    <a
      className={`bar-link bar-allowance${isPaused ? " tone-you" : ""}`}
      href={routeHash({ screen: "settings", part: "allowance" })}
    >
      <span className="bar-allowance-word">{isPaused ? "Agents paused" : "Claude allowance"}</span>
      {percent === null ? null : (
        <>
          <Meter percent={percent} />
          <span>{Math.floor(percent)}% used</span>
        </>
      )}
    </a>
  );
}

export function SettingsLink() {
  return (
    <a className="bar-link" href={routeHash({ screen: "settings", part: "tools" })}>
      Settings
    </a>
  );
}
