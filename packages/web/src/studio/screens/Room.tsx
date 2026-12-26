// The room of one piece of work: the chat with the Lead, the work, and the preview beside it.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { chatItems, currentPlanId, type ChatButton, type PlanCard } from "../../tessera/chat.ts";
import type { Reply } from "../../tessera/api.ts";
import { replyWarning } from "../../tessera/page-logic.ts";
import { go, useAct, useStudio } from "../context.ts";
import { chatLabel, chatWords } from "../lib/connections.ts";
import {
  dividerRange,
  FIRST_LAYOUT,
  firstFloat,
  keepInside,
  moveDivider,
  readLayout,
  widthsFor,
  type Layout,
  type Rect,
  type Side,
} from "../lib/layout.ts";
import { noPreviewText, previewFrom, previewVersion, type Preview } from "../lib/preview.ts";
import { isWaiting, isWindow, QUESTIONS, requestFor, sendFix, startPlan } from "../lib/requests.ts";
import { readSaved, writeSaved } from "../lib/saved.ts";
import { stateKey, workState } from "../lib/work.ts";
import { AllowanceLink, Bar, SettingsLink } from "../ui/Bar.tsx";
import { Button, Icon, Problem } from "../ui/controls.tsx";
import { Conversation } from "../ui/Conversation.tsx";
import { Divider, Pane } from "../ui/Pane.tsx";
import { PreviewView } from "../ui/PreviewView.tsx";
import { useNarrow } from "../ui/useNarrow.ts";
import { WorkWindow, type OpenWindow } from "./windows.tsx";
import { actKey, NoWork, Work, type Problems, type Said } from "./Work.tsx";

const LAYOUT = "studio-layout";
type Tab = "chat" | "work" | "preview";

const windowSize = () => ({ width: window.innerWidth, height: window.innerHeight });

function useLayout() {
  const [layout, setLayout] = useState<Layout>(() => readLayout(readSaved(LAYOUT)));
  const [size, setSize] = useState(windowSize);
  useEffect(() => {
    const onSize = () => setSize(windowSize());
    window.addEventListener("resize", onSize);
    return () => window.removeEventListener("resize", onSize);
  }, []);
  useEffect(() => writeSaved(LAYOUT, JSON.stringify(layout)), [layout]);
  return { layout, setLayout, size };
}

export function Room({ kind, id }: { kind: "chat" | "run"; id: string }) {
  const { studio, state } = useStudio();
  const isNarrow = useNarrow();
  const { layout, setLayout, size } = useLayout();
  const [tab, setTab] = useState<Tab>(kind === "chat" ? "chat" : "work");
  const [chosenPlan, setChosenPlan] = useState<string | null>(null);
  const [opened, setOpened] = useState<OpenWindow | null>(null);
  const openedRef = useRef(opened);
  useEffect(() => void (openedRef.current = opened), [opened]);
  const [top, setTop] = useState<Side>("chat");
  const [isPreviewOpen, setIsPreviewOpen] = useState(false);
  const [preview, setPreview] = useState<{ runId: string; times: number; value: Preview | null } | null>(
    null,
  );
  const [isPhone, setIsPhone] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const [saved, setSaved] = useState<{ planId: string; revision: number } | null>(null); // by hand
  const [asked, setAsked] = useState(0); // questions sent from a window: the chat then shows its end
  const message = useAct(`message ${id}`);
  const stopping = useAct(`stop ${id}`);

  useEffect(() => {
    studio.open({ kind, id });
    return () => studio.open(null);
  }, [studio, kind, id]);

  const { chat, runs } = state;
  const summary = state.chats.find((one) => one.id === id);
  const planIds = useMemo(() => {
    if (kind === "run") return [id];
    const fromTurns = chat?.turns.flatMap((turn) => turn.answer?.proposal?.planId ?? []) ?? [];
    return [...new Set([...(summary?.planIds ?? []), ...fromTurns])];
  }, [kind, id, chat, summary]);
  const planId =
    chosenPlan !== null && planIds.includes(chosenPlan) ? chosenPlan : currentPlanId(planIds, runs);
  const run = runs.find((one) => one.id === planId);
  const items = useMemo(() => (chat ? chatItems(chat, runs) : []), [chat, runs]);
  const lastTurn = chat?.turns.at(-1);
  const isAnswering = lastTurn?.state === "answering";

  // A new plan in the chat is the one to look at.
  const newest = planIds.at(-1);
  useEffect(() => setChosenPlan(null), [newest]);
  // An earlier plan that goes on because the newest failed stays on the screen, also when it has ended.
  const isEarlier = planId !== null && planId !== newest;
  useEffect(() => {
    if (isEarlier) setChosenPlan((chosen) => chosen ?? planId);
  }, [isEarlier, planId]);

  // ---- Buttons ------------------------------------------------------------------------------------

  // What the last press led to stays beside that work until the next press, or until the work moves on.
  type About = { runId: string; taskId: string | null; state: string };
  const [allSaid, setAllSaid] = useState<ReadonlyMap<string, Said & About>>(new Map());
  const problems: Problems = new Map(
    [...allSaid].filter(([, { runId, taskId, state: then }]) => {
      const now = runs.find((one) => one.id === runId);
      return stateKey(now, taskId) === then;
    }),
  );
  // One decision about one piece of work.
  async function perform(
    op: string,
    runId: string,
    taskId: string | null,
    work: () => Promise<Reply>,
  ): Promise<{ data: unknown } | null> {
    const key = actKey(runId, taskId);
    const say = (text: string, isWait: boolean) => {
      // The state of now: the answer came with the newest one.
      const now = studio.read().runs.find((one) => one.id === runId);
      setAllSaid((all) =>
        new Map(all).set(key, { op, text, isWait, runId, taskId, state: stateKey(now, taskId) }),
      );
    };
    setAllSaid((all) => new Map([...all].filter(([name]) => name !== key)));
    const done = await studio.act(key, work);
    if (done === null) return null;
    if (!done.ok) {
      say(done.error, false);
      return null;
    }
    const wait =
      taskId !== null && op !== "send-fix" && isWaiting(done.data) ? replyWarning(done.data) : null;
    if (wait !== null) {
      say(wait, true);
      return { data: null };
    }
    return { data: done.data };
  }
  const post = (path: string, body?: unknown) => studio.api.send("POST", path, body);
  const warn = (data: unknown) => {
    const warning = replyWarning(data);
    if (warning !== null) studio.notify(warning, "plain");
  };
  async function send(op: string, runId: string, taskId: string | null): Promise<boolean> {
    const about = runs.find((one) => one.id === runId);
    const done = await perform(op, runId, taskId, async () => {
      if (op === "send-fix") return sendFix(post, chat, about, taskId);
      if (op === "start" && about?.plan.status === "proposed") {
        return startPlan(post, about.plan);
      }
      const request = about ? requestFor(op, about, taskId) : null;
      return request
        ? post(request.path, request.body)
        : { ok: false, status: 409, error: "This is not possible any more. The screen shows how it is now." };
    });
    if (done !== null) warn(done.data);
    return done !== null;
  }
  function press(op: string, taskId: string | null, runId = run?.id) {
    if (runId === undefined) return;
    if (isWindow(op)) return setOpened({ name: op, op, taskId, runId });
    if (QUESTIONS.has(op)) return setOpened({ name: "ask", op, taskId, runId });
    void send(op, runId, taskId);
  }

  async function say(text: string): Promise<boolean> {
    return (
      (await message.run(({ api }) => api.send("POST", `/api/lead-chats/${id}/messages`, { text }))) !== null
    );
  }
  const fixPlan = lastTurn?.answer?.fix?.planId;
  function pressInChat({ op, taskId }: ChatButton) {
    switch (op) {
      case "resend":
        return void (lastTurn && say(lastTurn.text));
      case "send-fix":
        return fixPlan === undefined ? undefined : void send(op, fixPlan, taskId);
      case "retry-plan":
        return void message.run(({ api }) => api.send("POST", `/api/lead-chats/${id}/plan`));
      case "change":
        return box.current?.focus();
    }
  }

  // ---- Preview ------------------------------------------------------------------------------------

  const version = previewVersion(run);
  const shown = preview !== null && preview.runId === run?.id ? preview : null;
  async function openPreview() {
    if (isNarrow) setTab("preview");
    else setIsPreviewOpen(true);
    if (run === undefined || version === null || shown?.value?.status === "opening") return;
    const times = (preview?.times ?? 0) + 1;
    const take = (value: Preview) =>
      setPreview((now) => (now === null || now.times <= times ? { runId: run.id, times, value } : now));
    take({ status: "opening" });
    const reply = await studio.api.send("POST", `/api/plans/${run.id}/preview`);
    take(previewFrom(reply, version));
  }

  // ---- Sizes --------------------------------------------------------------------------------------

  const [roomWidth, setRoomWidth] = useState(windowSize().width);
  const row = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = row.current;
    if (!element) return;
    const watch = new ResizeObserver(() => setRoomWidth(element.clientWidth));
    watch.observe(element);
    return () => watch.disconnect();
  }, []);
  const hasChat = kind === "chat";
  // Work without a chat: the layout counts the chat as gone.
  const used: Layout = hasChat
    ? layout
    : { ...layout, floats: { ...layout.floats, chat: { left: 0, top: 0, width: 0, height: 0 } } };
  // While there is only talk, the chat is what the screen is for.
  const isOnlyTalk = hasChat && planIds.length === 0;
  const talkWidth = Math.max(layout.chat, Math.min(760, roomWidth * 0.55));
  const widths = widthsFor(isOnlyTalk ? { ...used, chat: talkWidth } : used, roomWidth, isPreviewOpen);
  const place = (side: Side) => {
    const rect = layout.floats[side];
    const setRect = (next: Rect | null) =>
      setLayout((now) => ({ ...now, floats: { ...now.floats, [side]: next } }));
    return {
      room: size,
      width: isNarrow ? null : widths[side],
      rect: isNarrow || rect === null ? null : keepInside(rect, size),
      canFloat: !isNarrow,
      isOnTop: top === side,
      onRect: setRect,
      onFloat: () => {
        setTop(side);
        setRect(firstFloat(side, size));
      },
      onDock: () => setRect(null),
      onTouch: () => setTop(side),
    };
  };
  const divider = (side: Side, label: string) =>
    isNarrow || used.floats[side] !== null || (side === "chat" && isOnlyTalk) ? null : (
      <Divider
        label={label}
        isMirrored={side === "preview"}
        range={dividerRange(used, side, roomWidth, isPreviewOpen)}
        onMove={(by) =>
          setLayout((now) => {
            const next = moveDivider(
              hasChat ? now : { ...now, floats: used.floats },
              side,
              by,
              roomWidth,
              isPreviewOpen,
            );
            return { ...next, floats: now.floats };
          })
        }
        onReset={() => setLayout((now) => ({ ...now, [side]: FIRST_LAYOUT[side] }))}
      />
    );

  // ---- Drawing ------------------------------------------------------------------------------------

  const title = summary?.title ?? run?.title ?? "";
  const nothing =
    state.openProblem ?? (kind === "run" && state.isListLoaded && !run ? "This work does not exist." : null);
  if (nothing !== null) {
    return (
      <div className="page">
        <Bar end={<SettingsLink />} />
        <main id="main" tabIndex={-1} className="message">
          <h1 className="headline">Not here</h1>
          <Problem>{nothing}</Problem>
          <Button onClick={() => go({ screen: "home" })}>Back to Home</Button>
        </main>
      </div>
    );
  }

  const planView = (card: PlanCard) => (
    <PlanInChat
      card={card}
      isShown={card.planId !== null && card.planId === run?.id}
      isNarrow={isNarrow}
      isBusy={message.isBusy}
      onButton={pressInChat}
      onLook={() => {
        setChosenPlan(card.planId);
        setTab("work");
      }}
    />
  );
  const noWork =
    kind === "run" || chat === null || planIds.length > 0
      ? "Loading"
      : "Nothing to build yet. When the Lead knows enough, its plan shows up here, and you decide if it starts.";
  const doing = run ? workState(run) : null;

  return (
    <div className="page room">
      <Bar
        end={
          <>
            {isNarrow ? null : (
              <button
                type="button"
                className="bar-link"
                aria-pressed={isPreviewOpen}
                onClick={() => setIsPreviewOpen(!isPreviewOpen)}
              >
                {isPreviewOpen ? "Hide preview" : "Preview"}
              </button>
            )}
            <AllowanceLink />
            <SettingsLink />
          </>
        }
      >
        <span className="bar-project" title={title}>
          {title}
        </span>
      </Bar>
      {isNarrow ? (
        <nav className="tabs" aria-label="Parts of this screen">
          {(hasChat ? (["chat", "work", "preview"] as const) : (["work", "preview"] as const)).map((name) => (
            <button key={name} type="button" aria-pressed={tab === name} onClick={() => setTab(name)}>
              {{ chat: "Chat", work: "Work", preview: "Preview" }[name]}
              {name === "work" && doing && (doing.mood === "you" || doing.mood === "problem") ? (
                <span className="tab-you">
                  <span className="sr-only"> (your turn)</span>
                </span>
              ) : null}
            </button>
          ))}
        </nav>
      ) : null}
      <main id="main" tabIndex={-1} className={`room-row${isPreviewOpen ? " has-preview" : ""}`} ref={row}>
        {hasChat ? (
          <>
            <div className="room-part" hidden={isNarrow && tab !== "chat"}>
              <Pane name="Chat" className="pane-chat" {...place("chat")}>
                {chat === null ? (
                  <p className="note pane-loading" role="status">
                    Loading
                  </p>
                ) : (
                  <Conversation
                    items={items}
                    who="The Lead"
                    hint="Answer, or ask for something"
                    isAnswering={isAnswering}
                    isSending={message.isBusy}
                    isStopping={stopping.isBusy}
                    problem={message.problem ?? stopping.problem}
                    boxRef={box}
                    toEndAfter={asked}
                    onSend={say}
                    onStop={() =>
                      void stopping.run(({ api }) => api.send("POST", `/api/lead-chats/${id}/stop`))
                    }
                    onButton={pressInChat}
                    isPressed={({ op, taskId }) =>
                      op === "send-fix"
                        ? state.busy.has(actKey(fixPlan ?? "", taskId))
                        : op === "resend" && message.isBusy
                    }
                    problemOf={({ taskId }) => problems.get(actKey(fixPlan ?? "", taskId))?.text ?? null}
                    plan={planView}
                  />
                )}
              </Pane>
            </div>
            {divider("chat", "Width of the chat")}
          </>
        ) : null}
        <section className="room-work" aria-label="Work" hidden={isNarrow && tab !== "work"}>
          {run ? (
            <Work
              key={run.id}
              run={run}
              press={press}
              problems={problems}
              savedRevision={saved?.planId === run.id ? saved.revision : null}
              others={planIds
                .map((other, index) => ({ id: other, label: `plan ${index + 1}` }))
                .filter((other) => other.id !== run.id && runs.some((one) => one.id === other.id))}
              onOther={setChosenPlan}
              hasChat={hasChat}
              hasPreview={version !== null && !(isPreviewOpen && shown?.value?.status === "open")}
              onPreview={() => void openPreview()}
            />
          ) : (
            <NoWork text={noWork} />
          )}
        </section>
        {isNarrow || isPreviewOpen ? (
          <>
            {divider("preview", "Width of the preview")}
            <div className="room-part" hidden={isNarrow && tab !== "preview"}>
              <Pane
                name="Preview"
                className="pane-preview"
                {...place("preview")}
                tools={
                  <>
                    {shown?.value?.status === "open" ? (
                      <>
                        {isNarrow ? null : (
                          <Button
                            look="quiet"
                            icon={isPhone ? "screen" : "phone"}
                            isIconOnly
                            aria-label={isPhone ? "Show it as wide as it can be" : "Show it as on a phone"}
                            title={isPhone ? "As wide as it can be" : "As on a phone"}
                            onClick={() => setIsPhone(!isPhone)}
                          />
                        )}
                        <Button
                          look="quiet"
                          icon="again"
                          isIconOnly
                          aria-label="Load the preview again"
                          title="Load it again"
                          onClick={() => void openPreview()}
                        />
                        <a
                          className="button button-quiet button-icon"
                          href={shown.value.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label="Open the preview in a new tab"
                          title="Open in a new tab"
                        >
                          <Icon name="out" />
                        </a>
                      </>
                    ) : null}
                  </>
                }
              >
                <PreviewView
                  preview={shown?.value ?? null}
                  emptyText={noPreviewText(run)}
                  canOpen={version !== null}
                  isOld={
                    shown?.value?.status === "open" && version !== null && shown.value.version !== version
                  }
                  isPhone={isPhone && !isNarrow}
                  times={shown?.times ?? 0}
                  onOpen={() => void openPreview()}
                />
              </Pane>
            </div>
          </>
        ) : null}
      </main>
      {opened ? (
        <WorkWindow
          opened={opened}
          problem={problems.get(actKey(opened.runId, opened.taskId))?.text ?? null}
          sendTo={async (path, body) => {
            const done = await perform(opened.op, opened.runId, opened.taskId, () => post(path, body));
            // The window for taking work out names the files that are left itself, while it is open.
            if (done !== null && !(opened.name === "open-undo" && openedRef.current === opened))
              warn(done.data);
            return done;
          }}
          onOp={(op) => send(op, opened.runId, opened.taskId)}
          onSwitch={(op) => press(op, opened.taskId, opened.runId)}
          onPreview={() => {
            setOpened(null);
            void openPreview();
          }}
          onPlanSaved={(revision) => {
            setSaved({ planId: opened.runId, revision });
            setOpened(null);
          }}
          onAsked={(chatId) => {
            setOpened(null);
            if (chatId !== id) return go({ screen: "chat", id: chatId });
            setTab("chat");
            setAsked(asked + 1);
          }}
          onClose={() => setOpened(null)}
        />
      ) : null}
    </div>
  );
}

type PlanInChatProps = {
  card: PlanCard;
  isShown: boolean; // its steps are what the work part shows
  isNarrow: boolean;
  isBusy: boolean;
  onButton: (button: ChatButton) => void;
  onLook: () => void;
};

// The plan as the Lead tells it. Its steps, and the button Start, are in the work part beside it.
function PlanInChat({ card, isShown, isNarrow, isBusy, onButton, onLook }: PlanInChatProps) {
  const buttons = card.buttons.filter(({ op }) => op === "change" || op === "retry-plan");
  const canLook = card.planId !== null && card.steps.length > 0 && (isNarrow || !isShown);
  // The work beside it already says how it stands and what is wrong.
  const isBesideWork = isShown && !isNarrow;
  return (
    <div className="chat-card cut">
      <h3>What you will get</h3>
      <ul className="tiles-list">
        {card.summary.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      {card.newAgents.length > 0 ? (
        <div>
          <p className="note">The Lead adds to your team</p>
          {card.newAgents.map(({ name, description }) => (
            <p key={name}>
              <b>{name}</b> <span className="note">{description}</span>
            </p>
          ))}
        </div>
      ) : null}
      {isBesideWork ? null : <p className={`chat-card-status tone-${card.tone}`}>{chatLabel(card.status)}</p>}
      {card.tone === "problem" && card.problem && !isBesideWork ? (
        <Problem>{chatWords(card.problem)}</Problem>
      ) : null}
      {buttons.length > 0 || canLook ? (
        <div className="buttons">
          {canLook ? (
            <Button look={isNarrow && isShown ? "main" : "plain"} onClick={onLook}>
              {card.buttons.some(({ op }) => op === "start-plan") ? "See the plan" : "See the work"}
            </Button>
          ) : null}
          {buttons.map((button) => (
            <Button
              key={button.op}
              look={button.main ? "main" : "quiet"}
              isBusy={button.op === "retry-plan" && isBusy}
              onClick={() => onButton(button)}
            >
              {button.label}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
