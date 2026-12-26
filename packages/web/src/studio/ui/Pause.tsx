// The line under the top bar while the agents are paused, or while work waits for the user's Continue.
import { useState } from "react";
import { barOf, continueSummary, GO_ON_QUESTION, waitingWork } from "../../tessera/allowance.ts";
import { useAct, useStudio } from "../context.ts";
import { plainReason } from "../lib/connections.ts";
import { Ask } from "./Ask.tsx";
import { Button, Problem } from "./controls.tsx";

export function PauseLine() {
  const { studio, state } = useStudio();
  const [isAsking, setIsAsking] = useState(false);
  const { run, problem, isBusy } = useAct("allowance");
  const bar = barOf(state.allowance, waitingWork(state.runs));
  if (bar === null) return null;

  async function goOnWorking() {
    const done = await run(({ api }) => api.send("POST", "/api/continue"));
    if (done === null) return;
    const { text, cannot } = continueSummary(done.data, studio.read().runs);
    studio.notify(text, "plain");
    for (const { name, reason } of cannot) studio.notify(`${name} cannot go on: ${plainReason(reason)}`);
  }
  return (
    <div className="pause-line">
      <p>{bar.text}</p>
      {bar.kind === "paused" ? (
        <Button look="quiet" onClick={() => setIsAsking(true)}>
          Go on anyway
        </Button>
      ) : (
        <Button isBusy={isBusy} onClick={() => void goOnWorking()}>
          Continue
        </Button>
      )}
      <Problem>{problem}</Problem>
      {isAsking ? (
        <Ask
          title="Go on anyway?"
          text={GO_ON_QUESTION}
          yes="Go on anyway"
          no="Stay paused"
          isBusy={isBusy}
          problem={problem}
          onYes={async () => {
            if (await run(({ api }) => api.send("POST", "/api/allowance/ignore"))) setIsAsking(false);
          }}
          onClose={() => setIsAsking(false)}
        />
      ) : null}
    </div>
  );
}
