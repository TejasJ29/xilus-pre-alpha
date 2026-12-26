// Gives every part of the page the one Studio, and the way to go to another screen.
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { Reply } from "../tessera/api.ts";
import { replyWarning } from "../tessera/page-logic.ts";
import { routeHash, type Route } from "./lib/route.ts";
import { useStudioState, type State, type Studio } from "./studio.ts";

export const StudioContext = createContext<Studio | null>(null);

export function useStudio(): { studio: Studio; state: State } {
  const studio = useContext(StudioContext);
  if (studio === null) throw new Error("StudioContext is missing");
  return { studio, state: useStudioState(studio) };
}

export const go = (route: Route) => {
  location.hash = routeHash(route);
};

// If the part of the page that asked is still shown when the answer comes.
export function useIsHere() {
  const isHere = useRef(true);
  useEffect(() => {
    isHere.current = true;
    return () => void (isHere.current = false);
  }, []);
  return isHere;
}

// What is typed in a window. It is kept when the window is closed by mistake, until it is sent or taken
// back. Null: nothing was begun.
export function useDraft(key: string): [string | null, (text: string | null) => void] {
  const { drafts } = useStudio().studio;
  const [text, setText] = useState(() => drafts.get(key) ?? null);
  function write(next: string | null) {
    if (next === null || next === "") drafts.delete(key);
    else drafts.set(key, next);
    setText(next);
  }
  return [text, write];
}

// A press that asks the server for something. `problem` is shown beside the button; if that place is gone by
// the time the answer comes, it is shown as a notice, so a refusal is never lost.
export function useAct(key: string) {
  const { studio, state } = useStudio();
  const [problem, setProblem] = useState<string | null>(null);
  const isHere = useIsHere();

  const run = useCallback(
    async (work: (studio: Studio) => Promise<Reply>): Promise<{ data: unknown } | null> => {
      setProblem(null);
      const done = await studio.act(key, () => work(studio));
      if (done === null) return null;
      if (!done.ok) {
        if (isHere.current) setProblem(done.error);
        else studio.notify(`That did not work: ${done.error}`);
        return null;
      }
      const warning = replyWarning(done.data);
      if (warning !== null) studio.notify(warning, "plain");
      return { data: done.data };
    },
    [studio, key, isHere],
  );
  return { run, problem, setProblem, isBusy: state.busy.has(key) };
}
