// Home: say what you want, see who will do it, and find what you started before.
import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import { MAX_CHAT_TEXT } from "../../tessera/chat.ts";
import {
  activeMembers,
  createTeam,
  teamResult,
  type Team,
  type TemplateInfo,
} from "../../tessera/team/team.ts";
import { go, useAct, useStudio } from "../context.ts";
import { gate, sentence } from "../lib/connections.ts";
import { routeHash } from "../lib/route.ts";
import { readTab, writeTab } from "../lib/saved.ts";
import { wordsFor } from "../lib/templates.ts";
import { workList, type WorkItem } from "../lib/worklist.ts";
import { AllowanceLink, Bar, SettingsLink } from "../ui/Bar.tsx";
import { Button, Problem } from "../ui/controls.tsx";
import { AssemblingFigure } from "../ui/Figure.tsx";
import { TextBox } from "../ui/TextBox.tsx";
import { useNarrow } from "../ui/useNarrow.ts";
import { memberSprite, TeamDialog } from "./TeamDialog.tsx";

const DRAFT = "studio-draft";
const TEMPLATE = "studio-template";
const SHOWN = 6;

export function WorkLink({ item }: { item: WorkItem }) {
  return (
    <a className={`work-link mood-${item.mood}`} href={routeHash(item.route)}>
      <span className="work-link-title">{item.title}</span>
      <span className="work-link-text">{item.text}</span>
      <span className="note">{item.when}</span>
    </a>
  );
}

function YourWork() {
  const { state } = useStudio();
  const items = workList(state.chats, state.runs, state.talks).filter(({ isArchived }) => !isArchived);
  return (
    <section className="your-work" aria-labelledby="your-work">
      <h2 id="your-work" className="section-title">
        Your work
      </h2>
      {state.listProblem ? (
        <Problem>{`Your work could not be loaded. ${sentence(state.listProblem)}`}</Problem>
      ) : !state.isListLoaded ? (
        <p className="note" role="status">
          Loading
        </p>
      ) : items.length === 0 ? (
        <p className="empty">
          Nothing yet. What you start here shows up in this list, with what it needs from you.
        </p>
      ) : (
        <ul>
          {items.slice(0, SHOWN).map((item) => (
            <li key={item.key}>
              <WorkLink item={item} />
            </li>
          ))}
        </ul>
      )}
      {items.length > SHOWN ? (
        <a className="link" href={routeHash({ screen: "settings", part: "history" })}>
          All {items.length}
        </a>
      ) : null}
    </section>
  );
}

function Templates({
  all,
  chosen,
  onChoose,
}: {
  all: TemplateInfo[];
  chosen: string;
  onChoose: (id: string) => void;
}) {
  // One stop for the Tab key; the arrows move the choice, as in any group of radio buttons.
  function move(event: KeyboardEvent<HTMLDivElement>) {
    const step = ["ArrowRight", "ArrowDown"].includes(event.key)
      ? 1
      : ["ArrowLeft", "ArrowUp"].includes(event.key)
        ? -1
        : 0;
    if (step === 0) return;
    event.preventDefault();
    const at = all.findIndex(({ id }) => id === chosen);
    const next = all.at((at + step) % all.length);
    if (!next) return;
    onChoose(next.id);
    event.currentTarget.querySelector<HTMLElement>(`[data-id="${CSS.escape(next.id)}"]`)?.focus();
  }
  return (
    <div className="templates" role="radiogroup" aria-label="What kind of work" onKeyDown={move}>
      {all.map((template) => (
        <button
          key={template.id}
          type="button"
          role="radio"
          aria-checked={template.id === chosen}
          tabIndex={template.id === chosen ? 0 : -1}
          data-id={template.id}
          className="template"
          onClick={() => onChoose(template.id)}
        >
          {wordsFor(template).name}
        </button>
      ))}
    </div>
  );
}

function Composer({ templates }: { templates: TemplateInfo[] }) {
  const { state } = useStudio();
  const [text, setText] = useState(() => readTab(DRAFT) ?? "");
  const [templateId, setTemplateId] = useState(() => readTab(TEMPLATE) ?? templates[0]?.id ?? "");
  // The team of each template as the user shaped it, so trying another one loses nothing.
  const [teams, setTeams] = useState<ReadonlyMap<string, Team>>(new Map());
  const [isTeamOpen, setIsTeamOpen] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const isNarrow = useNarrow();
  const { run, problem, setProblem, isBusy } = useAct("new-work");

  const template = templates.find(({ id }) => id === templateId) ?? templates[0];
  const isTalk = template?.kind === "chat";
  const fresh = useMemo(() => (template ? createTeam(template) : null), [template]);
  if (template === undefined || fresh === null)
    return <p className="empty">The app has no templates to offer.</p>;
  const words = wordsFor(template);
  const team = teams.get(template.id) ?? fresh;
  const members = activeMembers(team);
  const who = state.connections ? gate(state.connections) : { open: true, text: "" };

  const write = (value: string) => {
    setText(value);
    writeTab(DRAFT, value);
  };
  const choose = (id: string) => {
    setTemplateId(id);
    writeTab(TEMPLATE, id);
    setProblem(null);
  };
  async function send() {
    const wish = text.trim();
    if (!who.open) return;
    if (wish === "") {
      setProblem("Write what you want first.");
      return box.current?.focus();
    }
    const { template: id, ...rest } = teamResult(team);
    const done = await run(({ api }) =>
      isTalk
        ? api.send("POST", "/api/chats", { text: wish })
        : api.send("POST", "/api/lead-chats", { text: wish, template: id, team: rest }),
    );
    const { chatId } = (done?.data ?? {}) as { chatId?: string };
    if (chatId === undefined) return;
    writeTab(DRAFT, "");
    go({ screen: isTalk ? "talk" : "chat", id: chatId });
  }

  return (
    <>
      <Templates all={templates} chosen={template.id} onChoose={choose} />
      <div className="crew" aria-hidden="true">
        {(isTalk ? [] : members).map((member) => (
          <AssemblingFigure
            key={`${template.id}-${member.key}`}
            name={memberSprite(member)}
            size={isNarrow ? 5 : 7}
            look="lit"
          />
        ))}
        {isTalk ? <AssemblingFigure key="talk" name="lead" size={isNarrow ? 5 : 7} look="lit" /> : null}
      </div>
      <div className="composer cut">
        <label className="sr-only" htmlFor="wish">
          {isTalk ? "What do you want to talk about?" : "What do you want to build?"}
        </label>
        <TextBox
          id="wish"
          boxRef={box}
          rows={4}
          value={text}
          maxLength={MAX_CHAT_TEXT}
          sendsOn="ctrl-enter"
          placeholder={
            isTalk ? words.hint : `For example: ${words.hint.charAt(0).toLowerCase()}${words.hint.slice(1)}`
          }
          onText={write}
          onSend={() => void send()}
        />
        <div className="composer-foot">
          {isTalk ? (
            <p className="note">One AI that only talks. It cannot see your project.</p>
          ) : (
            <p className="note">
              {members.map(({ name }) => name).join(", ")}
              {team.autoAgents ? ", and up to 3 more that the Lead picks" : ""}.{" "}
              <button type="button" className="link" onClick={() => setIsTeamOpen(true)}>
                Change the team
              </button>
            </p>
          )}
          <Button look="main" isBusy={isBusy} off={!who.open} onClick={() => void send()}>
            {isTalk ? "Start talking" : "Talk to the Lead"}
          </Button>
        </div>
      </div>
      <Problem>{problem}</Problem>
      {who.open ? null : (
        <p className="blocked-line">
          {who.text}{" "}
          <a className="link" href={routeHash({ screen: "settings", part: "tools" })}>
            Open AI tools
          </a>
        </p>
      )}
      {words.examples.length > 0 ? (
        <div className="examples">
          <h2 className="note">Or start from one of these</h2>
          <ul>
            {words.examples.map((example) => (
              <li key={example}>
                <button
                  type="button"
                  className="example"
                  onClick={() => {
                    write(example);
                    box.current?.focus();
                  }}
                >
                  {example}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {isTeamOpen ? (
        <TeamDialog
          team={team}
          onChange={(next) => setTeams(new Map(teams).set(template.id, next))}
          onClose={() => setIsTeamOpen(false)}
        />
      ) : null}
    </>
  );
}

export function Home() {
  const { state } = useStudio();
  return (
    <div className="page">
      <Bar
        end={
          <>
            <AllowanceLink />
            <SettingsLink />
          </>
        }
      />
      <main id="main" tabIndex={-1} className="home">
        <div className="home-new">
          <h1 className="headline headline-big">What should we build?</h1>
          <p className="lead-text">
            Say it in your own words. The Lead asks what it needs to know, and nothing starts before you say
            so.
          </p>
          {state.templates ? (
            <Composer templates={state.templates} />
          ) : (
            <p className="note home-loading" role="status">
              {state.connection === "reconnecting" ? "The app does not answer." : "Loading"}
            </p>
          )}
        </div>
        <YourWork />
      </main>
    </div>
  );
}
