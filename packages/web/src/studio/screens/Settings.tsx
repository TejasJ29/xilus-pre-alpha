// Settings and history: the AI tools, the allowance, everything that was started, and how this page behaves.
import { useState } from "react";
import { useStudio } from "../context.ts";
import { sentence } from "../lib/connections.ts";
import { routeHash, type SettingsPart } from "../lib/route.ts";
import { writeSaved } from "../lib/saved.ts";
import { workList } from "../lib/worklist.ts";
import { ApprovalSwitch } from "../ui/Approval.tsx";
import { Bar, TesseraLink } from "../ui/Bar.tsx";
import { isCalmChosen, isCalmFromSystem, setCalm, useCalm } from "../ui/calm.ts";
import { Button, Problem, Switch } from "../ui/controls.tsx";
import { AgentsPart } from "./AgentsPart.tsx";
import { AllowancePart } from "./AllowancePart.tsx";
import { WorkLink } from "./Home.tsx";
import { ToolsPart } from "./ToolsPart.tsx";

const PARTS: [SettingsPart, string][] = [
  ["tools", "AI tools"],
  ["agents", "Agents at work"],
  ["approval", "Approvals"],
  ["allowance", "Allowance"],
  ["history", "History"],
  ["page", "This page"],
];

function ApprovalPart() {
  const { state } = useStudio();
  return state.approvalMode === null ? (
    <p className="settings-intro">Every finished step waits for your yes in this version of the app.</p>
  ) : (
    <div className="page-part">
      <ApprovalSwitch />
      <div>
        <h2>With both</h2>
        <ul className="tiles-list approval-rules">
          <li>Your project&apos;s own checks and a second agent, the reviewer, look at every step first.</li>
          <li>When a step changes the checks themselves, or cannot be shown whole, you always decide.</li>
          <li>You can change this at any time, also while agents work. It counts for all your work.</li>
        </ul>
      </div>
    </div>
  );
}

function HistoryPart() {
  const { state } = useStudio();
  const [search, setSearch] = useState("");
  const all = workList(state.chats, state.runs, state.talks);
  const wanted = search.trim().toLowerCase();
  const items = all.filter(({ title }) => title.toLowerCase().includes(wanted));
  if (state.listProblem)
    return <Problem>{`Your work could not be loaded. ${sentence(state.listProblem)}`}</Problem>;
  if (!state.isListLoaded) {
    return (
      <p className="note" role="status">
        Loading
      </p>
    );
  }
  if (all.length === 0) {
    return (
      <p className="empty">
        Nothing yet.{" "}
        <a className="link" href={routeHash({ screen: "home" })}>
          Start something on Home
        </a>
        , and it stays in this list.
      </p>
    );
  }
  return (
    <div className="history">
      <label className="history-search">
        Search
        <input
          className="field"
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      </label>
      <p className="note" role="status">
        {items.length === 0
          ? `Nothing with “${search.trim()}” in its name.`
          : `${items.length} of ${all.length}`}
      </p>
      <ul className="history-list">
        {items.map((item) => (
          <li key={item.key}>
            <WorkLink item={item} />
          </li>
        ))}
      </ul>
    </div>
  );
}

function PagePart() {
  const isCalm = useCalm();
  const [isReset, setIsReset] = useState(false);
  const isFromSystem = isCalmFromSystem();
  return (
    <div className="page-part">
      <Switch
        label="Less motion"
        note={
          isFromSystem ? "Your computer asks for it already, so it stays on." : "The figures stand still."
        }
        isOn={isCalm || isCalmChosen()}
        isBusy={isFromSystem}
        onChange={setCalm}
      />
      <div>
        <h2>Sizes of the chat and the preview</h2>
        <p className="note">Kept in this browser only.</p>
        <div className="buttons">
          <Button
            onClick={() => {
              writeSaved("studio-layout", "null");
              setIsReset(true);
            }}
          >
            Back to the first sizes
          </Button>
          <p role="status">{isReset ? "Done." : ""}</p>
        </div>
      </div>
      <div>
        <h2>The other page: Tessera</h2>
        <p className="note">
          It shows the same work, as a canvas with cards. Both can be used, also at the same time.
        </p>
        <TesseraLink className="link">Open Tessera</TesseraLink>
      </div>
    </div>
  );
}

export function Settings({ part }: { part: SettingsPart }) {
  const { state } = useStudio();
  const title = PARTS.find(([id]) => id === part)?.[1];
  return (
    <div className="page settings">
      <Bar
        end={
          <a className="bar-link" href={routeHash({ screen: "home" })}>
            Home
          </a>
        }
      >
        {state.project ? <span className="bar-project">{state.project}</span> : null}
      </Bar>
      <main id="main" tabIndex={-1}>
        <nav className="templates" aria-label="Settings">
          {PARTS.map(([id, name]) => (
            <a
              key={id}
              className="template"
              aria-current={id === part ? "page" : undefined}
              href={routeHash({ screen: "settings", part: id })}
            >
              {name}
            </a>
          ))}
        </nav>
        <h1 className="headline settings-title">{title}</h1>
        {part === "tools" ? <ToolsPart /> : null}
        {part === "agents" ? <AgentsPart /> : null}
        {part === "approval" ? <ApprovalPart /> : null}
        {part === "allowance" ? <AllowancePart /> : null}
        {part === "history" ? <HistoryPart /> : null}
        {part === "page" ? <PagePart /> : null}
      </main>
    </div>
  );
}
