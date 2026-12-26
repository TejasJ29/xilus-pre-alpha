// How much of the Claude allowance is used, at what point the agents stop, and what they used it for.
import { useEffect, useState } from "react";
import {
  draftOf,
  limitsFrom,
  OFF_MEANS,
  percentOf,
  STOPS_NOW,
  stopsNow,
  WINDOW_NAMES,
  type Allowance,
  type LimitDraft,
  type WindowName,
} from "../../tessera/allowance.ts";
import { allowanceNote } from "../../tessera/runs.ts";
import { useAct, useStudio } from "../context.ts";
import { sentence } from "../lib/connections.ts";
import { listWords } from "../lib/words.ts";
import { startsAnew, usageRows, type Usage } from "../lib/usage.ts";
import { Ask } from "../ui/Ask.tsx";
import { Button, Problem, Switch } from "../ui/controls.tsx";

const TILES = 50;
const TITLES: Record<WindowName, string> = { five_hour: "Every 5 hours", seven_day: "Every week" };

// Fifty tiles, one for each two percent, and a mark where the agents stop.
function BigMeter({ percent, limit }: { percent: number; limit: number | null }) {
  const full = Math.round((Math.min(100, percent) / 100) * TILES);
  return (
    <div className="big-meter" aria-hidden="true">
      <span className="big-meter-full" style={{ width: `${(full / TILES) * 100}%` }} />
      {limit === null ? null : <span className="big-meter-limit" style={{ left: `${limit}%` }} />}
    </div>
  );
}

function Limits({ allowance }: { allowance: Allowance }) {
  const { studio } = useStudio();
  const [draft, setDraft] = useState<LimitDraft>(() => draftOf(allowance.limits));
  const [isAsking, setIsAsking] = useState(false);
  const [said, setSaid] = useState("");
  const { run, problem, setProblem, isBusy } = useAct("limits");
  const now = JSON.stringify(allowance.limits);
  // Changed somewhere else, or just saved.
  useEffect(() => setDraft(draftOf(JSON.parse(now) as Allowance["limits"])), [now]);
  const isChanged = JSON.stringify(draft) !== JSON.stringify(draftOf(allowance.limits));

  const change = (window: WindowName, field: Partial<LimitDraft[WindowName]>) => {
    setDraft({ ...draft, [window]: { ...draft[window], ...field } });
    setProblem(null);
    setSaid("");
  };
  async function save(isSure: boolean) {
    const read = limitsFrom(draft);
    if (!read.ok) return setProblem(read.problem);
    const stops = stopsNow(allowance, read.limits);
    if (stops && !isSure) return setIsAsking(true);
    const done = await run(({ api }) => api.send("PUT", "/api/allowance/limits", read.limits));
    if (done === null) return;
    setIsAsking(false);
    const saved = studio.read().allowance;
    setSaid(
      stops && saved?.pause === null
        ? "Saved. Nothing is paused: you may have pressed Go on anyway, which counts until the allowance starts anew."
        : "Saved.",
    );
  }
  return (
    <form
      className="limits"
      onSubmit={(event) => {
        event.preventDefault();
        void save(false);
      }}
    >
      {WINDOW_NAMES.map(([window]) => {
        const percent = percentOf(allowance, window);
        const anew = startsAnew(allowance, window);
        const { text, off } = draft[window];
        return (
          <section key={window} className="limit" aria-label={TITLES[window]}>
            <div className="limit-head">
              <h2 className="section-title">{TITLES[window]}</h2>
              <p>{percent === null ? "Not known yet" : `${Math.floor(percent)}% used`}</p>
            </div>
            <BigMeter percent={percent ?? 0} limit={allowance.limits[window]} />
            {anew ? <p className="note">Starts anew {anew}.</p> : null}
            <div className="limit-choice">
              <Switch
                label="Stop my agents before it is used up"
                note={off ? OFF_MEANS : undefined}
                isOn={!off}
                onChange={(on) => change(window, { off: !on, text: on && text === "" ? "90" : text })}
              />
              {off ? null : (
                <label className="limit-number">
                  Stop at
                  <input
                    className="field"
                    inputMode="numeric"
                    maxLength={3}
                    value={text}
                    aria-label={`Stop at this percentage of the allowance, ${TITLES[window].toLowerCase()}`}
                    onChange={(event) => change(window, { text: event.target.value })}
                  />
                  %
                </label>
              )}
            </div>
          </section>
        );
      })}
      {isAsking ? null : <Problem>{problem}</Problem>}
      <div className="buttons">
        <Button look="main" off={!isChanged} isBusy={isBusy} onClick={() => void save(false)}>
          Save the limits
        </Button>
        <p role="status">{said}</p>
      </div>
      {isAsking ? (
        <Ask
          title="Stop the agents now?"
          text={`You have already used more than this. ${STOPS_NOW}`}
          yes="Save and stop them"
          no="Back"
          isBusy={isBusy}
          problem={problem}
          onYes={() => void save(true)}
          onClose={() => setIsAsking(false)}
        />
      ) : null}
    </form>
  );
}

const DAYS: [number, string][] = [
  [1, "Last 24 hours"],
  [7, "Last 7 days"],
  [30, "Last 30 days"],
];

function UsageTable() {
  const { studio, state } = useStudio();
  const [days, setDays] = useState(1);
  const [usage, setUsage] = useState<Usage | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [times, setTimes] = useState(0);
  // Read again when an agent has finished something, which the list of work also shows.
  const { runs } = state;
  useEffect(() => {
    let isOver = false;
    void studio.api.get(`/api/usage?days=${days}`).then((reply) => {
      if (isOver) return;
      setProblem(reply.ok ? null : reply.error);
      if (reply.ok) setUsage(reply.data as Usage);
    });
    return () => void (isOver = true);
  }, [studio, days, runs, times]);
  const table = usage && usageRows(usage);
  return (
    <section className="usage" aria-labelledby="usage-title">
      <h2 id="usage-title" className="section-title">
        What the agents used
      </h2>
      <div className="usage-days" role="group" aria-label="How far back">
        {DAYS.map(([value, name]) => (
          <button
            key={value}
            type="button"
            className="template"
            aria-pressed={days === value}
            onClick={() => {
              setDays(value);
              setUsage(null);
            }}
          >
            {name}
          </button>
        ))}
      </div>
      {problem !== null ? (
        <>
          <Problem>{`This could not be loaded. ${sentence(problem)}`}</Problem>
          <Button onClick={() => setTimes(times + 1)}>Load it again</Button>
        </>
      ) : usage === null ? (
        <p className="note" role="status">
          Loading
        </p>
      ) : table === null ? (
        <p className="empty">No agent has worked in this time.</p>
      ) : (
        <>
          <div className="usage-scroll">
            <table>
              <thead>
                <tr>
                  <th scope="col">Agent</th>
                  <th scope="col">Runs</th>
                  <th scope="col">Tokens read</th>
                  <th scope="col">Tokens written</th>
                  <th scope="col">Worth</th>
                </tr>
              </thead>
              <tbody>
                {[...table.rows, table.total].map((row, index) => (
                  <tr key={index} className={index === table.rows.length ? "usage-total" : ""}>
                    <th scope="row">{row.name}</th>
                    <td>{row.runs}</td>
                    <td>{row.read}</td>
                    <td>{row.written}</td>
                    <td>{row.cost}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="note">
            Tokens are pieces of words. The worth is what this would cost at Claude&apos;s prices for
            programs. With a subscription you do not pay it on top; it only counts towards the allowance
            above.
            {table.others.length > 0
              ? ` What ${listWords(table.others)} used does not count towards it: the worth is what that tool said, and you pay it through your own account there.`
              : ""}
            {table.unknown > 0
              ? ` ${table.unknown} ${table.unknown === 1 ? "run" : "runs"} did not say what they used.`
              : ""}
          </p>
        </>
      )}
    </section>
  );
}

export function AllowancePart() {
  const { state } = useStudio();
  const { allowance } = state;
  return (
    <>
      {allowance === null ? (
        <p className="note" role="status">
          {state.connection === "reconnecting" ? "The app does not answer." : "Loading"}
        </p>
      ) : (
        <>
          <p className="settings-intro">
            Claude gives your subscription an allowance. Everything you do with Claude uses it, also outside
            this app. {allowanceNote(allowance.windows)}
          </p>
          <Limits allowance={allowance} />
        </>
      )}
      <UsageTable />
    </>
  );
}
