/* global CSS, document, window, setTimeout, clearTimeout */
// The Tessera screen: the design from "Tessera v2", drawing the real plans and tasks of the server.
//
// It builds HTML as text. Everything that comes from the server (goals, agent output, file names) is
// untrusted and must go through escapeHtml. The page's Content-Security-Policy also blocks inline
// scripts and inline styles, so styles are written as data-style and set by applyStyles.
import { goToOtherPage, openOtherPage, STUDIO } from "../other-page.ts";
import { usageHtml } from "./usage-view.js";
import { usageCards } from "./usage.ts";
import { loadToken, OLD_LINK_TEXT, reloadOnNewLink } from "../token.ts";
import { readSaved, readTab, writeSaved, writeTab } from "../studio/lib/saved.ts";
import { createDrafts } from "./drafts.ts";
import { agentsText, settingFrom, upToText } from "./agents-at-once.ts";
import { settingRow } from "./panel-parts.js";
import { agentsHtml } from "./agents-at-once-view.js";
import {
  barOf,
  continueSummary,
  draftOf,
  limitsFrom,
  STOPS_NOW,
  stopsNow,
  waitingWork,
} from "./allowance.ts";
import { barHtml, continuePanel, goOnPanel, limitsHtml, lostBarHtml } from "./allowance-view.js";
import { createApi, followEvents } from "./api.ts";
import { createBoxList } from "./box-list.js";
import {
  chatItems,
  chatState,
  currentPlanId,
  isPlanMode,
  MAX_CHAT_TEXT,
  withPending,
  runsWithoutChat,
} from "./chat.ts";
import { createDiffView } from "./diff-view.js";
import { applyIcons, applyStyles, draw } from "./draw.js";
import { drawBoard, emptyBoardHtml, showStep } from "./board.js";
import { changeZoom, drawCanvas, focusNode, showNode } from "./canvas.js";
import { fillMosaic, homeHtml } from "./home.js";
import { officeSummary } from "./office.js";
import { createOffice } from "./office-page.js";
import { createDecisions } from "./decisions-view.js";
import { createStepLog } from "./step-log-view.js";
import { createReport } from "./job-report-view.js";
import { guessText } from "./job-report.ts";
import { isMac, sidebarGroups, sidebarHtml } from "./sidebar.js";
import { chatCommands, chatMarks, setupChatMenu } from "./chat-menu.js";
import { createProjectList } from "./projects-view.js";
import { createGithubPart } from "./github-view.js";
import { createConnectors } from "./connectors-view.js";
import {
  copyFrom,
  fitInput,
  followScroll,
  goDown,
  ONLY_FILES,
  renderChatShell,
  updateChat,
  updateSend,
} from "./chat-view.js";
import { composerHtml, createComposer, drawPictures } from "./composer.js";
import { createJustChat } from "./just-chat.js";
import { joinDrafts } from "./just-chat.ts";
import { notSecretBody } from "./not-secret.ts";
import { notSecretPanel } from "./not-secret-panel.js";
import {
  connectionNote,
  focusKey,
  notAskedText,
  pickedUpText,
  refusalText,
  replyWarning,
} from "./page-logic.ts";
import { escapeHtml, isActiveState, isReducedMotion, renderPixelLoader, setReducedMotion } from "./design.js";
import { acceptedBy, checksChanged, checksOfStep, finalSteps } from "./final-steps.ts";
import { callHtml, countHtml } from "./step-parts.js";
import { signOf, tileSign } from "./tiles.js";
import { headingOf, runFromPlan, shortTitle, summaryState, timeAgo } from "./runs.ts";
import { openTeamPicker } from "./team/picker.js";
import { saveTeam } from "./team/saved-teams.ts";
import { activeMembers, teamResult } from "./team/team.ts";
import {
  answersHtml,
  BUTTON,
  fold,
  heading,
  keepFolds,
  list,
  MAIN_BUTTON,
  pre,
  say,
  warning,
} from "./panel-parts.js";
import { chooseLook, chosenLook, followLook, LOOKS } from "./look.ts";
import { approvalText } from "./plan-edit.ts";
import { createGiveWindow } from "./give-window.js";
import { createPlanWindow } from "./plan-window.js";
import { drawPreview } from "./preview-pane.js";
import { isPreviewUrl } from "./preview-url.ts";
import { changeWarnings, mainNews, planAnswers, stepAnswers, strangersText } from "./review-answers.ts";
import { headline, replyLine, talksOf } from "./messages.ts";
import { createNotices } from "./notices.js";
import { keyNames, SHORTCUTS, shortcutOf } from "./keys.ts";
import { newsOf } from "./news.ts";
import { createPace, lookAgainIn } from "./pace.ts";
import { createWaiting, joinWaiting, nextFor, recall } from "./waiting.ts";
import { aboutHtml } from "./about.js";
import { TEMPLATE_LOOKS } from "./templates.js";
import { createWelcome, showOpening } from "./welcome.js";
import { undoRequest } from "./undo.ts";
import { undoPanel } from "./undo-panel.js";
import {
  drawFloat,
  drawPane,
  floatHandles,
  isFloating,
  listenForDrags,
  modalHandles,
  modalStyle,
  setFloating,
} from "./windows.js";
import "./tessera.css";

const token = loadToken();
const api = token === null ? null : createApi(token);
const homeDraft = createDrafts("home");

const appState = {
  runs: [],
  isLoaded: false,
  connection: token === null ? "rejected" : "reconnecting",
  isLost: false, // no connection for LOST_AFTER_MS
  project: { name: "project" },
  templates: [], // everything the server says about them
  agents: [],
  allowance: null,
  usage: null, // of every AI in use
  hasUsageFailed: false,
  agentsAtOnce: null, // how many can work at the same time, and why; null: not known
  autoPick: null, // the app picks the AI for each step; null: not known
  approvalMode: null, // "auto": the Lead accepts finished steps; "manual": the user; null: not known
  limits: null, // what is typed in the settings for the two limits
  isContinuing: false,
  usualStep: null, // what a step takes, judged by the last jobs
  screen: "home", // "work": a chat and its agents, or only the agents of an earlier run; "canvas": canvas.js; "office": office.js; "decisions": decisions-view.js; "talk": just-chat.js
  team: null, // for the next chat, once the user has picked a card
  promptText: homeDraft.get("new") ?? "",
  homeProblem: null,
  isSubmittingGoal: false,
  activeRunId: null, // the run whose steps are shown
  chats: [], // the list for the sidebar
  chat: null, // the open one with all its turns, once it is loaded
  activeChatId: null,
  drafts: createDrafts("chat"), // chat id: what is typed there and not sent
  planModes: new Map(), // chat id: plan mode as the user pressed it
  isHomePlanMode: false, // the same for the next chat
  planDrafts: new Map(), // plan id: the steps as the user is changing them, until they are saved
  questions: new Map(), // id of a step or plan: the question to the Lead typed in its window and not sent
  chatProblem: null,
  isSendingChat: false,
  pendingMessage: null, // on its way, and shown already
  preview: null, // the finished work, shown in place of the steps (see preview-pane.js)
  layout: "both", // what a chat's workspace shows: "chat", "both" or "agents"
  selectedTaskId: null,
  busy: new Set(), // "run/card" of a decision that is on its way, so a second press does nothing
  panel: null, // the open review window; it keeps what was shown, because the decision is about that
  sidebarCollapsed: false,
  commandOpen: false,
  commandQuery: "",
  commandCursor: 0,
  settingsOpen: false,
  settingsPage: "general", // or "connectors", or "connect": a window of its own
  reducedMotion: false,
  toast: null,
  toastTimer: null,
  toastFor: null, // the news it is about: then it can be opened from there
};

const isNewsOpen = ({ chatId, runId, taskId }) =>
  (["work", "canvas"].includes(appState.screen) &&
    (chatId === null ? runId === appState.activeRunId : chatId === appState.activeChatId)) ||
  (taskId === null && officePage.isShowing(chatId));
const notices = createNotices({
  isOpen: isNewsOpen,
  show: showNews,
  say: (text, about = null) => showToast(text, about),
  settled(isThere) {
    if (appState.toastFor === null || isThere(appState.toastFor)) return;
    Object.assign(appState, { toast: null, toastFor: null });
    renderToast();
  },
  redraw() {
    renderSidebar();
    renderAllowanceBar();
    if (appState.settingsOpen) showModals();
    paint();
  },
});

const projects = createProjectList({
  api,
  redraw() {
    renderSidebar();
    paint();
  },
  onLook: () => void github.look(),
  onChosen(name) {
    github.forget();
    void github.look();
    boxList.forget();
    appState.project = { name };
    showToast(`New chats work on ${name} now.`);
    renderAll();
  },
});
const github = createGithubPart({
  api,
  openWindow: (panel) => openPanel(panel),
  redraw() {
    renderSidebar();
    paint();
  },
  redrawWindow: () => showModals(),
  current: () => appState.panel,
  onChanged: () => void refresh(),
});
const decisions = createDecisions({
  api,
  redraw: () => appState.screen === "decisions" && renderDecisions(),
  goTo: showDecided,
  openWindow: (panel) => openPanel(panel),
  redrawWindow: () => showModals(),
  current: () => appState.panel,
});
const stepLog = createStepLog({
  api,
  openWindow: (panel) => openPanel(panel),
  redrawWindow: () => showModals(),
  current: () => appState.panel,
});
const report = createReport({
  api,
  openWindow: (panel) => openPanel(panel),
  redrawWindow: () => showModals(),
  current: () => appState.panel,
});
const connectors = createConnectors({
  api,
  redraw: () => showModals(),
  onDraw: () => composer.drawModel(),
  onSwitched: () => {
    void loadAgents().then(() => {
      renderSidebar();
      renderScreen();
    });
  },
});

// Around the message box of the first page, of a chat with the Lead and of the plain chat.
const composer = createComposer({
  api,
  connectors,
  paint,
  toast: showToast,
  keyOf: () =>
    appState.screen === "talk"
      ? justChat.key()
      : appState.screen === "home"
        ? "home"
        : (appState.activeChatId ?? "none"),
  roleOf: () => (appState.screen === "talk" ? "chat" : "lead"),
  onFiles() {
    if (appState.screen === "home") updateHomeSend();
    else if (document.getElementById("chat-input") !== null) updateSend(isChatLocked());
  },
});
// The list above that box, after a "/" or an "@".
const boxList = createBoxList({
  api,
  toast: showToast,
  state: boxState,
  // Of the project the message is about. The AI of the plain chat reads no files, so there are none to name.
  filesPath() {
    if (api === null || appState.screen === "talk") return null;
    return `/api/projects/files${appState.screen === "home" ? "" : `?chat=${appState.activeChatId}`}`;
  },
  run: (action, id) => ACTIONS.get(action)({ dataset: { id } }),
});
function boxState() {
  const isHome = appState.screen === "home";
  const isTalk = appState.screen === "talk";
  const stop = document.getElementById("chat-stop");
  const work = isHome || isTalk || appState.chat === null ? [] : chatItems(appState.chat, appState.runs);
  const canPreview = ({ card }) => card?.buttons.some(({ op }) => op === "open-preview");
  return {
    place: isHome ? "home" : isTalk ? "talk" : "lead",
    isPlanMode: isHome ? appState.isHomePlanMode : planModeNow(),
    isAnswering: stop !== null && !stop.classList.contains("hidden"),
    canPickTeam: appState.templates.length > 0,
    hasTalk: justChat.openId() !== null,
    previewOf: work.findLast(canPreview)?.card.planId ?? null,
  };
}

// The box of the first page: kept, so that a reload does not lose what was typed.
function setPrompt(text) {
  appState.promptText = text;
  homeDraft.set("new", text);
}
// A message that is on its way counts as being answered: what is written meanwhile can wait for that.
const isOnItsWay = () => (appState.pendingMessage?.chatId ?? null) === appState.activeChatId;
const isChatLocked = () =>
  appState.screen === "work" && ((appState.isSendingChat && !isOnItsWay()) || appState.chat === null);

const findRun = (id) => appState.runs.find((r) => r.id === id);
const getActiveRun = () => findRun(appState.activeRunId);
// What is open belongs to the project it was begun in, whichever one is chosen for new chats.
const openProject = () =>
  getActiveSummary()?.project ?? getActiveRun()?.plan.project ?? appState.project.name;
const getActiveSummary = () => appState.chats.find((c) => c.id === appState.activeChatId);
const agentsWhy = () =>
  appState.agentsAtOnce ? agentsText(appState.agentsAtOnce, Boolean(appState.allowance?.pause)) : "";
// Over all plans.
const countActive = () =>
  appState.runs.flatMap((r) => r.tasks).filter((t) => t.kind === "task" && isActiveState(t.state)).length;

// Closed it is one line; the browser remembers what the user chose.
const USAGE_OPEN = "tessera-usage-open";
const isUsageOpen = () => readSaved(USAGE_OPEN) === "yes";

const CONTROLS = "button, a[href], input, select, textarea, summary, [tabindex]";

// Drawing replaces the elements, and the keyboard would fall back to the top of the page. This notes what
// has the focus inside `root`; calling the result puts it on the element drawn in its place.
function rememberFocus(root) {
  const el = document.activeElement;
  if (el === root || !root.contains(el)) return () => {};
  const key = focusKey(el);
  const same = () => [...root.querySelectorAll(CONTROLS)].filter((other) => focusKey(other) === key);
  const at = same().indexOf(el);
  const { selectionStart, selectionEnd, selectionDirection } = el;
  const step = el.closest(".step");
  return () => {
    const next = el.isConnected ? el : same().at(at);
    if (next !== undefined && !next.disabled) {
      next.focus({ preventScroll: true });
      if (typeof selectionStart === "number") {
        next.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
      }
      return;
    }
    // It is gone or switched off: stay close by.
    if (step?.isConnected) return step.querySelector(".step-title").focus({ preventScroll: true });
    const near = root.querySelector('[role="dialog"]') ?? root;
    if (!near.hasAttribute("tabindex")) near.tabIndex = -1;
    near.focus({ preventScroll: true });
  };
}

function keepFocus(mountId, draw) {
  const restore = rememberFocus(document.getElementById(mountId));
  draw();
  restore();
}

// After every change of the page: styles and icons for what is new.
function paint() {
  applyStyles(document);
  applyIcons(document);
  if (api !== null) drawPictures(api);
}

// Only said when something is wrong: that all is well needs no light.
function renderConnection() {
  const [label, tone] = {
    connected: ["Connected", "sr-only"],
    reconnecting: ["Reconnecting", "text-amber"],
    rejected: ["Old link", "text-rose"],
  }[appState.connection];
  const hint = appState.connection === "rejected" ? OLD_LINK_TEXT : "";
  return `<span data-key="connection" role="status" title="${escapeHtml(hint)}" class="px-2 text-xs ${tone}">${label}</span>`;
}

const APPROVAL_CHOICES = [
  ["auto", "Auto", "The Lead approves each finished step, and asks you when it is unsure."],
  ["manual", "Manual", "Every finished step waits for you."],
];

function renderApprovalSwitch() {
  if (appState.approvalMode === null) return "";
  const buttons = APPROVAL_CHOICES.map(
    ([mode, label, title]) =>
      `<button type="button" data-action="set-approval" data-mode="${mode}" aria-pressed="${appState.approvalMode === mode}" title="${title} The last OK into your project is always yours.">${label}</button>`,
  );
  return `<div role="group" aria-label="Who approves finished steps" class="seg">${buttons.join("")}</div>`;
}

async function setApproval(mode) {
  const reply = await api.send("PUT", "/api/approval", { mode });
  if (!reply.ok) return showToast(reply.error);
  appState.approvalMode = reply.data.mode;
  showToast(APPROVAL_CHOICES.find(([id]) => id === mode)[2]);
  renderAll();
  void refresh();
}

async function toggleAutoPick() {
  const reply = await api.send("PUT", "/api/auto-pick", { on: !appState.autoPick });
  if (reply.ok) appState.autoPick = reply.data.on;
  else showToast(`That did not work: ${refusalText(reply)}`);
  showModals();
}

async function setAgentsAtOnce(agents) {
  const reply = await api.send("PUT", "/api/agents-at-once", { agents });
  if (reply.ok) appState.agentsAtOnce = reply.data;
  showToast(reply.ok ? "Saved. It counts from now on." : refusalText(reply));
  renderAll(); // also puts the old choice back when it was not saved
  void refresh();
}

function renderSidebar() {
  keepFocus("sidebar-mount", drawSidebar);
}

let shownInSidebar = null;
function drawSidebar() {
  const mount = document.getElementById("sidebar-mount");
  const isFolded = appState.sidebarCollapsed;
  document.getElementById("sidebar-splitter").classList.toggle("hidden", isFolded);
  if (isFolded) mount.style.width = "";
  else drawPane("sidebar");
  const isWork = appState.screen === "work";
  // The project is only said where it is not the one new chats are about.
  const about = (title, when, project) =>
    [title, when, project && project !== appState.project.name ? project : ""].filter(Boolean).join("\n");
  const isBusy = (run) => run !== undefined && summaryState(run) === "Working";
  const view = {
    isFolded,
    isHome: appState.screen === "home",
    isCanvas: appState.screen === "canvas",
    isOffice: appState.screen === "office",
    isDecisions: appState.screen === "decisions",
    hasWork: countActive() > 0,
    chats: appState.chats.map((chat) => ({
      action: "select-chat",
      id: chat.id,
      title: shortTitle(chat.title),
      state: chatState(chat, appState.runs),
      isSelected: isWork && chat.id === appState.activeChatId,
      isWorking: isBusy(findRun(currentPlanId(chat.planIds, appState.runs))),
      isNew: notices.isUnseen(chat.id),
      about: about(chat.title, timeAgo(chat.createdAt), chat.project),
      ...chatMarks(
        "lead",
        chat,
        chat.planIds.some((id) => isBusy(findRun(id))),
      ),
    })),
    talks: justChat.list().map((talk) => ({
      action: "talk-open",
      id: talk.id,
      title: shortTitle(talk.title),
      state: null,
      isSelected: appState.screen === "talk" && talk.id === justChat.openId(),
      about: about(talk.title, timeAgo(talk.createdAt)),
      ...chatMarks("talk", talk),
    })),
    runs: runsWithoutChat(appState.chats, appState.runs).map((run) => ({
      action: "select-run",
      id: run.id,
      title: run.title,
      state: summaryState(run),
      isSelected: isWork && appState.activeChatId === null && run.id === appState.activeRunId,
      isWorking: isBusy(run),
      isNew: notices.isUnseen(run.id),
      about: about(run.title, run.createdAt, run.plan.project),
    })),
    projectsHtml: projects.html(appState.project.name, github.html()),
    usageHtml: usageHtml({
      tools: appState.usage,
      pause: appState.allowance?.pause,
      isOpen: isUsageOpen(),
      hasFailed: appState.hasUsageFailed,
    }),
  };
  shownInSidebar = view;
  draw(mount, sidebarHtml(view));
}

function renderTopbar() {
  keepFocus("topbar-mount", drawTopbar);
}

function drawTopbar() {
  const run = getActiveRun();
  const summary = getActiveSummary();
  const isWork = appState.screen === "work";
  const isCanvas = appState.screen === "canvas";
  const office = appState.screen === "office" ? officeSummary(appState.runs, appState.chats) : null;
  const title =
    isWork || isCanvas
      ? summary
        ? shortTitle(summary.title)
        : (run?.title ?? (isCanvas ? "Canvas" : "Nothing open"))
      : appState.screen === "talk"
        ? justChat.title()
        : office
          ? "Office"
          : appState.screen === "decisions"
            ? "Decisions"
            : "";
  const layouts = [
    ["chat", "Chat"],
    ["both", "Both"],
    ["agents", appState.preview === null ? "Steps" : "Preview"],
  ]
    .filter(([id]) => id !== "both" || !narrow.matches)
    .map(
      ([id, label]) =>
        `<button type="button" data-action="set-layout" data-layout="${id}" aria-pressed="${layoutNow() === id}">${label}</button>`,
    );
  draw(
    document.getElementById("topbar-mount"),
    `<h1 class="top-title">${escapeHtml(title)}</h1>
    ${isWork || (isCanvas && run) ? `<span class="top-project">${escapeHtml(openProject())}</span>` : ""}
    <span class="grow"></span>
    ${renderConnection()}
    ${isCanvas && run ? `${countHtml(run, agentsWhy())}${callHtml(run)}<button type="button" data-action="show-list" class="btn btn-sm btn-quiet">${appState.activeChatId === null ? "Show as a list" : "Open the chat"}</button>` : ""}
    ${office ? `<p class="board-count" title="${escapeHtml(agentsWhy())}">${office.text}</p>${office.waiting > 0 ? `<button type="button" data-key="call" data-enter data-action="go-needs" class="board-call">${office.waiting === 1 ? "1 needs you" : `${office.waiting} need you`}</button>` : ""}` : ""}
    ${appState.screen === "talk" && justChat.openId() !== null ? '<button type="button" data-action="talk-new" class="btn btn-sm btn-quiet">New talk</button>' : ""}
    ${isWork && appState.activeChatId !== null ? `<div class="seg" role="group" aria-label="What to show">${layouts.join("")}</div>` : ""}`,
  );
}

// Below the top bar on every screen, only while there is something to say.
function renderAllowanceBar() {
  const bar = barOf(appState.allowance, waitingWork(appState.runs));
  // Home says it at the message box.
  const isSaidAlready = appState.connection === "rejected" && appState.screen === "home";
  const lost = isSaidAlready ? null : connectionNote(appState.connection, appState.isLost);
  keepFocus("allowance-mount", () => {
    document.getElementById("allowance-mount").innerHTML =
      lostBarHtml(lost) + barHtml(bar, appState.isContinuing) + notices.barHtml();
  });
}

function renderHomeScreen() {
  keepFocus("screen-mount", drawHomeScreen);
}

const canSubmitGoal = () =>
  (appState.promptText.trim() !== "" || composer.files().length > 0) && !composer.isUploading();
function updateHomeSend() {
  const button = document.getElementById("submit-goal-btn");
  if (button !== null) button.disabled = !canSubmitGoal();
}
const homeBoxHtml = (tpl) =>
  `<textarea id="goal-prompt" rows="2" maxlength="${MAX_CHAT_TEXT}" placeholder="${escapeHtml(tpl.placeholder)}" aria-label="What should the agents build?" class="block max-h-64 min-h-20 w-full resize-none bg-transparent px-4.5 pt-4 pb-2 text-[15px] leading-6 text-bright placeholder:text-faint">${escapeHtml(appState.promptText)}</textarea>`;

function drawHomeScreen() {
  const mount = document.getElementById("screen-mount");
  const { team } = appState;
  const tpl = getLook();
  if (appState.isSubmittingGoal) {
    mount.innerHTML = `<div class="home"><div class="home-middle items-center">${renderPixelLoader("Opening the chat with the Lead")}</div></div>`;
    return;
  }
  if (document.getElementById("home") === null) mount.innerHTML = '<div id="home" class="h-full"></div>';
  const members = team === null ? [] : activeMembers(team);
  const chosen = team && {
    label: `${tpl.label}, ${members.length} agents${team.autoAgents ? " and automatic ones" : ""}`,
    names: members.map((m) => m.name).join(", "),
  };
  const html = homeHtml({
    boxHtml: composerHtml({
      box: homeBoxHtml(tpl),
      plan: { isOn: appState.isHomePlanMode, action: "home-plan-mode" },
      send: "submit-goal",
      sendId: "submit-goal-btn",
      canSend: canSubmitGoal(),
    }),
    project: appState.project.name,
    team: chosen,
    canPickTeam: appState.templates.length > 0,
    starters: tpl.starters,
    problem: appState.homeProblem,
    agents: upToText(appState.agentsAtOnce),
  });
  const old = document.getElementById("goal-prompt");
  draw(document.getElementById("home"), html);
  fillMosaic(appState.promptText);

  const textarea = document.getElementById("goal-prompt");
  if (textarea.value !== appState.promptText) textarea.value = appState.promptText;
  fitInput(textarea);
  if (textarea !== old) attachHomeBox(textarea);
  updateHomeSend(); // typing changes the button without drawing the page
  boxList.follow();
}

function attachHomeBox(textarea) {
  textarea.addEventListener("input", () => {
    setPrompt(textarea.value);
    fitInput(textarea);
    fillMosaic(textarea.value);
    updateHomeSend();
  });
  textarea.addEventListener("keydown", (e) => {
    // While a word is being composed (for example in Hindi or Japanese), Enter only accepts the word.
    if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
    e.preventDefault();
    void submitGoal();
  });
  composer.attach();
}

function renderBoard() {
  keepFocus("board-mount", fillBoard);
}

const NEW_CHAT = '<button type="button" data-action="nav-home" class="btn btn-main mt-4">New chat</button>';
// What the place of the steps says while there are none.
function emptyBoard() {
  if (appState.connection === "rejected") return { title: "This link is old", text: OLD_LINK_TEXT };
  if (!appState.isLoaded) return { title: "Loading", text: "Getting your chats and agents." };
  return appState.activeChatId === null
    ? { title: "Nothing is open", text: "Start a chat and say what you want to build.", button: NEW_CHAT }
    : {
        title: "Your plan appears here",
        text: "Tell the Lead what you want. When it knows enough, it shows you the steps and who does them.",
      };
}

// Before the start each step can be changed by hand: on the newest plan of the chat (see chat.ts).
function canChangeSteps(run) {
  if (run.plan.status !== "proposed" || appState.chat === null) return false;
  return chatItems(appState.chat, appState.runs).some(
    ({ kind, card }) =>
      kind === "plan" &&
      card.planId === run.id &&
      card.steps.some(({ buttons }) => buttons.some(({ op }) => op === "edit-step")),
  );
}

// What the list and the canvas both have to know.
const boardOptions = (run) => ({
  selectedId: appState.selectedTaskId,
  busy: appState.busy,
  talks: talksOf(run),
  canChange: canChangeSteps(run),
});
const canShowSteps = () =>
  getActiveRun() !== undefined && appState.isLoaded && appState.connection !== "rejected";

function fillBoard() {
  const mount = document.getElementById("board-mount");
  const run = getActiveRun();
  if (!canShowSteps()) {
    draw(mount, emptyBoardHtml(emptyBoard()));
    return;
  }
  // Once all is finished there is nothing left to approve.
  const isOver = run.tasks.every(({ state }) => state === "Done" || state === "Cancelled");
  const approval = isOver ? "" : renderApprovalSwitch();
  drawBoard(mount, run, {
    ...boardOptions(run),
    approvalHtml: approval && `<span class="board-approve">Finished steps</span>${approval}`,
    why: agentsWhy(),
  });
}

function renderCanvas() {
  const run = getActiveRun();
  const mount = document.getElementById("screen-mount");
  keepFocus("screen-mount", () => {
    if (canShowSteps()) drawCanvas(mount, run, boardOptions(run));
    else drawCanvas(mount, undefined, { empty: emptyBoard() });
  });
}

const officePage = createOffice({
  ...{ api, openChat, refresh },
  redraw: renderAll,
  planModeOf: (id) => appState.planModes.get(id),
  isUnseen: notices.isUnseen,
  openStep: ({ run, card, chatId }) => showNews({ chatId, runId: run.id, taskId: card.id }),
});

function renderOffice() {
  const { runs, chats, busy, isLoaded } = appState;
  keepFocus("screen-mount", () =>
    officePage.draw(document.getElementById("screen-mount"), { runs, chats, busy, isLoaded }),
  );
}

function renderDecisions() {
  keepFocus("screen-mount", () => decisions.draw(document.getElementById("screen-mount")));
}

// `state`: for the sign before a chat or a step. The groups stay in this order.
function getCommandItems() {
  const run = getActiveRun();
  const goTo = (id) => {
    if (appState.screen === "work") showBoard();
    renderAll();
    showTask(id);
  };
  const all = [
    { group: "Start", label: "New chat", icon: "plus", exec: () => navigate("home") },
    {
      group: "Start",
      label: "Just talk with one AI",
      icon: "message-square",
      hint: "Nothing is built",
      exec: () => justChat.openNew(),
    },
    {
      group: "Start",
      label: "Canvas",
      icon: "workflow",
      hint: "The steps as a picture",
      exec: () => openCanvas(),
    },
    {
      group: "Start",
      label: "Office",
      icon: "building-2",
      hint: "Everybody at work",
      exec: () => navigate("office"),
    },
    {
      group: "Start",
      label: "Decisions",
      icon: "scroll-text",
      hint: "Who decided what, and why",
      exec: () => navigate("decisions"),
    },
    ...(run?.plan.status === "approved" && ["work", "canvas"].includes(appState.screen)
      ? [
          {
            group: "Steps of this plan",
            label: "How it went",
            icon: "activity",
            hint: "Time, usage and what was sent back",
            exec: () => openReport(run.id),
          },
        ]
      : []),
    ...(run && ["work", "canvas"].includes(appState.screen) ? run.tasks : []).map((card) => ({
      group: "Steps of this plan",
      label: headingOf(card.title).title,
      state: card.state,
      hint: card.agentLabel,
      exec: () => goTo(card.id),
    })),
    ...chatCommands(
      [
        ...appState.chats.map((chat) => ({
          group: "Chats",
          label: shortTitle(chat.title),
          state: chatState(chat, appState.runs),
          hint: timeAgo(chat.createdAt),
          exec: () => openChat(chat.id),
          pinned: chat.pinned,
          archived: chat.archived,
        })),
        ...justChat.list().map((talk) => ({
          group: "Just talk",
          label: shortTitle(talk.title),
          state: null,
          hint: timeAgo(talk.createdAt),
          exec: () => justChat.show(talk.id),
          pinned: talk.pinned,
          archived: talk.archived,
        })),
      ],
      appState.commandQuery,
    ),
    ...runsWithoutChat(appState.chats, appState.runs).map((old) => ({
      group: "Earlier work",
      label: old.title,
      state: summaryState(old),
      hint: old.createdAt,
      exec: () => openRun(old.id),
    })),
    { group: "Settings", label: "Settings", icon: "settings", exec: () => openSettings() },
    { group: "Settings", label: "Connect your AI", icon: "plug", exec: () => openConnect() },
    { group: "Settings", label: "Keyboard shortcuts", icon: "keyboard", exec: () => openKeys() },
    {
      group: "Settings",
      label: appState.reducedMotion ? "More motion" : "Less motion",
      icon: "activity",
      exec: () => toggleReducedMotion(),
    },
    ...LOOKS.filter(({ choice }) => choice !== chosenLook()).map(({ choice, command, also, icon }) => ({
      group: "Settings",
      label: command,
      also,
      icon,
      exec: () => chooseLook(choice),
    })),
    {
      group: "Settings",
      label: "Open Studio",
      icon: "arrow-up-right",
      hint: "The other page of this app",
      exec: () => goToOtherPage(STUDIO),
    },
  ];
  const wanted = appState.commandQuery.trim().toLowerCase();
  return all.filter(({ label, group, also = "" }) =>
    `${group} ${label} ${also}`.toLowerCase().includes(wanted),
  );
}

let openDialog = null; // which window is open
let giveFocusBack = () => {};

// While a window is open the page behind it cannot be used, and the keyboard is in the window.
function renderModals() {
  const dialog = appState.panel
    ? "panel"
    : appState.commandOpen
      ? "command"
      : appState.settingsOpen
        ? "settings"
        : null;
  const before = openDialog;
  openDialog = dialog;
  const shell = document.getElementById("app-shell");
  if (before === null && dialog !== null) {
    giveFocusBack = rememberFocus(shell);
    shell.inert = true;
  }
  // Drawing the settings again must not jump back to their top.
  const scrolled = document.getElementById("settings-body")?.scrollTop ?? 0;
  document.getElementById("modal-mount").classList.toggle("is-opening", before === null && dialog !== null);
  keepFocus("modal-mount", drawModals);
  const settings = document.getElementById("settings-body");
  if (settings !== null && before === dialog) {
    applyStyles(document.getElementById("modal-mount")); // its size decides how far it can scroll
    settings.scrollTop = scrolled;
  }
  if (before !== dialog) renderToast();
  if (before !== null && dialog === null) {
    shell.inert = false;
    giveFocusBack();
  } else if (dialog !== before && dialog !== "command") {
    // The window itself and no button, so that a stray Enter decides nothing. Commands focus their box.
    document.querySelector('#modal-mount [role="dialog"]')?.focus();
  }
}

function drawModals() {
  const mount = document.getElementById("modal-mount");
  if (appState.panel) {
    renderPanel(mount);
    return;
  }
  if (appState.commandOpen) {
    const items = getCommandItems();
    if (appState.commandCursor >= items.length) appState.commandCursor = Math.max(0, items.length - 1);
    const rows = items.map((item, index) => {
      const isNewGroup = item.group !== items[index - 1]?.group;
      return `${isNewGroup ? `<h3 class="side-title">${escapeHtml(item.group)}</h3>` : ""}<button type="button" data-action="run-command" data-cmd-index="${index}" tabindex="-1" class="row min-h-9 ${index === appState.commandCursor ? "is-on" : ""}">${item.state === undefined ? `<i data-lucide="${item.icon ?? "chevron-right"}"></i>` : tileSign(item.state === null ? "talk" : signOf(item.state))}<span class="min-w-0 flex-1 truncate">${escapeHtml(item.label)}</span><span class="shrink-0 text-xs text-faint">${escapeHtml(item.hint ?? "")}</span></button>`;
    });
    // It opens at once: who uses the keyboard is in a hurry.
    mount.innerHTML = `
      <div data-action="close-modals" class="backdrop items-start pt-[14vh]" role="dialog" id="dialog" tabindex="-1" aria-modal="true" aria-label="Search">
        <div data-stop-prop="true" class="window max-w-xl">
          <div class="flex items-center gap-3 border-b border-line px-4">
            <i data-lucide="search" class="h-4 w-4 shrink-0 text-faint"></i>
            <input id="cmd-input" value="${escapeHtml(appState.commandQuery)}" placeholder="Go to a chat, a step or a setting" aria-label="Search" class="h-13 w-full bg-transparent text-[15px] text-bright placeholder:text-faint focus:outline-none" />
          </div>
          <div id="cmd-list" class="max-h-[min(420px,56vh)] overflow-y-auto p-2">${rows.length === 0 ? '<p class="py-10 text-center text-ui text-faint">Nothing has that name.</p>' : rows.join("")}</div>
        </div>
      </div>
    `;
    document.querySelector("#cmd-list .is-on")?.scrollIntoView({ block: "nearest" });

    const inp = document.getElementById("cmd-input");
    if (inp) {
      inp.focus();
      inp.setSelectionRange(inp.value.length, inp.value.length);
      inp.addEventListener("input", (e) => {
        appState.commandQuery = e.target.value;
        appState.commandCursor = 0;
        renderModals();
        paint();
      });
      inp.addEventListener("keydown", (e) => {
        const list = getCommandItems();
        if (e.key === "ArrowDown") {
          e.preventDefault();
          appState.commandCursor = Math.min(list.length - 1, appState.commandCursor + 1);
          renderModals();
          paint();
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          appState.commandCursor = Math.max(0, appState.commandCursor - 1);
          renderModals();
          paint();
        } else if (e.key === "Enter" && list[appState.commandCursor]) {
          e.preventDefault();
          appState.commandOpen = false;
          list[appState.commandCursor].exec();
          renderAll();
        }
      });
    }
    return;
  }

  if (appState.settingsOpen) {
    const isConnect = appState.settingsPage === "connect";
    const isConnectors = isConnect || appState.settingsPage === "connectors";
    const title = isConnect ? "Connect your AI" : "Settings";
    const name = isConnect ? "connect" : "settings";
    mount.innerHTML = `
      <div data-action="close-modals" class="backdrop" role="dialog" id="dialog" tabindex="-1" aria-modal="true" aria-label="${title}">
        <div data-stop-prop="true" data-window="${name}" data-style="${modalStyle(name)}" class="window ${isConnectors ? "max-w-2xl" : "max-w-xl"}">${modalHandles(name)}
          <header class="window-head">
            <h2>${title}</h2>
            ${isConnect ? "" : settingsTabs()}
            <span class="grow"></span>
            <button type="button" data-action="close-modals" class="icon-btn" aria-label="${isConnect ? "Close" : "Close settings"}"><i data-lucide="x"></i></button>
          </header>
          <div id="settings-body" class="window-body">${isConnectors ? connectors.html() : (SETTINGS_PAGES[appState.settingsPage] ?? generalSettings)()}</div>
          ${isConnect ? `<footer class="window-foot">${connectors.foot()}</footer>` : ""}
        </div>
      </div>
    `;
    if (isConnectors) connectors.attach();
    else if (appState.settingsPage === "general") {
      attachLimits();
      document.getElementById("agents-at-once")?.addEventListener("change", (e) => {
        void setAgentsAtOnce(settingFrom(e.target.value));
      });
    }
    return;
  }

  mount.innerHTML = "";
}

const settingsTabs = () =>
  `<div role="tablist" aria-label="Settings pages" class="seg">${[
    ["general", "General"],
    ["connectors", "Connectors"],
    ["keys", "Shortcuts"],
    ["about", "About"],
  ]
    .map(
      ([page, label]) =>
        `<button type="button" role="tab" aria-selected="${appState.settingsPage === page}" data-action="settings-page" data-page="${page}">${label}</button>`,
    )
    .join("")}</div>`;

const keysHtml = () =>
  [...new Set(SHORTCUTS.map(({ group }) => group))]
    .map((group) => {
      const rows = SHORTCUTS.filter((one) => one.group === group).map(
        ({ keys, text }) =>
          `<div class="key-row"><dt>${text}</dt><dd>${keyNames(keys, isMac())
            .map((key) => `<kbd class="key">${key}</kbd>`)
            .join("")}</dd></div>`,
      );
      return `<h3 class="key-title">${group}</h3><dl>${rows.join("")}</dl>`;
    })
    .join("");

const SETTINGS_PAGES = { keys: keysHtml, about: aboutHtml };

const lookSwitch = () =>
  `<div role="group" aria-label="Look" class="seg">${LOOKS.map(
    ({ choice, label }) =>
      `<button type="button" data-action="set-look" data-choice="${choice}" aria-pressed="${chosenLook() === choice}">${label}</button>`,
  ).join("")}</div>`;

const generalSettings = () => `
  ${
    appState.approvalMode === null
      ? ""
      : settingRow(
          "Finished steps",
          "Auto: the Lead approves them, and asks you when it is unsure. Manual: you approve each one. The last OK into your project is always yours.",
          renderApprovalSwitch(),
        )
  }
  ${
    appState.autoPick === null
      ? ""
      : settingRow(
          "Pick the AI for each step automatically",
          "Small steps go to a small AI and heavy ones to a strong one. A step that does not get through is handed to a stronger one. Only AIs you switched on.",
          `<button type="button" role="switch" aria-checked="${appState.autoPick}" aria-label="Pick the AI for each step automatically" data-action="toggle-auto-pick" class="switch"></button>`,
        )
  }
  ${agentsHtml(appState.agentsAtOnce, Boolean(appState.allowance?.pause))}
  ${limitsHtml(appState.limits, appState.allowance)}
  ${notices.settingHtml()}
  ${settingRow("Look", "Dark, light, or as your computer has it.", lookSwitch())}
  ${settingRow(
    "Less motion",
    "Nothing slides or shimmers. Colours still say how it is.",
    `<button type="button" role="switch" aria-checked="${appState.reducedMotion}" aria-label="Less motion" data-action="toggle-reduced-motion" class="switch"></button>`,
  )}
  ${settingRow(
    "Studio",
    "The other page of this app. It shows the same work in another look.",
    `<a href="${STUDIO}" data-other-page class="btn btn-sm">Open Studio</a>`,
  )}`;

function renderToast() {
  const mount = document.getElementById("toast-mount");
  // News must not lie over the buttons of a window. The sidebar still marks it.
  const isWindowOpen = appState.commandOpen || appState.settingsOpen || appState.panel !== null;
  if (!appState.toast || (appState.toastFor !== null && isWindowOpen)) {
    draw(mount, "");
    return;
  }
  draw(
    mount,
    `<div role="status" aria-live="polite" class="toast"><span class="toast-tile"></span><span class="min-w-0">${escapeHtml(appState.toast)}</span>${appState.toastFor === null ? "" : '<button type="button" data-action="show-news" class="btn btn-sm">Show</button>'}</div>`,
  );
}

function navigate(nextScreen) {
  appState.screen = nextScreen;
  renderAll();
}

// ---------------------------------------------------------------------------------------------
// The review window: the plan, the change of one task, or the whole plan before it goes into main.
// ---------------------------------------------------------------------------------------------
// What gives work up stands back beside the others.
const QUIET = ["reject", "drop", "discard"];
const panelButton = (op, label, isMain = false, isOff = false) =>
  `<button type="button" data-action="panel-action" data-op="${op}" ${isOff || appState.panel.isSending ? "disabled" : ""} class="${isMain ? MAIN_BUTTON : QUIET.includes(op) ? "btn btn-quiet" : BUTTON}">${label}</button>`;

const noteBox = () =>
  `<textarea id="panel-note" rows="3" maxlength="2000" aria-label="Note for the agent" placeholder="What should the agent do differently?" class="field field-area">${escapeHtml(appState.panel.note)}</textarea>`;

// What is typed stays, also when its window is closed by mistake.
const questionKey = ({ card, planId }) => card?.id ?? planId;

const chatOf = (planId) => appState.chats.find((chat) => chat.planIds.includes(planId));

// The plan before it is approved, and changing its steps by hand.
const planWindow = createPlanWindow({
  api,
  drafts: appState.planDrafts,
  findRun,
  getPanel: () => appState.panel,
  openPanel,
  redraw: showModals,
  refresh,
  toast: showToast,
  hasChat: (planId) => chatOf(planId) !== undefined,
  isReplaced: (planId) => (chatOf(planId)?.planIds.at(-1) ?? planId) !== planId,
});

const giveWindow = createGiveWindow({
  ...{ api, liveTask, openPanel, closePanel },
  getPanel: () => appState.panel,
  redraw: showModals,
  send: sendFromWindow,
  toast: (data) => showWarning({ data }),
});

const diffView = createDiffView({ getPanel: () => appState.panel, redraw: showModals });

// The Lead answers in the chat, where the user can go on asking. Plans from before the chat have none.
function askBox(planId) {
  if (chatOf(planId) === undefined) return "";
  return `
    ${heading("Not sure? Ask the Lead")}
    <div class="ask-line">
      <textarea id="panel-question" rows="1" maxlength="1000" aria-label="Question for the Lead" placeholder="Leave it empty and the Lead explains it in plain words" class="field field-area">${escapeHtml(appState.questions.get(questionKey(appState.panel)) ?? "")}</textarea>
      <button type="button" data-action="ask-lead" ${appState.panel.isSending ? "disabled" : ""} class="${BUTTON}">Ask the Lead</button>
    </div>
    ${appState.panel.askProblem ? `<p id="ask-problem" role="alert" class="field-problem">${escapeHtml(appState.panel.askProblem)}</p>` : ""}`;
}

async function askLead() {
  const { panel } = appState;
  const planId = panel.planId;
  const chat = chatOf(planId);
  if (chat === undefined || panel.isSending) return;
  const about =
    panel.kind === "work"
      ? `About the step "${shortTitle(panel.card.title)}", which waits for my decision`
      : "About the finished work, before I bring it into my project";
  const wish =
    (appState.questions.get(questionKey(panel)) ?? "").trim() ||
    "Explain in simple words what was made, what I have to decide, and what you would choose.";
  // The window stays until the Lead has the question. Else what was typed would be lost with it.
  panel.isSending = true;
  panel.askProblem = null;
  showModals();
  const reply = await api.send("POST", `/api/lead-chats/${chat.id}/messages`, { text: `${about}: ${wish}` });
  panel.isSending = false;
  const isOpen = appState.panel === panel; // the user can have closed it meanwhile
  if (!reply.ok) {
    const problem = notAskedText(reply);
    if (!isOpen) return showToast(`${problem} Your question is still in that window.`);
    panel.askProblem = problem;
    showModals();
    const box = document.getElementById("panel-question");
    box?.focus();
    box?.setSelectionRange(box.value.length, box.value.length);
    return document.getElementById("ask-problem")?.scrollIntoView({ block: "nearest" });
  }
  appState.questions.delete(questionKey(panel));
  if (!isOpen) return showToast("The Lead has your question. Its answer comes in the chat.");
  closeModals();
  if (appState.activeChatId !== chat.id || appState.screen !== "work") openChat(chat.id);
  if (appState.layout === "agents") appState.layout = "both";
  renderAll();
  await refresh();
  drawChat(true);
}

// A long change is not shown whole. A file without any room in it is then at least named.
const changeHtml = (panel) => {
  const { cutFiles, files, moreFiles } = panel.difference;
  return `
  ${cutFiles > 0 ? heading("Changed files") + list(files, moreFiles) : ""}
  ${heading("What changes")}${diffView.html(panel)}`;
};

// `said`: from checksChanged, or null. "Passed" is all the user would see otherwise.
const checksBox = (said) =>
  said === null
    ? ""
    : `<div data-checks-changed class="note note-warn">
      <h3 class="note-title"><i data-lucide="alert-triangle"></i>The checks themselves were changed</h3>
      <p>${escapeHtml(said.text)}</p>
      ${list(said.files, 0)}
    </div>`;

// A step that is part of the plan already: only to look at.
function changePanel(panel) {
  const { live, difference, plan } = panel;
  const main = plan.final?.branch ?? "main";
  return {
    body: `
      ${say(`${acceptedBy(live)}.`)}
      ${checksBox(checksOfStep(live))}
      ${changeWarnings(difference).map(warning).join("")}
      ${changeHtml(panel)}`,
    note:
      plan.final?.state === "merged"
        ? `You can only look at this. It is in ${main}.`
        : `You can only look at this. It is part of the plan, and not in ${main}.`,
    buttons: "",
  };
}

// The Lead's reason can be long and have several lines.
const whyHtml = ({ asks, statusLine }) =>
  asks
    ? `<div class="note note-warn"><h3 class="note-title">Why you decide this one</h3><p class="whitespace-pre-wrap">${escapeHtml(asks)}</p></div>`
    : say(statusLine);

function workPanel(panel) {
  const { card, live, difference, planId, isOver, loadProblem } = panel;
  const { title } = card;
  if (difference === null) {
    if (loadProblem === null)
      return { title, body: renderPixelLoader("Loading the change..."), note: "", buttons: "" };
    const note = "To try again, close this window and open it once more.";
    return { title, body: warning(loadProblem), note, buttons: "" };
  }
  if (isOver) return { title, ...changePanel(panel) };
  const warnings = changeWarnings(difference);
  const needsLook = live.checkFiles.length > 0 || warnings.length > 0;
  return {
    title,
    body: `
      ${whyHtml(card)}
      ${checksBox(checksOfStep(live))}
      ${warnings.map(warning).join("")}
      ${answersHtml(stepAnswers(live, difference.files.length + difference.moreFiles, warnings.length > 0))}
      ${askBox(planId)}
      ${fold(panel, "technical", "Technical details: every line that changes", changeHtml(panel), needsLook || diffView.hasNotes(panel))}
      ${heading("Send back with a note")}
      ${noteBox()}`,
    note: "Approving does not touch your project yet.",
    buttons: diffView.sendButton(panel, panelButton) + panelButton("approve-work", "Approve", true),
  };
}

// What two agents wrote to each other. Their words are only shown: nothing in them can do anything.
function talkPanel({ runId, talkKey }) {
  const run = findRun(runId);
  const talk = run && talksOf(run).find(({ key }) => key === talkKey);
  const messages = (talk?.messages ?? []).map(
    (message) => `
      <li class="message">
        <div class="message-head"><span>${escapeHtml(headline(run, message))}</span><span class="shrink-0">${escapeHtml(timeAgo(message.timestamp))}</span></div>
        ${say(message.text)}
        ${replyLine(message) === null ? "" : `<p class="small-print">${escapeHtml(replyLine(message))}</p>`}
      </li>`,
  );
  return {
    title: "Messages between agents",
    body: `<ul class="rows">${messages.join("")}</ul>`,
    note: "Agents can only tell each other things. They cannot approve work or change what another one may do.",
    buttons: "",
  };
}

// With Auto on, this is where the user first sees what the Lead accepted.
const stepLine = ({ id, number, goal, said, canSee, changesChecks }) => `
  <li class="line-step">
    <span class="step-number">${number}</span>
    <div class="is-wide">
      <div class="plan-name">${escapeHtml(shortTitle(goal))}</div>
      <div class="line-about"><span>${escapeHtml(said)}</span>${changesChecks ? '<span class="text-amber">Changed the checks</span>' : ""}</div>
    </div>
    ${canSee ? `<button type="button" data-action="open-change" data-task-id="${escapeHtml(id)}" aria-label="See the change of step ${number}" ${appState.panel.isSending ? "disabled" : ""} class="btn btn-sm btn-quiet">See the change</button>` : ""}
  </li>`;

function stepsHtml(plan) {
  const steps = finalSteps(plan);
  if (steps.length === 0) return "";
  return `${heading("Steps")}<ol class="rows">${steps.map(stepLine).join("")}</ol>`;
}

// For someone who wants to see it in git.
function contentsHtml({ contents, mainSince }, main) {
  const commits = (items, more) =>
    heading("Commits") +
    list(
      items.map((c) => c.subject + (c.notFromPlan ? "  (not made by this plan)" : "")),
      more,
    );
  const files = (items, more) =>
    heading("Files") +
    list(
      items.map((f) => f.path + (f.notFromPlan ? "  (not from this plan)" : "")),
      more,
    );
  return `
    ${contents ? files(contents.files, contents.moreFiles) + commits(contents.commits, contents.moreCommits) : ""}
    ${
      mainSince?.commits.length > 0
        ? heading(`New in ${main} since the plan began`) +
          list(
            mainSince.commits.map((c) => c.subject),
            mainSince.moreCommits,
          )
        : ""
    }`;
}

function finalPanel(panel) {
  const { plan, planId } = panel;
  const { final } = plan;
  const main = final.branch ?? "main";
  const { contents, mainSince } = final;
  const isWaiting = final.state === "waiting_for_ok";
  const canFix = isWaiting || final.state === "failed";
  const changed = checksChanged(plan);
  const strangers = strangersText(final);
  const news = mainNews(final);
  const preview =
    (final.candidate ?? final.planTip) === null
      ? ""
      : `<button type="button" data-action="open-preview" data-id="${escapeHtml(planId)}" class="${BUTTON}">Open preview</button>`;
  return {
    title: isWaiting ? `Bring this plan into ${main}?` : "The whole plan",
    body: `
      ${checksBox(changed)}
      ${final.reason ? warning(final.reason) : ""}
      ${isWaiting && contents === null ? warning("Could not list what changes. Close this window and open it again to retry.") : ""}
      ${strangers === null ? "" : warning(strangers)}
      ${answersHtml(planAnswers(plan, final, changed !== null))}
      ${news === null ? "" : say(news)}
      ${final.findings ? heading("What was found") + pre(escapeHtml(final.findings)) : ""}
      ${stepsHtml(plan)}
      ${contents || mainSince?.commits.length > 0 ? fold(panel, "technical", "Technical details: files and commits", contentsHtml(final, main), strangers !== null) : ""}
      ${canFix ? askBox(planId) : ""}
      ${canFix ? heading(final.findings ? "Anything to add? (you can leave this empty)" : "Something not right? Say what to change") + noteBox() : ""}`,
    note: isWaiting ? `This changes ${main} of your project on this computer. Nothing is pushed.` : "",
    buttons: isWaiting
      ? panelButton("drop", "Drop the plan") +
        preview +
        panelButton("fix-plan", "Ask for a change") +
        panelButton("merge", `Bring into ${escapeHtml(main)}`, true, contents === null)
      : preview +
        (canFix
          ? panelButton("fix-plan", final.findings ? "Fix these problems" : "Ask for a change", true)
          : ""),
  };
}

// Windows with only a few words in them.
const SLIM = ["secret", "undo", "go-on", "continue", "give", "github", "history", "report"];

function renderPanel(mount) {
  const { panel } = appState;
  if (panel.kind === "undo") readUndo(panel);
  const draw = {
    plan: planWindow.planPanel,
    edit: planWindow.editPanel,
    work: workPanel,
    final: finalPanel,
    secret: notSecretPanel,
    undo: undoPanel,
    "go-on": goOnPanel,
    continue: continuePanel,
    talk: talkPanel,
    give: giveWindow.draw,
    github: github.windowOf,
    history: decisions.windowOf,
    log: stepLog.windowOf,
    report: report.windowOf,
  }[panel.kind];
  const { title: name, body, note, buttons, close } = draw(panel, panelButton);
  // A step has its name in the first line of its goal.
  const { title, rest } = panel.kind === "work" ? headingOf(name) : { title: name, rest: "" };
  const hasFoot = panel.problem || note || close || buttons;
  mount.innerHTML = `
    <div data-action="close-modals" class="backdrop" role="dialog" id="dialog" tabindex="-1" aria-modal="true" aria-label="${escapeHtml(name)}">
      <div data-stop-prop="true" data-window="panel" data-style="${modalStyle("panel")}" class="window ${SLIM.includes(panel.kind) ? "window-slim" : "window-wide"}">${modalHandles("panel")}
        <header class="window-head">
          ${panel.back ? `<button type="button" data-action="close-modals" class="btn btn-sm btn-quiet window-back"><i data-lucide="chevron-left"></i>${panel.backLabel ?? "Back to the whole plan"}</button>` : ""}
          <h2 title="${escapeHtml(name)}">${escapeHtml(title)}</h2>
          <span class="grow"></span>
          <button type="button" data-action="close-modals" class="icon-btn" aria-label="Close"><i data-lucide="x"></i></button>
        </header>
        <div id="panel-body" class="window-body">${rest ? `<p class="window-rest" title="${escapeHtml(rest)}">${escapeHtml(rest)}</p>` : ""}${body}</div>
        ${
          hasFoot
            ? `<footer class="window-foot">
          ${panel.problem ? `<p role="alert" class="note note-bad foot-problem">${escapeHtml(panel.problem)}</p>` : ""}
          ${note ? `<p class="foot-note">${escapeHtml(note)}</p>` : ""}
          <div class="foot-buttons">${close ? `<button type="button" data-action="close-modals" class="${BUTTON}">${close}</button>` : ""}${buttons}</div>
        </footer>`
            : ""
        }
      </div>
    </div>`;
  // Drawing it anew must not send a long window back to its top.
  applyStyles(mount); // its size decides how far it can scroll
  const scroller = document.getElementById("panel-body");
  scroller.scrollTop = panel.scrollTop ?? 0;
  scroller.addEventListener("scroll", () => (panel.scrollTop = scroller.scrollTop));
  keepFolds(mount, panel);
  planWindow.attach(panel, mount.firstElementChild);
  giveWindow.attach(panel);
  github.attach(panel);
  document.getElementById("panel-note")?.addEventListener("input", (e) => (panel.note = e.target.value));
  document
    .getElementById("panel-question")
    ?.addEventListener("input", (e) => appState.questions.set(questionKey(panel), e.target.value));
  document.getElementById("undo-tick")?.addEventListener("change", (e) => {
    panel.ticked = e.target.checked ? panel.shown.candidate : null;
    showModals();
  });
}

// The newest state of the undo. The window keeps what it drew, because the OK is about exactly that.
function readUndo(panel) {
  const final = findRun(panel.planId)?.plan.final;
  if (final?.undo) panel.shown = final.undo;
  panel.branch = final?.branch ?? panel.branch ?? "main";
}

// The undo checks take a while, so this window follows them. An older refusal no longer fits then.
function followUndo() {
  const { panel } = appState;
  if (panel?.kind !== "undo" || panel.done !== null) return;
  const now = findRun(panel.planId)?.plan.final?.undo;
  if (!now || JSON.stringify(now) === JSON.stringify(panel.shown)) return;
  if (!panel.isSending) panel.problem = null;
  showModals();
}

function showModals() {
  renderModals();
  paint();
}

function openPanel(panel) {
  appState.panel = { note: "", problem: null, askProblem: null, isSending: false, ...panel };
  showModals();
}

// The change of one step. `isOver`: it is accepted, so there is nothing to decide. `back`: the window that
// comes back when this one is closed.
async function openWork(run, card, { isOver = false, back = null } = {}) {
  const live = run.plan.liveTasks.find((task) => task.id === card.id);
  const about = { planId: run.id, plan: run.plan, card, live };
  openPanel({ kind: "work", ...about, isOver, back, difference: null, loadProblem: null });
  const { panel } = appState;
  const reply = await api.get(`/api/tasks/${card.id}/difference`);
  if (appState.panel !== panel) return; // closed meanwhile
  if (reply.ok) panel.difference = reply.data;
  else panel.loadProblem = `The change could not be loaded: ${reply.error}`;
  showModals();
}

// From the window of the whole plan. That one is kept, with all that was typed in it.
function openChange({ dataset: { taskId } }) {
  const back = appState.panel;
  const run = findRun(back?.planId);
  const card = run?.tasks.find(({ id }) => id === taskId);
  if (card !== undefined) void openWork(run, card, { isOver: true, back });
}

// The user closed the window: back to the one it was opened from, if any.
function closeWindow() {
  const { panel } = appState;
  if (!panel?.back) return closeModals();
  appState.panel = panel.back;
  showModals();
  planWindow.follow();
  const opener =
    panel.kind === "edit"
      ? '[data-op="change-steps"]'
      : `[data-action="open-change"][data-task-id="${CSS.escape(panel.card.id)}"]`;
  document.querySelector(`#modal-mount ${opener}`)?.focus({ preventScroll: true });
}

// One press, one request. A refusal stays in the window, the data is loaded again, and nothing is ever
// sent a second time by itself.
async function sendFromWindow(panel, path, body, onDone) {
  panel.isSending = true;
  panel.problem = null;
  showModals();
  const reply = await api.send("POST", path, body);
  await refresh();
  panel.isSending = false;
  if (reply.ok) onDone(reply.data);
  else if (appState.panel === panel) panel.problem = refusalText(reply);
  else showToast(`That did not work: ${refusalText(reply)}`);
  showModals();
}

function closePanel(panel) {
  if (appState.panel === panel) appState.panel = null;
}

function liveTask(runId, taskId) {
  return findRun(runId)?.plan.liveTasks?.find((task) => task.id === taskId);
}

async function sayNotSecret(panel) {
  const body = notSecretBody(panel.secrets);
  if (body === null) return;
  await sendFromWindow(panel, `/api/tasks/${panel.taskId}/not-secret`, body, () => closePanel(panel));
  // Refused: show what is found now, so the next press is about that.
  if (appState.panel !== panel) return;
  panel.secrets = liveTask(panel.runId, panel.taskId)?.secrets ?? panel.secrets;
  showModals();
}

function undoAction(panel, op) {
  const request = undoRequest(op, panel.shown, panel.ticked);
  if (request === null) return;
  const url = `/api/plans/${panel.planId}${request.path}`;
  void sendFromWindow(panel, url, request.body, (data) => {
    if (op !== "undo" && op !== "undo-anyway") return;
    panel.done = { branch: data.branch, leftover: data.leftover };
    // A window that was closed meanwhile cannot name the files that are left.
    if (appState.panel !== panel) showWarning({ data });
  });
}

function goOn(panel) {
  void sendFromWindow(panel, "/api/allowance/ignore", undefined, () => closePanel(panel));
}

async function continueWork() {
  if (appState.isContinuing || api === null || appState.allowance?.pause) return;
  appState.isContinuing = true;
  renderAllowanceBar();
  openPanel({ kind: "continue", result: null });
  const { panel } = appState;
  await sendFromWindow(panel, "/api/continue", undefined, (data) => {
    panel.result = continueSummary(data, appState.runs);
    if (appState.panel !== panel) showToast(panel.result.text);
  });
  appState.isContinuing = false;
  renderAllowanceBar();
  paint();
}

function attachLimits() {
  const form = appState.limits;
  if (form === null) return;
  for (const input of document.querySelectorAll("#modal-mount input[data-window]")) {
    const field = form.draft[input.dataset.window];
    if (input.type === "checkbox") {
      input.addEventListener("change", () => {
        field.off = input.checked;
        showModals();
      });
    } else {
      input.addEventListener("input", () => (field.text = input.value));
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") void saveLimits();
      });
    }
  }
}

async function saveLimits() {
  const form = appState.limits;
  const { allowance } = appState;
  if (form === null || allowance === null || form.isSending) return;
  const read = limitsFrom(form.draft);
  form.problem = read.ok ? null : read.problem;
  if (!read.ok) return showModals();
  const stops = stopsNow(allowance, read.limits);
  if (stops && !window.confirm(STOPS_NOW)) return;
  form.isSending = true;
  showModals();
  const reply = await api.send("PUT", "/api/allowance/limits", read.limits);
  form.isSending = false;
  if (reply.ok) {
    appState.allowance = reply.data;
    form.draft = draftOf(reply.data.limits);
    // The server keeps an earlier "Go on anyway", so a reached limit does not always pause.
    showToast(
      stops && reply.data.pause === null
        ? "Saved. Nothing is paused: you may have pressed Go on anyway, which counts until the allowance starts anew."
        : "Limits saved.",
    );
  } else {
    form.problem = refusalText(reply);
    if (!appState.settingsOpen) showToast(`The limits were not saved: ${form.problem}`);
  }
  await refresh();
  renderAllowanceBar();
  showModals();
}

// The decision is sent with what was on screen (revision, commit or candidate). The server refuses it if
// that has changed since.
async function panelAction(op) {
  const { panel } = appState;
  if (panel === null || panel.isSending) return;
  if (panel.kind === "secret") return void sayNotSecret(panel);
  if (panel.kind === "undo") return undoAction(panel, op);
  if (panel.kind === "go-on") return goOn(panel);
  if (panel.kind === "github") return void github.press(panel);
  if (planWindow.panelAction(panel, op) || giveWindow.panelAction(panel, op)) return;
  const { plan, card, difference } = panel;
  const final = plan?.final;
  const planUrl = `/api/plans/${panel.planId ?? plan?.id}`;
  const decisions = {
    reject: () => api.send("POST", `${planUrl}/reject`, { revision: plan.revision }),
    approve: () => approvePlan(plan.id, plan.revision),
    "approve-start": async () => {
      const approved = await approvePlan(plan.id, plan.revision);
      if (!approved.ok) return approved;
      const started = await api.send("POST", `${planUrl}/start`);
      // Approved is approved: say so, and the card offers Start again.
      if (!started.ok) showToast(`Approved, but not started: ${started.error}`);
      return started.ok ? started : approved; // `started` says if the agents have to wait
    },
    "approve-work": () => api.send("POST", `/api/tasks/${card.id}/approve`, { commit: difference.commit }),
    "send-back": () =>
      diffView.sendBack(panel, (note) =>
        api.send("POST", `/api/tasks/${card.id}/send-back`, { commit: difference.commit, note }),
      ),
    "fix-plan": () => api.send("POST", `${planUrl}/fix`, { commit: final.planTip, note: panel.note }),
    merge: () => api.send("POST", `${planUrl}/merge`, { candidate: final.candidate }),
    drop: () => dropPlan(panel.planId, final),
  };
  const decide = new Map(Object.entries(decisions)).get(op);
  if (decide === undefined) return;
  panel.isSending = true;
  panel.problem = null;
  showModals();
  const reply = await decide();
  // The window closes when the screen behind it is up to date, so nobody can decide the same thing twice.
  if (reply.ok) await refresh();
  panel.isSending = false;
  if (reply.ok) {
    if (appState.panel === panel) appState.panel = null;
    showWarning(reply);
  } else {
    // A window that was closed meanwhile cannot show it.
    if (appState.panel === panel) panel.problem = refusalText(reply);
    else showToast(`That did not work: ${refusalText(reply)}`);
    void refresh();
  }
  showModals();
}

function showWarning(reply) {
  const text = replyWarning(reply.data);
  if (text !== null) showToast(text);
}

async function dropPlan(planId, final) {
  if (!window.confirm("Give this plan up? Its work will not go into the main branch.")) {
    return { ok: false, error: "Not dropped." };
  }
  return api.send("POST", `/api/plans/${planId}/drop`, { commit: final.planTip });
}

async function taskAction(runId, taskId, op) {
  const run = findRun(runId);
  const card = run?.tasks.find((t) => t.id === taskId);
  if (card === undefined) return;
  const { plan } = run;
  if (op === "open-plan") return planWindow.open(plan);
  if (op === "open-work") return openWork(run, card);
  if (op === "open-change") return openWork(run, card, { isOver: true });
  if (op === "open-final") return openPanel({ kind: "final", plan, planId: plan.id });
  if (op === "open-preview") return openPreview(plan.id);
  if (op === "open-pr") return github.openPullRequest(plan.id);
  if (op === "give") return giveWindow.open(run.id, taskId);
  if (op === "check-secret") {
    const secrets = liveTask(run.id, taskId)?.secrets;
    return secrets ? openPanel({ kind: "secret", runId: run.id, taskId, secrets }) : undefined;
  }
  if (op === "open-undo") {
    return openPanel({ kind: "undo", planId: plan.id, shown: plan.final.undo, ticked: null, done: null });
  }

  const key = `${run.id}/${taskId}`;
  if (appState.busy.has(key)) return;
  if (
    op === "cancel" &&
    !window.confirm(`Cancel "${shortTitle(card.title)}" for good? Its folder is removed.`)
  )
    return;
  const paths = new Map([
    ["start", `/api/plans/${plan.id}/start`],
    ["check-plan", `/api/plans/${plan.id}/check`],
    ["fix-plan", `/api/plans/${plan.id}/fix`],
    ["fix-task", `/api/tasks/${taskId}/fix`],
    ["go-on-task", `/api/tasks/${taskId}/go-on`],
    ["stop-check-plan", `/api/plans/${plan.id}/stop-check`],
    ["stop-undo", `/api/plans/${plan.id}/undo/stop-check`],
    ...["stop", "retry", "check", "cancel"].map((name) => [name, `/api/tasks/${taskId}/${name}`]),
  ]);
  if (op !== "drop-plan" && !paths.has(op)) return;
  const bodies = new Map([
    ["fix-plan", { commit: plan.final?.planTip, note: "" }],
    ["fix-task", { note: "" }],
  ]);
  appState.busy.add(key);
  renderScreen();
  const reply =
    op === "drop-plan"
      ? await dropPlan(plan.id, plan.final)
      : await api.send("POST", paths.get(op), bodies.get(op));
  appState.busy.delete(key);
  if (!reply.ok) showToast(refusalText(reply));
  else showWarning(reply);
  await refresh();
  renderScreen();
}

const shownKey = () => JSON.stringify([appState.activeChatId, appState.activeRunId]);

// A preview belongs to the chat and run it was opened over. News about the same ones leaves it alone.
function dropStalePreview() {
  if (appState.preview !== null && appState.preview.over !== shownKey()) appState.preview = null;
}

// A preview opens beside the chat of its plan, wherever the button was pressed: in the office, for example.
function showPlan(planId) {
  const chatId = chatOf(planId)?.id ?? null;
  const isOpen = chatId === null ? appState.activeRunId === planId : appState.activeChatId === chatId;
  if (isOpen) appState.screen = "work";
  else if (chatId === null) openRun(planId);
  else openChat(chatId);
}

// Asks the server each time: it knows the newest version, and starts a preview that has ended again.
async function openPreview(planId) {
  if (api === null) return;
  closeModals();
  showPlan(planId);
  const mine = { planId, status: "opening", opened: Date.now(), over: shownKey() };
  appState.preview = mine;
  showBoard();
  renderAll();
  const reply = await api.send("POST", `/api/plans/${planId}/preview`);
  if (appState.preview !== mine) return; // closed meanwhile, or another one was opened
  const isOpen = reply.ok && isPreviewUrl(reply.data.url);
  const reason = reply.ok ? "The preview could not be opened." : reply.error;
  appState.preview = isOpen
    ? { ...mine, status: "open", ...reply.data }
    : { ...mine, status: "problem", reason };
  renderAll();
}

function closePreview() {
  appState.preview = null;
  renderAll();
}

const getLook = () => TEMPLATE_LOOKS.find((t) => t.id === appState.team?.templateId) ?? TEMPLATE_LOOKS[0];

function chooseTeam() {
  if (appState.templates.length === 0) return;
  closeModals();
  openTeamPicker({
    templates: appState.templates,
    team: appState.team,
    onTalk() {
      const text = appState.promptText;
      setPrompt("");
      composer.move("home", "new");
      justChat.openNew(text);
    },
    onDone(_result, team) {
      appState.team = team;
      renderAll();
      // Someone who has said already what they want goes straight on to the chat.
      if (canSubmitGoal()) return void submitGoal();
      document.getElementById("goal-prompt")?.focus();
    },
  });
}

async function submitGoal() {
  if (!canSubmitGoal() || appState.isSubmittingGoal || api === null) return;
  const text = appState.promptText.trim() || ONLY_FILES;
  const files = [...composer.files()];
  if (appState.team === null) return chooseTeam();
  appState.isSubmittingGoal = true;
  appState.homeProblem = null;
  renderAll();
  const shaped = appState.team;
  const { template, ...team } = teamResult(shaped);
  const reply = await api.send("POST", "/api/lead-chats", {
    ...{ text, template, team },
    ...{ planMode: appState.isHomePlanMode, files: files.map(({ id }) => id) },
  });
  appState.isSubmittingGoal = false;
  if (!reply.ok) {
    appState.homeProblem = reply.error;
    return renderAll();
  }
  setPrompt("");
  composer.take("home", files);
  saveTeam(shaped); // only now: the server refuses a team with a key or a password in it
  appState.team = null;
  appState.isHomePlanMode = false;
  openChat(reply.data.chatId);
}

// One AI to talk with. Nothing is built from it, so it has nothing to do with the plans.
const justChat = createJustChat({
  api,
  composer: () => composer,
  refresh,
  paint,
  toast: showToast,
  isShown: () => appState.screen === "talk",
  show: () => navigate("talk"),
});

setupChatMenu({
  api,
  toast: showToast,
  refresh,
  redraw: () => {
    renderSidebar();
    paint();
  },
  // What was just put away should not stay open.
  archived: (kind, id) => {
    const isOpen =
      kind === "talk"
        ? appState.screen === "talk" && justChat.openId() === id
        : ["work", "canvas"].includes(appState.screen) && appState.activeChatId === id;
    if (isOpen) navigate("home");
  },
});

// ---------------------------------------------------------------------------------------------
// The chat with the Lead
// ---------------------------------------------------------------------------------------------
const chatUrl = (path = "") => `/api/lead-chats/${appState.activeChatId}${path}`;

// One request at a time for the open chat. `work` gives the reply; a problem is shown at the message box.
async function chatRequest(work) {
  if (appState.isSendingChat || api === null) return false;
  const id = appState.activeChatId;
  appState.isSendingChat = true;
  appState.chatProblem = null;
  drawChat();
  let reply;
  try {
    reply = await work();
  } finally {
    // Also after an error in here, or the chat would stay locked.
    appState.isSendingChat = false;
    if (!reply?.ok) appState.pendingMessage = null;
    drawChat();
  }
  if (reply.ok) showWarning(reply);
  else {
    const isSameChat = appState.activeChatId === id;
    if (isSameChat) appState.chatProblem = reply.error;
    // The message box may be out of sight by now.
    const isSeen = isSameChat && appState.screen === "work" && appState.layout !== "agents";
    if (!isSeen) showToast(`That did not work: ${reply.error}`);
  }
  await refresh();
  appState.pendingMessage = null;
  drawChat(reply.ok);
  return reply.ok;
}

const planModeNow = () => isPlanMode(appState.planModes.get(appState.activeChatId), appState.chat);
async function sendChat(text, files = []) {
  if (appState.isSendingChat || appState.chat === null) return false;
  appState.pendingMessage = { chatId: appState.activeChatId, text, files };
  const body = { text, planMode: planModeNow(), files: files.map(({ id }) => id) };
  return chatRequest(() => api.send("POST", chatUrl("/messages"), body));
}

// Works out the steps of the newest proposal. What was planned is settled then, so plan mode ends.
async function usePlan() {
  const id = appState.activeChatId;
  if (!(await chatRequest(() => api.send("POST", chatUrl("/plan"))))) return;
  appState.planModes.set(id, false);
  drawChat();
}

function setDraft(id, text) {
  if (text === "") appState.drafts.delete(id);
  else appState.drafts.set(id, text);
  const input = document.getElementById("chat-input");
  if (input === null || appState.screen !== "work" || appState.activeChatId !== id) return;
  input.value = text;
  fitInput(input);
  updateSend(isChatLocked());
}

// The box is empty at once. What could not be sent comes back, before anything written meanwhile.
async function sendDraft() {
  const { activeChatId: id, chat } = appState;
  const text = document.getElementById("chat-input").value.trim();
  const files = [...composer.files()];
  if ((text === "" && files.length === 0) || composer.isUploading()) return;
  if (isChatLocked()) return;
  const isLater = chat.state === "answering" || isOnItsWay();
  if (isLater && !waitWith(id, { text: text || ONLY_FILES, files, planMode: planModeNow() })) return;
  setDraft(id, "");
  composer.take(id, files);
  if (isLater) return drawChat(true);
  if (await sendChat(text || ONLY_FILES, files)) return;
  setDraft(id, joinDrafts(text, appState.drafts.get(id) ?? ""));
  composer.giveBack(id, files);
}

// Written while the Lead still answers (waiting.ts).
const waiting = createWaiting();

function waitWith(id, message) {
  const all = joinWaiting(waiting.get(id), message);
  appState.chatProblem = all === null ? "That is too much to wait. Send it after this answer." : null;
  if (all === null) drawChat();
  else waiting.put(id, all);
  return all !== null;
}

function giveBackWaiting(id) {
  const message = waiting.take(id);
  if (message === undefined) return;
  setDraft(id, joinDrafts(message.text, appState.drafts.get(id) ?? ""));
  composer.giveBack(id, message.files);
}

// After each time the chats were loaded. The user can be somewhere else by then.
async function sendWaiting() {
  for (const id of waiting.ids()) {
    const isHere = id === appState.activeChatId;
    const state = isHere ? appState.chat?.state : appState.chats.find((chat) => chat.id === id)?.state;
    const next = nextFor(state);
    if (next === "wait" || (isHere && appState.isSendingChat)) continue;
    if (next === "give-back") {
      giveBackWaiting(id);
      continue;
    }
    const message = waiting.take(id);
    const { text, files, planMode } = message;
    const body = { text, planMode, files: files.map((file) => file.id) };
    const send = () => api.send("POST", `/api/lead-chats/${id}/messages`, body);
    if (isHere) appState.pendingMessage = { chatId: id, text, files };
    const isSent = isHere ? await chatRequest(send) : (await send()).ok;
    if (isSent) continue;
    waiting.put(id, message);
    giveBackWaiting(id);
    if (!isHere) showToast("A message that waited could not be sent. It is in its chat again.");
  }
}

async function approvePlan(planId, revision) {
  const reply = await api.send("POST", `/api/plans/${planId}/approve`, { revision });
  // It can be an earlier version, while the steps shown are of the newer one that failed.
  if (reply.ok && getActiveSummary()?.planIds.includes(planId)) appState.activeRunId = planId;
  const plan = findRun(planId)?.plan;
  return reply.ok || !plan ? reply : { ...reply, error: approvalText(reply, plan) };
}

// Start: approves exactly the version on the card, then lets the agents begin.
async function startPlan(planId, revision) {
  const approved = await approvePlan(planId, revision);
  if (!approved.ok) return approved;
  const started = await api.send("POST", `/api/plans/${planId}/start`);
  if (started.ok) notices.offer();
  return started.ok ? started : { ok: false, error: `Approved, but not started: ${started.error}` };
}

// The user agreed to what the Lead wants corrected. Finished work goes back to its own agent; anything else
// is a new try, or one more step for the whole work.
function sendFix(planId, taskId) {
  // The chat or the plan can have changed since the button was drawn.
  const fix = appState.chat?.turns.at(-1)?.answer?.fix;
  const plan = findRun(planId)?.plan;
  const task = plan?.liveTasks?.find(({ id }) => id === taskId);
  if (!fix || (taskId ? !task : !plan?.final)) {
    return { ok: false, error: "There is nothing to fix here any more." };
  }
  const { note } = fix;
  if (!taskId) return api.send("POST", `/api/plans/${planId}/fix`, { commit: plan.final.planTip, note });
  return task.status === "review"
    ? api.send("POST", `/api/tasks/${taskId}/send-back`, { commit: task.submittedCommit, note })
    : api.send("POST", `/api/tasks/${taskId}/fix`, { note });
}

function chatOp({ op, runId, taskId, revision }) {
  if (appState.screen === "talk") return justChat.resend(); // the only button there
  if (op === "send-fix") return void chatRequest(() => sendFix(runId, taskId));
  if (op === "change") return document.getElementById("chat-input")?.focus();
  if (op === "edit-step") return planWindow.openEdit(findRun(runId).plan, taskId);
  if (op === "start-plan") {
    // Typed and not saved: the agents would start without it.
    if (planWindow.hasUnsaved(runId)) return planWindow.open(findRun(runId).plan);
    return void chatRequest(() => startPlan(runId, Number(revision)));
  }
  if (op === "retry-plan") return void usePlan();
  if (op === "resend") {
    const { text, files = [] } = appState.chat.turns.at(-1);
    return void sendChat(text, files);
  }
  if (op === "show-run") {
    appState.activeRunId = runId;
    appState.preview = null;
    showBoard();
    return renderAll();
  }
  if (op === "open-report") {
    return void report.open({
      dataset: { id: runId, title: shortTitle(findRun(runId)?.title ?? "this job") },
    });
  }
  void taskAction(runId, taskId, op);
}

const openReport = (id) =>
  void report.open({ dataset: { id, title: shortTitle(findRun(id)?.title ?? "this job") } });

function drawChat(toEnd = false) {
  if (appState.screen !== "work" || document.getElementById("chat-items") === null) return;
  const { chat, isSendingChat } = appState;
  // Once the server knows the message, the chat has it itself.
  const { pendingMessage } = appState;
  const isHere = pendingMessage?.chatId === appState.activeChatId && chat?.state !== "answering";
  const message = isHere ? { text: pendingMessage.text, files: pendingMessage.files } : null;
  const turns = chat?.turns.length ?? 0;
  const items = chat === null ? [] : chatItems(chat, appState.runs);
  const later = waiting.get(appState.activeChatId);
  const shown = withPending(items, turns, message);
  if (later !== undefined) shown.push({ kind: "waiting", key: "waiting", ...later });
  updateChat(shown, {
    toEnd,
    canWait: true,
    isAnswering: chat?.state === "answering" || message !== null,
    isSending: (isSendingChat && message === null) || chat === null,
    problem: appState.chatProblem,
    planMode: planModeNow(),
    boardRunId: isBoardShown() ? appState.activeRunId : null,
    guess: (steps) => guessText(appState.usualStep, steps),
    isBusy: (runId, taskId) => isSendingChat || appState.busy.has(`${runId}/${taskId}`),
  });
  paint();
}

function attachChat() {
  const id = appState.activeChatId;
  const input = document.getElementById("chat-input");
  fitInput(input);
  followScroll();
  composer.attach();
  input.addEventListener("input", () => {
    appState.drafts.set(id, input.value);
    fitInput(input);
    updateSend(isChatLocked());
  });
  input.addEventListener("keydown", (e) => {
    // While a word is being composed (for example in Hindi or Japanese), Enter only accepts the word.
    if (e.isComposing) return;
    if (!e.altKey && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
      const sent = (appState.chat?.turns ?? []).map(({ text }) => text);
      const earlier = recall(sent, input.value, e.key);
      if (earlier !== null) {
        e.preventDefault();
        return setDraft(id, earlier);
      }
    }
    if (e.key !== "Enter" || e.shiftKey) return;
    e.preventDefault();
    void sendDraft();
  });
}

// The frame around the chat and the steps. Made once and then only filled, so the message box, its
// cursor and the scroll position stay as they are.
function renderWorkspace() {
  const mount = document.getElementById("screen-mount");
  const wanted = appState.activeChatId ?? "none";
  const isNew = document.getElementById("workspace")?.dataset.chat !== wanted;
  if (isNew) {
    mount.innerHTML = `
      <div id="workspace" data-chat="${escapeHtml(wanted)}" class="flex h-full">
        ${
          appState.activeChatId === null
            ? ""
            : `<section id="chat-pane" data-window="chat" aria-label="Chat" class="chat-pane">
          <div data-drag="move:chat" class="chat-bar"><h2>Chat</h2></div>
          <button id="chat-float" type="button" data-action="toggle-float" data-name="chat" class="icon-btn chat-float"></button>
          ${renderChatShell(appState.drafts.get(appState.activeChatId) ?? "")}${floatHandles("chat")}</section>
        <div id="chat-splitter" data-drag="pane:chat" class="tessera-splitter" role="separator" aria-orientation="vertical" aria-label="Width of the chat" tabindex="0"></div>`
        }
        <section id="board-mount" aria-label="Agents" class="h-full min-w-0 flex-1"></section>
        <section id="preview-mount" data-window="preview" aria-label="Preview" class="hidden h-full min-w-0 flex-1 flex-col"></section>
      </div>`;
    if (appState.activeChatId !== null) attachChat();
  }
  applyLayout();
  renderBoard();
  drawChat(isNew);
}

// In a narrow window there is no room for two things side by side.
const narrow = window.matchMedia("(max-width: 760px)");
const layoutNow = () => (narrow.matches && appState.layout === "both" ? "chat" : appState.layout);

// A chat that floats leaves its place to the agents, also when only the chat was asked for.
const isBoardShown = () =>
  (layoutNow() !== "chat" || appState.activeChatId === null || isFloating("chat")) &&
  (appState.preview === null || isFloating("preview") || layoutNow() === "chat");

function applyLayout() {
  const pane = document.getElementById("chat-pane");
  const layout = pane === null ? "agents" : layoutNow();
  const { preview } = appState;
  const previewMount = document.getElementById("preview-mount");
  keepFocus("preview-mount", () => drawPreview(previewMount, preview));
  const isPreviewShown = preview !== null && layout !== "chat";
  const previewFloats = isPreviewShown && isFloating("preview");
  drawFloat("preview", previewFloats);
  previewMount.classList.toggle("hidden", !isPreviewShown);
  previewMount.classList.toggle("flex", isPreviewShown);
  document.getElementById("board-mount").classList.toggle("hidden", !isBoardShown());
  if (pane === null) return;
  const log = document.getElementById("chat-log");
  const top = log.scrollTop;
  pane.classList.toggle("hidden", layout === "agents");
  const floats = isFloating("chat") && layout !== "agents";
  const isBeside = layout === "both" && !floats;
  pane.classList.toggle("flex-1", layout === "chat" && !floats);
  pane.classList.toggle("shrink-0", isBeside);
  document.getElementById("chat-splitter").classList.toggle("hidden", !isBeside);
  const floatLabel = floats ? "Put the chat back" : "Let the chat float over the page";
  draw(
    document.getElementById("chat-float"),
    `<i data-lucide="${floats ? "minimize-2" : "maximize-2"}"></i><span class="sr-only">${floatLabel}</span>`,
  );
  document.getElementById("chat-float").title = floatLabel;
  drawFloat("chat", floats);
  if (isBeside) drawPane("chat");
  if (log.scrollTop !== top) log.scrollTop = top;
}

// Makes room for the steps, when only the chat is there.
function showBoard() {
  if (layoutNow() === "chat") appState.layout = narrow.matches ? "agents" : "both";
}

// ---------------------------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------------------------
let shownText = ""; // what is on screen, to draw again only when something changed
let refreshing = null;
let isRefreshWanted = false;

// Only an approved plan has more to tell than the list does. These ones do not change any more; a merged
// one still can, because it can be taken out again.
const isSettled = (run) =>
  run.plan.liveTasks !== undefined && ["undone", "dropped"].includes(run.plan.final?.state);

async function loadChats() {
  const id = appState.activeChatId;
  const [chats, chat] = await Promise.all([
    api.get("/api/lead-chats"),
    id === null ? null : api.get(`/api/lead-chats/${id}`),
  ]);
  if (chats.ok) appState.chats = chats.data;
  if (chat === null || id !== appState.activeChatId) return; // another chat was opened meanwhile
  if (chat.ok) appState.chat = chat.data;
  else if (appState.chat === null) appState.chatProblem = chat.error;
}

// The list of plans is short, so an older chat's plans are asked for one by one.
const missingPlanIds = (plans) =>
  (getActiveSummary()?.planIds ?? []).filter((id) => !plans.some((plan) => plan.id === id));

// The steps shown are of the newest plan of the open chat, until the user picks another one.
let followedPlanId;
function followNewestPlan() {
  const newest = getActiveSummary()?.planIds.at(-1);
  if (newest === undefined || newest === followedPlanId) return;
  followedPlanId = newest;
  appState.activeRunId = newest;
}

async function loadAgents() {
  // Together, because a switch or another Lead changes both.
  const [agents, usage] = await Promise.all([api.get("/api/agents"), api.get("/api/usage/tools")]);
  if (agents.ok) appState.agents = agents.data;
  if (usage.ok) appState.usage = usage.data;
  appState.hasUsageFailed = !usage.ok;
}

async function loadPlans() {
  await Promise.all([loadChats(), justChat.load()]);
  const [plans, allowance, approval, agentsAtOnce, autoPick] = await Promise.all(
    ["/api/plans?limit=20", "/api/allowance", "/api/approval", "/api/agents-at-once", "/api/auto-pick"].map(
      (path) => api.get(path),
    ),
  );
  if (!plans.ok) return;
  if (allowance.ok) appState.allowance = allowance.data;
  if (approval.ok) appState.approvalMode = approval.data.mode;
  if (agentsAtOnce.ok) appState.agentsAtOnce = agentsAtOnce.data;
  if (autoPick.ok) appState.autoPick = autoPick.data.on;
  const older = await Promise.all(
    missingPlanIds(plans.data).map((id) => findRun(id)?.plan ?? api.get(`/api/plans/${id}`)),
  );
  const all = [
    ...plans.data,
    ...older.flatMap((found) => ("ok" in found ? (found.ok ? [found.data] : []) : [found])),
  ];
  const details = await Promise.all(
    all.map(async (plan) => {
      const known = findRun(plan.id);
      if (plan.status !== "approved") return plan;
      if (known && isSettled(known) && known.id !== appState.activeRunId) return known.plan;
      const reply = await api.get(`/api/plans/${plan.id}`);
      return reply.ok ? reply.data : (known?.plan ?? plan);
    }),
  );
  // During a pause the Lead cannot look either, and it is no use to press Start.
  const leadDecides = appState.approvalMode === "auto" && !appState.allowance?.pause;
  const runs = details.map((plan) => runFromPlan(plan, { leadDecides }));
  appState.runs = runs;
  followNewestPlan();
  appState.isLoaded = true;
}

// One at a time; what arrives meanwhile leads to exactly one more. Resolves when all of it is on screen.
function refresh() {
  if (api === null) return Promise.resolve();
  isRefreshWanted = true;
  refreshing ??= refreshNow().finally(() => (refreshing = null));
  return refreshing;
}

// Every job that came into a project says a little more about what a step takes.
let jobsJudged = -1;
async function loadUsualStep() {
  const merged = appState.runs.filter(({ plan }) => plan.final?.state === "merged").length;
  if (merged === jobsJudged) return;
  const reply = await api.get("/api/usual-step");
  if (!reply.ok) return; // only a guess is missing; the next news asks again
  jobsJudged = merged;
  appState.usualStep = reply.data.usual;
}

async function refreshNow() {
  while (isRefreshWanted) {
    isRefreshWanted = false;
    await Promise.all([loadPlans(), loadAgents(), connectors.refresh()]);
  }
  void sendWaiting();
  await loadUsualStep();
  if (appState.screen === "decisions") void decisions.follow();
  stepLog.follow();
  const { runs, allowance, chats, chat, chatProblem, approvalMode, agentsAtOnce, autoPick } = appState;
  // The note is in here because it changes as time goes by.
  const { usage, hasUsageFailed } = appState;
  const note = [usage === null, hasUsageFailed, usageCards(usage ?? [], allowance?.pause)];
  const text = JSON.stringify([
    appState.usualStep,
    ...[runs, allowance, note, chats, chat, chatProblem, approvalMode, agentsAtOnce, autoPick],
    justChat.shown(),
  ]);
  if (text === shownText) return;
  shownText = text;
  notices.follow(runs, chats);
  renderQuietly();
}

// For news from the server: leaves Home and open windows alone, so nobody is cut off while typing.
function renderQuietly() {
  dropStalePreview();
  renderSidebar();
  renderTopbar();
  renderAllowanceBar();
  if (appState.screen === "work") renderWorkspace();
  if (appState.screen === "canvas") renderCanvas();
  if (appState.screen === "office") renderOffice();
  if (appState.screen === "decisions") renderDecisions();
  const upTo = document.getElementById("agents-up-to"); // only a text, on Home
  if (upTo !== null)
    Object.assign(upTo, { textContent: upToText(appState.agentsAtOnce), title: agentsWhy() });
  if (appState.screen === "talk") justChat.render();
  followUndo();
  planWindow.follow();
  giveWindow.follow();
  paint();
}

function renderScreen() {
  if (appState.screen === "home") renderHomeScreen();
  else if (appState.screen === "talk") justChat.render();
  else if (appState.screen === "canvas") renderCanvas();
  else if (appState.screen === "office") renderOffice();
  else if (appState.screen === "decisions") renderDecisions();
  else renderWorkspace();
  paint();
}

function renderAll() {
  notices.look();
  // The user is where it wanted to bring them.
  if (appState.toastFor !== null && isNewsOpen(appState.toastFor))
    Object.assign(appState, { toast: null, toastFor: null });
  dropStalePreview();
  setReducedMotion(appState.reducedMotion || window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  document.getElementById("app-shell").classList.toggle("reduced-motion", isReducedMotion());
  renderSidebar();
  renderTopbar();
  renderAllowanceBar();
  renderModals();
  renderToast();
  renderScreen();
}

function showToast(text, about = null) {
  Object.assign(appState, { toast: text, toastFor: about });
  renderToast();
  clearTimeout(appState.toastTimer);
  appState.toastTimer = setTimeout(
    () => {
      appState.toast = null;
      renderToast();
    },
    Math.max(6000, text.length * 70),
  ); // a long warning needs longer to read
}

function toggleReducedMotion() {
  appState.reducedMotion = !appState.reducedMotion;
  renderAll();
}

function showWork(chatId, runId, screen = "work") {
  if (chatId !== appState.activeChatId) {
    appState.activeChatId = chatId;
    appState.chat = null;
    appState.chatProblem = null;
    shownText = ""; // the frame is new and empty, so draw it even if the server has no news
  }
  appState.activeRunId = runId;
  appState.selectedTaskId = null;
  navigate(screen);
}

const openRun = (id) => showWork(null, id);

// Brings the user to what a notification was about.
function showNews({ chatId, runId, taskId }) {
  closeModals();
  Object.assign(appState, { toast: null, toastFor: null });
  if (chatId === null) openRun(runId);
  else if (chatId !== appState.activeChatId || !["work", "canvas"].includes(appState.screen))
    openChat(chatId);
  if (runId !== null && runId !== appState.activeRunId) appState.activeRunId = runId;
  if (taskId !== null) {
    if (appState.screen === "work") showBoard();
    showTask(taskId);
  }
  renderAll();
}

// From the decisions to what one of them was about. An old plan is loaded only now.
async function showDecided({ chatId, runId, taskId }) {
  const hasChat = appState.chats.some(({ id }) => id === chatId);
  if (!hasChat && findRun(runId) === undefined)
    return showToast("This plan is so old that it cannot be opened here any more.");
  showNews({ chatId: hasChat ? chatId : null, runId, taskId });
  if (findRun(runId) !== undefined) return;
  await refresh();
  if (appState.activeRunId === runId && appState.selectedTaskId === taskId) showTask(taskId);
}

function openChat(id, screen = "work") {
  const planIds = appState.chats.find((c) => c.id === id)?.planIds ?? [];
  const planId = currentPlanId(planIds, appState.runs);
  followedPlanId = planIds.at(-1);
  showWork(id, planId, screen);
  document.getElementById("chat-input")?.focus();
  void refresh();
}

// The canvas shows the plan of what is open. With nothing open yet: what goes on, or else the newest plan.
function openCanvas() {
  const { chats, runs } = appState;
  if (appState.activeChatId !== null || getActiveRun() !== undefined) return navigate("canvas");
  const planned = chats.filter((chat) => !chat.archived && chatState(chat, runs) !== null);
  const chat = planned.find((one) => !["Done", "Cancelled"].includes(chatState(one, runs))) ?? planned[0];
  if (chat !== undefined) return openChat(chat.id, "canvas");
  showWork(null, runsWithoutChat(chats, runs)[0]?.id ?? null, "canvas");
}

// ---------------------------------------------------------------------------------------------
// Clicks and keys
// ---------------------------------------------------------------------------------------------
function closeModals() {
  appState.commandOpen = false;
  appState.settingsOpen = false;
  connectors.close();
  appState.panel = null;
  renderModals();
}

function openConnect() {
  closeModals();
  Object.assign(appState, { settingsOpen: true, settingsPage: "connect" });
  connectors.open("connect");
  showModals();
}

// For who is new, or when the tool nothing works without is not ready. Never over another window or over
// something the user has begun to write.
async function offerConnect() {
  if (!(await connectors.wantsConnect())) return;
  const isBusy = welcome.isOpen() || appState.commandOpen || appState.settingsOpen || appState.panel !== null;
  const { activeElement: at } = document;
  if (!isBusy && !(at?.matches("input, textarea") && at.value !== "")) openConnect();
}

const welcome = createWelcome({
  onClose: () => void (api !== null && offerConnect()),
  onConnect: () => openConnect(),
});

function openKeys() {
  closeModals();
  Object.assign(appState, { settingsOpen: true, settingsPage: "keys" });
  showModals();
}

function openCommands() {
  connectors.close();
  Object.assign(appState, {
    commandOpen: true,
    settingsOpen: false,
    panel: null,
    commandQuery: "",
    commandCursor: 0,
  });
  showModals();
}

// Pressing an open step closes it again.
function selectTask(id) {
  appState.selectedTaskId = id === appState.selectedTaskId ? null : id;
  renderScreen();
}

function showTask(id) {
  if (appState.selectedTaskId !== id) selectTask(id);
  if (appState.screen === "canvas") showNode(id);
  else showStep(id);
}

// On the canvas the details stand beside the card.
function closeTask() {
  const id = appState.selectedTaskId;
  if (id === null) return;
  selectTask(null);
  focusNode(id);
}

function openSettings() {
  closeModals();
  const limits = appState.allowance?.limits;
  appState.limits = limits ? { draft: draftOf(limits), problem: null, isSending: false } : null;
  Object.assign(appState, { settingsOpen: true, settingsPage: "general" });
  showModals();
}

function foldSidebar() {
  appState.sidebarCollapsed = !appState.sidebarCollapsed;
  renderAll();
}

const ACTIONS = new Map([
  ["toggle-sidebar", () => foldSidebar()],
  ["nav-home", () => navigate("home")],
  ["nav-canvas", () => openCanvas()],
  ["nav-office", () => navigate("office")],
  ["nav-decisions", () => navigate("decisions")],
  ...decisions.actions,
  ...stepLog.actions,
  ...report.actions,
  ...officePage.actions,
  ["go-needs", () => goToNeeds()],
  ["canvas-zoom", (el) => changeZoom(el.dataset.how)],
  ["close-task", () => closeTask()],
  [
    "show-list",
    () => {
      showBoard();
      navigate("work");
    },
  ],
  [
    "set-layout",
    (el) => {
      appState.layout = el.dataset.layout;
      renderAll();
    },
  ],
  ["select-chat", (el) => openChat(el.dataset.id)],
  ["select-run", (el) => openRun(el.dataset.id)],
  ["chat-choice", (el) => void sendChat(el.dataset.text)],
  ["chat-op", (el) => chatOp(el.dataset)],
  ...composer.actions,
  ...boxList.actions,
  ["chat-down", () => goDown()],
  ["chat-copy", (el) => void copyFrom(el)],
  ["chat-send", () => void sendDraft()],
  [
    "chat-plan-mode",
    () => {
      appState.planModes.set(appState.activeChatId, !planModeNow());
      drawChat();
    },
  ],
  [
    "home-plan-mode",
    () => {
      appState.isHomePlanMode = !appState.isHomePlanMode;
      renderHomeScreen();
      paint();
    },
  ],
  // What is typed already comes along.
  [
    "home-talk",
    () => {
      const text = appState.promptText;
      setPrompt("");
      composer.move("home", "new");
      justChat.openNew(text);
    },
  ],
  [
    "chat-take-back",
    () => {
      giveBackWaiting(appState.activeChatId);
      drawChat();
      document.getElementById("chat-input").focus();
    },
  ],
  ["chat-stop", () => void chatRequest(() => api.send("POST", chatUrl("/stop")))],
  ...notices.actions,
  ["show-news", () => showNews(appState.toastFor)],
  ["open-team", chooseTeam],
  ["open-preview", (el) => openPreview(el.dataset.id)],
  ["close-preview", closePreview],
  ["open-change", openChange],
  ...diffView.actions,
  ...justChat.actions,
  ["plan-edit", (el) => planWindow.act(el.dataset)],
  ["ask-lead", () => void askLead()],
  ["set-approval", (el) => void setApproval(el.dataset.mode)],
  [
    "toggle-float",
    ({ dataset: { name } }) => {
      setFloating(name, !isFloating(name));
      renderScreen();
    },
  ],
  ["open-talk", (el) => openPanel({ kind: "talk", runId: appState.activeRunId, talkKey: el.dataset.key })],
  [
    "use-starter",
    (el) => {
      setPrompt(getLook().starters.at(Number(el.dataset.starterIndex)) ?? "");
      renderScreen();
      document.getElementById("goal-prompt")?.focus();
    },
  ],
  ["submit-goal", () => void submitGoal()],
  [
    "select-task",
    (el) => {
      // Who marks a text on the card wants to copy it, not to close the step.
      const isMarking = el.tagName !== "BUTTON" && !document.getSelection().isCollapsed;
      if (!isMarking) selectTask(el.dataset.taskId);
    },
  ],
  ["show-task", (el) => showTask(el.dataset.taskId)],
  ["task-action", (el) => void taskAction(el.dataset.runId, el.dataset.taskId, el.dataset.op)],
  ["panel-action", (el) => void panelAction(el.dataset.op)],
  [
    "toggle-usage",
    () => {
      writeSaved(USAGE_OPEN, isUsageOpen() ? "no" : "yes");
      renderSidebar();
      paint();
    },
  ],
  ["allowance-go-on", () => openPanel({ kind: "go-on" })],
  ["allowance-continue", () => void continueWork()],
  ["save-limits", () => void saveLimits()],
  ["open-command", () => openCommands()],
  ["open-settings", () => openSettings()],
  ["open-connect", () => openConnect()],
  ["open-keys", () => openKeys()],
  [
    "open-welcome",
    () => {
      closeModals();
      welcome.open();
    },
  ],
  ...Object.entries(welcome.actions),
  [
    "settings-page",
    ({ dataset: { page } }) => {
      appState.settingsPage = page;
      if (page === "connectors") connectors.open();
      else connectors.close();
      showModals();
    },
  ],
  ...Object.entries(connectors.actions),
  ...Object.entries(projects.actions),
  ...Object.entries(github.actions),
  [
    "run-command",
    (el) => {
      const item = getCommandItems().at(Number(el.dataset.cmdIndex));
      appState.commandOpen = false;
      item?.exec();
      renderAll();
    },
  ],
  ["toggle-reduced-motion", () => toggleReducedMotion()],
  [
    "set-look",
    (el) => {
      chooseLook(el.dataset.choice);
      renderAll();
    },
  ],
  ["toggle-auto-pick", () => void toggleAutoPick()],
]);

document.addEventListener("click", (e) => {
  const el = e.target.closest("[data-action]");
  if (el === null) {
    if (appState.selectedTaskId !== null && e.target.closest(".board-scroll, .canvas-view")) selectTask(null);
    return;
  }
  // The second click of a double click must not close the window the first one opened, or press a button
  // that has just taken the place of the one clicked. A key press counts as no click (detail 0).
  if (e.detail > 1 && ["close-modals", "panel-action"].includes(el.dataset.action)) return;
  if (el.dataset.action === "close-modals") {
    // A click inside the window also ends up here, because the backdrop is around it.
    if (el === e.target || el.tagName === "BUTTON") closeWindow();
    return;
  }
  ACTIONS.get(el.dataset.action)?.(el);
});

for (const name of ["click", "auxclick"]) {
  document.addEventListener(name, (e) => {
    if (e.target.closest?.("[data-other-page]")) openOtherPage(e, STUDIO);
  });
}

// The sidebar is drawn again and again, so its box is listened to from here.
document.addEventListener("input", (e) => {
  if (e.target.id === "project-search") projects.search(e.target.value);
});

// To the next step or plan that waits for the user, in whichever chat it is.
function goToNeeds() {
  const all = newsOf(appState.runs, appState.chats).filter(({ taskId }) => taskId !== null);
  if (all.length === 0) return showToast("Nothing needs you now.");
  const at = all.findIndex(
    ({ runId, taskId }) => runId === appState.activeRunId && taskId === appState.selectedTaskId,
  );
  showNews(all[(at + 1) % all.length]);
}

// The rows as they stand in the sidebar.
function goBeside(step) {
  const { needs, pinned, open } = sidebarGroups(shownInSidebar);
  const rows = [...needs, ...pinned, ...open(shownInSidebar.chats)];
  const ids = rows.filter(({ action }) => action === "select-chat").map(({ id }) => id);
  const at = ids.indexOf(appState.activeChatId);
  const next = ids[at < 0 ? 0 : at + step];
  if (next !== undefined) openChat(next);
}

const SHORTCUT_ACTIONS = new Map([
  ["search", () => (appState.commandOpen ? closeModals() : openCommands())],
  ["keys", () => (isKeysOpen() ? closeModals() : openKeys())],
  ["new", () => navigate("home")],
  ["needs", goToNeeds],
  ["before", () => goBeside(-1)],
  ["after", () => goBeside(1)],
  ["canvas", () => openCanvas()],
  ["office", () => navigate("office")],
  ["decisions", () => navigate("decisions")],
  ["sidebar", () => foldSidebar()],
]);
const isKeysOpen = () => appState.settingsOpen && appState.settingsPage === "keys";

// Stops the answer from where one writes.
function stopFromBox(e) {
  if (e.defaultPrevented || e.target.id !== "chat-input") return;
  const stop = document.getElementById("chat-stop");
  if (!stop.classList.contains("hidden")) stop.click();
}

document.addEventListener("keydown", (e) => {
  if (welcome.isOpen()) return welcome.key(e);
  const id = shortcutOf(e);
  const isWindowOpen = appState.commandOpen || appState.settingsOpen || appState.panel !== null;
  // A window can hold something half written: there only what opens another one works, as it always did.
  if (id !== null && (!isWindowOpen || id === "search" || (id === "keys" && appState.panel === null))) {
    e.preventDefault();
    SHORTCUT_ACTIONS.get(id)();
  } else if (e.key === "Escape" && (appState.commandOpen || appState.settingsOpen || appState.panel)) {
    e.preventDefault();
    closeWindow();
  } else if (e.key === "Escape" && appState.screen === "canvas") closeTask();
  else if (e.key === "Escape" && appState.screen === "office") officePage.close();
  else if (e.key === "Escape") stopFromBox(e);
});

// ---------------------------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------------------------
const LOST_AFTER_MS = 2000;

// Once for each start of the app: a reload of the page does not say it again.
async function sayPickedUp() {
  const reply = await api.get("/api/pickup");
  const text = reply.ok ? pickedUpText(reply.data) : null;
  if (text === null || readTab("tessera-picked-up") === reply.data.id) return;
  writeTab("tessera-picked-up", reply.data.id);
  showToast(text);
}

async function start() {
  reloadOnNewLink();
  followLook(renderAll);
  listenForDrags(() => {});
  narrow.addEventListener("change", () => {
    appState.sidebarCollapsed = narrow.matches;
    renderAll();
  });
  appState.sidebarCollapsed = narrow.matches;
  if (api === null) appState.homeProblem = OLD_LINK_TEXT;
  renderAll();
  if (api === null) return;
  const isNew = welcome.isNew();
  if (isNew) welcome.open();
  const endOpening = isNew ? () => {} : showOpening();
  const [project, templates, agents] = await Promise.all(
    ["/api/project", "/api/templates", "/api/agents"].map((path) => api.get(path)),
  );
  if (project.ok) appState.project = project.data;
  if (templates.ok) appState.templates = templates.data;
  if (agents.ok) appState.agents = agents.data;
  if (!templates.ok) appState.homeProblem = templates.error;
  renderAll();
  endOpening();
  if (!isNew) void offerConnect(); // else after the welcome
  void projects.look();
  void sayPickedUp();

  let lostTimer;
  // Events come in bursts; one look a little later covers them.
  const lookSoon = createPace(() => void refresh());
  followEvents(
    token,
    (events) => {
      lookSoon(lookAgainIn(events));
      officePage.askActivity();
    },
    (connection) => {
      if (connection === appState.connection) return;
      appState.connection = connection;
      clearTimeout(lostTimer);
      appState.isLost = false;
      if (connection === "reconnecting") {
        lostTimer = setTimeout(() => {
          appState.isLost = true;
          renderAllowanceBar();
        }, LOST_AFTER_MS);
      }
      if (connection === "rejected") appState.homeProblem = OLD_LINK_TEXT;
      renderQuietly();
      // Home is left alone by that, but it has to say why nothing will work any more.
      if (connection === "rejected" && appState.screen === "home") renderScreen();
    },
  );
  // Commits the user makes in the project cause no event, so look again when they come back.
  window.addEventListener("focus", () => void refresh());
  document.addEventListener("visibilitychange", officePage.askActivity);
  // Nor does the end of an allowance window.
  window.setInterval(() => document.hidden || void refresh(), 60_000);
}
void start();
