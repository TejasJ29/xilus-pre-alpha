// Which screen is shown, and what lies over all of them: a lost connection and short notices.
import { useEffect, useState } from "react";
import { OLD_LINK_TEXT, tokenFromHash } from "../token.ts";
import { StudioContext, useStudio } from "./context.ts";
import { parseRoute, routeHash, type Route } from "./lib/route.ts";
import { readTab, writeTab } from "./lib/saved.ts";
import { Home } from "./screens/Home.tsx";
import { Room } from "./screens/Room.tsx";
import { Settings } from "./screens/Settings.tsx";
import { Start } from "./screens/Start.tsx";
import { TalkRoom } from "./screens/TalkRoom.tsx";
import type { Studio } from "./studio.ts";
import { Bar, LostLine } from "./ui/Bar.tsx";
import { Button } from "./ui/controls.tsx";
import { Figure } from "./ui/Figure.tsx";

export function Message({ title, text }: { title: string; text: string }) {
  return (
    <main className="message" id="main" tabIndex={-1}>
      <Figure name="lead" size={8} look="dim" />
      <h1 className="headline">{title}</h1>
      <p className="lead-text">{text}</p>
    </main>
  );
}

function Notices() {
  const { studio, state } = useStudio();
  return (
    <div className="notices" role="region" aria-label="Notices" aria-live="polite">
      {state.notices.map(({ id, text, tone }) => (
        <div key={id} className={`notice notice-${tone}`}>
          <p>{text}</p>
          <Button
            look="quiet"
            icon="close"
            isIconOnly
            aria-label="Close"
            onClick={() => studio.dismiss(id)}
          />
        </div>
      ))}
    </div>
  );
}

const PASSED = "studio-passed";

// The start window comes first on every new start of the app: each one has its own token.
function firstRoute(token: string): Route {
  if (readTab(PASSED) !== token) return { screen: "start" };
  return parseRoute(location.hash) ?? { screen: "home" };
}

function useRoute(token: string): Route {
  const [route, setRoute] = useState(() => firstRoute(token));
  useEffect(() => {
    history.replaceState(null, "", routeHash(firstRoute(token)));
    const onHash = () => {
      // The link of a restarted app was opened in this tab.
      if (tokenFromHash(location.hash) !== null) return location.reload();
      const next = parseRoute(location.hash);
      if (next === null) return;
      if (next.screen !== "start") writeTab(PASSED, token);
      setRoute(next);
      window.scrollTo(0, 0);
      document.getElementById("main")?.focus({ preventScroll: true });
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [token]);
  return route;
}

function Screen({ token }: { token: string }) {
  const { state } = useStudio();
  const route = useRoute(token);
  if (state.connection === "rejected") {
    return (
      <div className="page">
        <Bar />
        <Message title="Old link" text={OLD_LINK_TEXT} />
      </div>
    );
  }
  switch (route.screen) {
    case "home":
      return <Home />;
    // The key makes another chat a new room: nothing of the last one stays behind.
    case "chat":
    case "run":
      return <Room key={route.id} kind={route.screen} id={route.id} />;
    case "talk":
      return <TalkRoom key={route.id} id={route.id} />;
    case "settings":
      return <Settings part={route.part} />;
    default:
      return <Start />;
  }
}

export function App({ studio, token }: { studio: Studio; token: string }) {
  return (
    <StudioContext value={studio}>
      <LostLine />
      <Screen token={token} />
      <Notices />
    </StudioContext>
  );
}
