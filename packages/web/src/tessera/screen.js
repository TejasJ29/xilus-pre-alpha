/* global CSS, document, window, setTimeout, clearTimeout */
// The Tessera screen: the design from "Tessera v2", drawing the real plans and tasks of the server.
//
// It builds HTML as text. Everything that comes from the server (goals, agent output, file names) is
// untrusted and must go through escapeHtml. The page's Content-Security-Policy also blocks inline
// scripts and inline styles, so styles are written as data-style and set by applyStyles.
import {
  ArrowUpRight,
  BarChart3,
  Activity,
  ArrowDown,
  ArrowUp,
  Check,
  Copy,
  FileText,
  Square,
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronDown,
  ChevronRight,
  Clock,
  Command,
  CornerDownLeft,
  Cpu,
  createIcons,
  Eye,
  FolderGit2,
  GitBranch,
  Globe,
  Layers,
  ListChecks,
  Loader2,
  Maximize2,
  MessageSquare,
  Plus,
  Search,
  Shield,
  ShieldAlert,
  Plug,
  SlidersHorizontal,
  Smartphone,
  Terminal,
  Wrench,
  X,
  XCircle,
  ZoomIn,
  ZoomOut,
} from "lucide";
import { openOtherPage, STUDIO } from "../other-page.ts";
import { readSaved, writeSaved } from "../studio/lib/saved.ts";
import { usageHtml } from "./usage-view.js";
import { usageCards } from "./usage.ts";
import { loadToken, OLD_LINK_TEXT } from "../token.ts";
import { agentsText, settingFrom, slotsText, upToText } from "./agents-at-once.ts";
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
import {
  chatItems,
  chatState,
  currentPlanId,
  isPlanMode,
  MAX_CHAT_TEXT,
  withPending,
  runsWithoutChat,
} from "./chat.ts";
import { createProjectList } from "./projects-view.js";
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
import { connectionNote, focusKey, notAskedText, refusalText, replyWarning } from "./page-logic.ts";
import {
  CANVAS_ORIGIN_X,
  CANVAS_ORIGIN_Y,
  COL_GAP,
  escapeHtml,
  getNodePosition,
  initPixelGrid,
  isActiveState,
  isReducedMotion,
  NODE_HEIGHT,
  NODE_WIDTH,
  renderDissolveGrid,
  renderPixelLoader,
  renderPixelMascot,
  renderPixelProgressBar,
  renderStateBadge,
  renderTesseraLogo,
  ROW_GAP,
  setReducedMotion,
  STATE_META,
  syncPixelWaveCanvases,
} from "./design.js";
import { acceptedBy, checksChanged, checksOfStep, finalSteps } from "./final-steps.ts";
import { runFromPlan, shortTitle, summaryState, timeAgo } from "./runs.ts";
import { openTeamPicker } from "./team/picker.js";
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
  warning,
} from "./panel-parts.js";
import { approvalText } from "./plan-edit.ts";
import { createGiveWindow } from "./give-window.js";
import { createPlanWindow } from "./plan-window.js";
import { drawPreview } from "./preview-pane.js";
import { isPreviewUrl } from "./preview-url.ts";
import { changeWarnings, mainNews, planAnswers, stepAnswers, strangersText } from "./review-answers.ts";
import { headline, replyLine, talksOf } from "./messages.ts";
import { TEMPLATE_LOOKS } from "./templates.js";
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

const icons = {
  Activity,
  ArrowDown,
  ArrowUp,
  Check,
  Copy,
  FileText,
  Square,
  AlertTriangle,
  ArrowUpRight,
  BarChart3,
  CheckCircle2,
  ChevronLeft,
  ChevronDown,
  ChevronRight,
  Clock,
  Command,
  CornerDownLeft,
  Cpu,
  Eye,
  FolderGit2,
  GitBranch,
  Globe,
  Layers,
  ListChecks,
  Loader2,
  Maximize2,
  MessageSquare,
  Plus,
  Search,
  Shield,
  ShieldAlert,
  Plug,
  SlidersHorizontal,
  Smartphone,
  Terminal,
  Wrench,
  X,
  XCircle,
  ZoomIn,
  ZoomOut,
};

const token = loadToken();
const api = token === null ? null : createApi(token);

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
  approvalMode: null, // "auto": the Lead accepts finished steps; "manual": the user; null: not known
  limits: null, // what is typed in the settings for the two limits
  isContinuing: false,
  screen: "home", // "work": a chat and its agents, or only the agents of an earlier run; "talk": just-chat.js
  team: null, // for the next chat, once the user has picked a card
  promptText: "",
  homeProblem: null,
  isSubmittingGoal: false,
  activeRunId: null, // the run on the canvas
  chats: [], // the list for the sidebar
  chat: null, // the open one with all its turns, once it is loaded
  activeChatId: null,
  drafts: new Map(), // chat id: what is typed there and not sent
  planModes: new Map(), // chat id: plan mode as the user pressed it
  isHomePlanMode: false, // the same for the next chat
  planDrafts: new Map(), // plan id: the steps as the user is changing them, until they are saved
  questions: new Map(), // id of a step or plan: the question to the Lead typed in its window and not sent
  chatProblem: null,
  isSendingChat: false,
  pendingMessage: null, // on its way, and shown already
  preview: null, // the finished work, shown in place of the canvas (see preview-pane.js)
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
  canvasFilter: "all",
  pan: { x: 24, y: 18 },
  zoom: 0.9,
  isPanning: false,
  panStart: { x: 0, y: 0, originX: 0, originY: 0 },
  dissolvingTaskIds: {},
  toast: null,
  toastTimer: null,
};

const projects = createProjectList({
  api,
  redraw() {
    renderSidebar();
    paint();
  },
  onChosen(name) {
    appState.project = { name };
    showToast(`New chats work on ${name} now.`);
    renderAll();
  },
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
const isChatLocked = () => appState.screen === "work" && (appState.isSendingChat || appState.chat === null);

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

// Open until the user closes it; the browser remembers it.
const USAGE_OPEN = "tessera-usage-open";
const isUsageOpen = () => readSaved(USAGE_OPEN) !== "no";

function applyStyles(root) {
  for (const el of root.querySelectorAll("[data-style]")) {
    el.style.cssText = el.dataset.style;
    el.removeAttribute("data-style");
  }
}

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
  createIcons({ icons });
  if (api !== null) drawPictures(api);
}

function renderConnection() {
  const [label, dot] = {
    connected: ["Live", "bg-[#22C55E]"],
    reconnecting: ["Reconnecting", "bg-[#F59E0B] animate-pulse"],
    rejected: ["Old link", "bg-[#EF4444]"],
  }[appState.connection];
  const hint = appState.connection === "rejected" ? OLD_LINK_TEXT : "";
  return `<span role="status" title="${escapeHtml(hint)}" class="inline-flex items-center gap-2 rounded-[5px] border border-[#1F1F23] bg-[#111113] px-2.5 py-1.5 text-xs text-[#E4E4E7]"><span class="h-2 w-2 ${dot}"></span>${label}</span>`;
}

const APPROVAL_CHOICES = [
  ["auto", "Auto", "The Lead approves each finished step, and asks you when it is unsure."],
  ["manual", "Manual", "Every finished step waits for you."],
];

function renderApprovalSwitch() {
  if (appState.approvalMode === null) return "";
  const buttons = APPROVAL_CHOICES.map(
    ([mode, label, title]) =>
      `<button type="button" data-action="set-approval" data-mode="${mode}" aria-pressed="${appState.approvalMode === mode}" title="${title} The last OK into your project is always yours." class="rounded-[4px] px-2 py-1 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6] ${appState.approvalMode === mode ? "bg-[#8B5CF6] text-white" : "text-[#A1A1AA] hover:text-[#F4F4F5]"}">${label}</button>`,
  );
  return `<div role="group" aria-label="Who approves finished steps" class="flex items-center rounded-[5px] border border-[#1F1F23] bg-[#111113] p-0.5"><span class="px-1.5 text-[11px] text-[#A1A1AA]">Approve</span>${buttons.join("")}</div>`;
}

async function setApproval(mode) {
  const reply = await api.send("PUT", "/api/approval", { mode });
  if (!reply.ok) return showToast(reply.error);
  appState.approvalMode = reply.data.mode;
  showToast(APPROVAL_CHOICES.find(([id]) => id === mode)[2]);
  renderAll();
  void refresh();
}

async function setAgentsAtOnce(agents) {
  const reply = await api.send("PUT", "/api/agents-at-once", { agents });
  if (reply.ok) appState.agentsAtOnce = reply.data;
  showToast(reply.ok ? "Saved. It counts from now on." : refusalText(reply));
  renderAll(); // also puts the old choice back when it was not saved
  void refresh();
}

function renderMessage(mount, title, text) {
  mount.innerHTML = `
    <div class="flex h-full items-center justify-center px-6">
      <div role="alert" class="max-w-md rounded-[6px] border border-[#EF4444]/35 bg-[#111113] p-6">
        <h2 class="text-sm font-medium text-[#F4F4F5]">${escapeHtml(title)}</h2>
        <p class="mt-1 text-xs leading-relaxed text-[#A1A1AA]">${escapeHtml(text)}</p>
      </div>
    </div>`;
}

function renderSidebar() {
  keepFocus("sidebar-mount", drawSidebar);
}

function drawSidebar() {
  const mount = document.getElementById("sidebar-mount");
  const activeSlotCount = countActive();
  // Drawing it anew must not send the list back to its top.
  const listTop = document.getElementById("sidebar-list")?.scrollTop ?? 0;
  const usageTop = document.getElementById("usage-list")?.scrollTop ?? 0;
  const projectsTop = document.getElementById("project-list")?.scrollTop ?? 0;
  document.getElementById("sidebar-splitter").classList.toggle("hidden", appState.sidebarCollapsed);
  if (appState.sidebarCollapsed) mount.style.width = "";
  else drawPane("sidebar");

  if (appState.sidebarCollapsed) {
    mount.innerHTML = `
      <aside class="flex h-full w-14 flex-col items-center justify-between border-r border-[#1F1F23] bg-[#060607] py-3">
        <div class="flex flex-col items-center gap-3">
          <button type="button" data-action="toggle-sidebar" class="flex h-8 w-8 items-center justify-center rounded-[5px] border border-[#1F1F23] bg-[#111113] text-[#A1A1AA] hover:border-[#2E2E35] hover:text-[#F4F4F5] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6]" title="Expand sidebar" aria-label="Expand sidebar">
            <i data-lucide="chevron-right" class="h-4 w-4"></i>
          </button>
          <button type="button" data-action="nav-home" class="flex h-8 w-8 items-center justify-center rounded-[5px] border ${appState.screen === "home" ? "border-[#8B5CF6]/50 bg-[#8B5CF6]/15 text-[#A78BFA]" : "border-transparent text-[#A1A1AA] hover:bg-[#111113] hover:text-[#F4F4F5]"}" title="New chat" aria-label="New chat">
            <i data-lucide="plus" class="h-4 w-4"></i>
          </button>
          <button type="button" data-action="nav-canvas" class="relative flex h-8 w-8 items-center justify-center rounded-[5px] border ${appState.screen === "work" ? "border-[#8B5CF6]/50 bg-[#8B5CF6]/15 text-[#A78BFA]" : "border-transparent text-[#A1A1AA] hover:bg-[#111113] hover:text-[#F4F4F5]"}" title="Workspace" aria-label="Workspace">
            <i data-lucide="layers" class="h-4 w-4"></i>
            ${activeSlotCount > 0 ? '<span class="absolute top-1 right-1 h-1.5 w-1.5 bg-[#8B5CF6]"></span>' : ""}
          </button>
        </div>
        <button type="button" data-action="open-settings" class="flex h-8 w-8 items-center justify-center rounded-[5px] text-[#A1A1AA] hover:bg-[#111113] hover:text-[#F4F4F5]" title="Settings" aria-label="Settings">
          <i data-lucide="sliders-horizontal" class="h-4 w-4"></i>
        </button>
      </aside>
    `;
    return;
  }

  // Said only where it is not the project new chats are about.
  const elsewhere = (name) => (name && name !== appState.project.name ? name : null);
  const entry = ({ action, id, isSelected, title, badge, when, note, project }) => `
    <button type="button" data-action="${action}" data-id="${escapeHtml(id)}" ${isSelected ? 'aria-current="true"' : ""} class="flex w-full flex-col gap-1.5 rounded-[5px] border p-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6] ${isSelected ? "border-[#8B5CF6]/50 bg-[#111113]" : "border-[#1F1F23]/80 bg-[#0A0A0B] hover:border-[#27272A] hover:bg-[#111113]"}">
      <div class="w-full truncate text-xs font-medium text-[#F4F4F5]">${escapeHtml(title)}</div>
      ${project ? `<div class="w-full truncate font-mono text-[10px] text-[#A1A1AA]">${escapeHtml(project)}</div>` : ""}
      <div class="flex w-full items-center justify-between gap-2">
        ${badge}
        <span class="shrink-0 font-mono text-[10px] text-[#71717A]">${escapeHtml(note || when)}</span>
      </div>
    </button>`;
  const liveNote = (run) => {
    const count = run?.tasks.filter((t) => t.kind === "task" && isActiveState(t.state)).length ?? 0;
    return count > 0 ? `${count} live` : "";
  };
  const isWork = appState.screen === "work";

  const chatCards =
    appState.chats.length === 0
      ? `<div class="rounded-[5px] border border-dashed border-[#1F1F23] px-3 py-4 text-center">
        <p class="text-xs text-[#71717A]">No chats yet.</p>
        <button type="button" data-action="nav-home" class="mt-2 text-xs text-[#A78BFA] hover:underline">Start a chat</button>
      </div>`
      : appState.chats
          .map((chat) => {
            const state = chatState(chat, appState.runs);
            return entry({
              action: "select-chat",
              id: chat.id,
              isSelected: isWork && chat.id === appState.activeChatId,
              title: shortTitle(chat.title),
              badge:
                state === null
                  ? '<span class="inline-flex items-center gap-1.5 rounded-[4px] border border-[#27272A] bg-[#18181B] px-1.5 py-0.5 text-[11px] leading-none font-medium text-[#A1A1AA]"><i data-lucide="message-square" class="h-3 w-3"></i>Talking</span>'
                  : renderStateBadge(state, true),
              when: timeAgo(chat.createdAt),
              note: liveNote(findRun(currentPlanId(chat.planIds, appState.runs))),
              project: elsewhere(chat.project),
            });
          })
          .join("");
  const talks = justChat.list();
  const talkCards = talks
    .map((talk) =>
      entry({
        action: "talk-open",
        id: talk.id,
        isSelected: appState.screen === "talk" && talk.id === justChat.openId(),
        title: shortTitle(talk.title),
        badge: '<span class="text-[11px] leading-none text-[#71717A]">Only talk</span>',
        when: timeAgo(talk.createdAt),
      }),
    )
    .join("");
  const oldRuns = runsWithoutChat(appState.chats, appState.runs);
  const oldRunCards = oldRuns
    .map((run) =>
      entry({
        action: "select-run",
        id: run.id,
        isSelected: isWork && appState.activeChatId === null && run.id === appState.activeRunId,
        title: run.title,
        badge: renderStateBadge(summaryState(run), true),
        when: run.createdAt,
        note: liveNote(run),
        project: elsewhere(run.plan.project),
      }),
    )
    .join("");

  mount.innerHTML = `
    <aside class="flex h-full w-full flex-col border-r border-[#1F1F23] bg-[#060607]">
      <div class="flex h-12 shrink-0 items-center justify-between border-b border-[#1F1F23] px-3.5">
        <button type="button" data-action="nav-home" class="flex items-center gap-2.5 rounded-[4px] py-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6]">
          ${renderTesseraLogo(18)}
          <span class="font-pixel text-[13px] tracking-wider text-[#F4F4F5]">TESSERA</span>
        </button>
        <div class="flex items-center gap-1">
          <button type="button" data-action="open-command" class="flex h-7 items-center gap-1 rounded-[4px] border border-[#1F1F23] bg-[#111113] px-1.5 text-[11px] text-[#A1A1AA] hover:border-[#2E2E35] hover:text-[#F4F4F5] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6]" title="Command menu (Cmd/Ctrl+K)">
            <i data-lucide="search" class="h-3 w-3"></i>
            <span class="font-mono text-[10px]">⌘K</span>
          </button>
          <button type="button" data-action="toggle-sidebar" class="flex h-7 w-7 items-center justify-center rounded-[4px] text-[#71717A] hover:bg-[#111113] hover:text-[#F4F4F5]" title="Collapse sidebar" aria-label="Collapse sidebar">
            <i data-lucide="chevron-left" class="h-3.5 w-3.5"></i>
          </button>
        </div>
      </div>

      <div class="shrink-0 space-y-1 p-2.5">
        <button type="button" data-action="nav-home" class="flex w-full items-center justify-between rounded-[5px] border px-2.5 py-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6] ${appState.screen === "home" ? "border-[#8B5CF6]/50 bg-[#8B5CF6]/12 text-[#F4F4F5]" : "border-transparent text-[#A1A1AA] hover:bg-[#111113] hover:text-[#F4F4F5]"}">
          <span class="flex items-center gap-2"><i data-lucide="plus" class="h-3.5 w-3.5 text-[#A78BFA]"></i>New chat</span>
          <span class="font-mono text-[10px] text-[#71717A]">Home</span>
        </button>
        <button type="button" data-action="nav-canvas" class="flex w-full items-center justify-between rounded-[5px] border px-2.5 py-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6] ${appState.screen === "work" ? "border-[#8B5CF6]/50 bg-[#8B5CF6]/12 text-[#F4F4F5]" : "border-transparent text-[#A1A1AA] hover:bg-[#111113] hover:text-[#F4F4F5]"}">
          <span class="flex items-center gap-2"><i data-lucide="layers" class="h-3.5 w-3.5 text-[#A78BFA]"></i>Workspace</span>
          <span class="flex items-center gap-1.5 font-mono text-[10px] text-[#A78BFA]">
            <span class="h-1.5 w-1.5 bg-[#8B5CF6] ${activeSlotCount > 0 ? "animate-pulse" : ""}"></span>
            ${slotsText(appState.agentsAtOnce)}
          </span>
        </button>
      </div>

      <div id="sidebar-list" class="min-h-24 flex-1 overflow-y-auto px-3 pt-2 pb-2">
        <div class="mb-1.5 flex items-center justify-between">
          <span class="font-pixel text-[9px] uppercase tracking-widest text-[#71717A]">Chats</span>
          <span class="font-mono text-[10px] text-[#52525B]">${appState.chats.length}</span>
        </div>
        <div class="space-y-1.5">${chatCards}</div>
        <div class="mt-4 mb-1.5 flex items-center justify-between">
          <span class="font-pixel text-[9px] uppercase tracking-widest text-[#71717A]">Just chat</span>
          <button type="button" data-action="talk-new" aria-label="New chat without building" class="rounded-[4px] px-1.5 py-0.5 text-[11px] text-[#A78BFA] hover:bg-[#111113] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6]">New</button>
        </div>
        ${talks.length > 0 ? `<div class="space-y-1.5">${talkCards}</div>` : '<p class="text-xs text-[#71717A]">Talk with one AI. Nothing is built.</p>'}
        ${oldRuns.length > 0 ? `<div class="mt-4 mb-1.5 flex items-center justify-between"><span class="font-pixel text-[9px] uppercase tracking-widest text-[#71717A]">Earlier runs</span><span class="font-mono text-[10px] text-[#52525B]">${oldRuns.length}</span></div><div class="space-y-1.5">${oldRunCards}</div>` : ""}
      </div>

      <div class="flex max-h-[40vh] min-h-9 flex-col overflow-hidden border-t border-[#1F1F23] bg-[#080809] px-3 py-1.5">
        ${projects.html(appState.project.name)}
      </div>

      <div class="shrink-0 border-t border-[#1F1F23] bg-[#080809] p-3">
        <div class="mb-1 flex items-center justify-between">
          <span class="font-pixel text-[9px] uppercase tracking-widest text-[#A1A1AA]">At work</span>
          <span class="font-mono text-[10px] text-[#A1A1AA]" title="${escapeHtml(agentsWhy())}">${slotsText(appState.agentsAtOnce)} agents</span>
        </div>
        ${usageHtml({ tools: appState.usage, pause: appState.allowance?.pause, isOpen: isUsageOpen(), hasFailed: appState.hasUsageFailed })}
        <button type="button" data-action="open-connect" class="mt-3 flex w-full items-center gap-2 rounded-[5px] border border-[#1F1F23] bg-[#111113] px-2.5 py-1.5 text-xs text-[#A1A1AA] hover:border-[#2E2E35] hover:text-[#F4F4F5] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6]">
          <i data-lucide="plug" class="h-3.5 w-3.5"></i>Connect your AI
        </button>
        <button type="button" data-action="open-settings" class="mt-2 flex w-full items-center justify-between rounded-[5px] border border-[#1F1F23] bg-[#111113] px-2.5 py-1.5 text-xs text-[#A1A1AA] hover:border-[#2E2E35] hover:text-[#F4F4F5] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6]">
          <span class="flex items-center gap-2"><i data-lucide="sliders-horizontal" class="h-3.5 w-3.5"></i>Settings</span>
          <span class="font-mono text-[10px] text-[#71717A]"></span>
        </button>
      </div>
    </aside>
  `;
  document.getElementById("sidebar-list").scrollTop = listTop;
  document.getElementById("project-list")?.scrollTo(0, projectsTop);
  document.getElementById("usage-list")?.scrollTo(0, usageTop);
  document
    .getElementById("project-search")
    ?.addEventListener("input", (e) => projects.search(e.target.value));
}

function renderTopbar() {
  keepFocus("topbar-mount", drawTopbar);
}

function drawTopbar() {
  const mount = document.getElementById("topbar-mount");
  const run = getActiveRun();
  const branch = run?.plan.final?.branch;
  const summary = getActiveSummary();
  const title = summary ? shortTitle(summary.title) : (run?.title ?? "Nothing open");
  const layouts =
    appState.screen === "work" && appState.activeChatId !== null
      ? `<div class="flex items-center rounded-[5px] border border-[#1F1F23] bg-[#111113] p-0.5" role="group" aria-label="What to show">
          ${[
            ["chat", "Chat"],
            ["both", "Both"],
            ["agents", appState.preview === null ? "Agents" : "Preview"],
          ]
            .map(
              ([id, label]) =>
                `<button type="button" data-action="set-layout" data-layout="${id}" aria-pressed="${appState.layout === id}" class="rounded-[4px] px-2.5 py-1 text-xs font-medium transition-colors ${appState.layout === id ? "bg-[#27272A] text-[#F4F4F5]" : "text-[#A1A1AA] hover:text-[#F4F4F5]"}">${label}</button>`,
            )
            .join("")}
        </div>`
      : "";

  const breadcrumb =
    appState.screen === "talk"
      ? `<span class="font-mono text-[#71717A]">just chat</span><span class="text-[#3F3F46]">/</span><span class="truncate font-medium text-[#F4F4F5]">${escapeHtml(justChat.title())}</span>`
      : appState.screen === "home"
        ? `<span class="font-mono text-[#71717A]">control-room</span><span class="text-[#3F3F46]">/</span><span class="font-medium text-[#F4F4F5]">New chat</span>`
        : `<span class="rounded-[4px] border border-[#1F1F23] bg-[#111113] px-1.5 py-0.5 font-mono text-[11px] text-[#A1A1AA]">${escapeHtml(openProject())}</span>
       <span class="text-[#3F3F46]">/</span>
       <span class="truncate font-medium text-[#F4F4F5]">${escapeHtml(title)}</span>
       ${branch ? `<span class="hidden items-center gap-1 font-mono text-[11px] text-[#71717A] md:inline-flex"><i data-lucide="git-branch" class="h-3 w-3"></i>${escapeHtml(branch)}</span>` : ""}`;

  mount.innerHTML = `
    <div class="flex items-center gap-2 min-w-0 text-xs">${breadcrumb}</div>
    <div class="flex shrink-0 items-center gap-2">
      ${renderConnection()}
      ${layouts}
      <div class="flex items-center rounded-[5px] border border-[#1F1F23] bg-[#111113] p-0.5">
        <button type="button" data-action="nav-home" class="rounded-[4px] px-2.5 py-1 text-xs font-medium transition-colors ${appState.screen === "home" ? "bg-[#8B5CF6] text-white" : "text-[#A1A1AA] hover:text-[#F4F4F5]"}">Home</button>
        <button type="button" data-action="nav-canvas" class="rounded-[4px] px-2.5 py-1 text-xs font-medium transition-colors ${appState.screen === "work" ? "bg-[#8B5CF6] text-white" : "text-[#A1A1AA] hover:text-[#F4F4F5]"}">Workspace</button>
      </div>
      <button type="button" data-action="open-command" class="hidden items-center gap-1.5 rounded-[5px] border border-[#1F1F23] bg-[#111113] px-2.5 py-1.5 text-xs text-[#A1A1AA] hover:border-[#2E2E35] hover:text-[#F4F4F5] sm:inline-flex">
        <i data-lucide="command" class="h-3 w-3"></i>
        <span>Commands</span>
        <kbd class="ml-0.5 font-mono text-[10px] text-[#71717A]">⌘K</kbd>
      </button>
      <a href="${STUDIO}" data-other-page title="The other page of this app. It shows the same work." class="rounded-[4px] px-2 py-1.5 text-xs font-medium text-[#C4B5FD] hover:text-[#F4F4F5] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6]">Studio</a>
    </div>
  `;
}

// Below the top bar on every screen, only while there is something to say.
function renderAllowanceBar() {
  const bar = barOf(appState.allowance, waitingWork(appState.runs));
  // Home says it at the message box.
  const isSaidAlready = appState.connection === "rejected" && appState.screen === "home";
  const lost = isSaidAlready ? null : connectionNote(appState.connection, appState.isLost);
  keepFocus("allowance-mount", () => {
    document.getElementById("allowance-mount").innerHTML =
      lostBarHtml(lost) + barHtml(bar, appState.isContinuing);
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
  `<textarea id="goal-prompt" rows="2" maxlength="${MAX_CHAT_TEXT}" placeholder="${escapeHtml(tpl.placeholder)}" aria-label="What should the agents build?" class="block max-h-64 min-h-20 w-full resize-none bg-transparent px-4.5 pt-4 pb-2 text-[15px] leading-6 text-[#F4F4F5] placeholder-[#8A8A93] focus:outline-none">${escapeHtml(appState.promptText)}</textarea>`;

function drawHomeScreen() {
  const mount = document.getElementById("screen-mount");
  const { team } = appState;
  const tpl = getLook();

  if (appState.isSubmittingGoal) {
    mount.innerHTML = `
      <div class="relative flex h-full flex-col items-center justify-center px-6">
        <div class="z-10 flex flex-col items-center rounded-[6px] border border-[#1F1F23] bg-[#111113] px-10 py-9">
          ${renderPixelLoader("Opening the chat with the Lead...")}
          <p class="mt-3 text-xs text-[#71717A]">Project: <span class="font-mono text-[#A1A1AA]">${escapeHtml(appState.project.name)}</span></p>
        </div>
      </div>
    `;
    return;
  }

  const members = team === null ? [] : activeMembers(team);
  const teamHtml =
    team === null
      ? `<button type="button" data-action="open-team" ${appState.templates.length === 0 ? "disabled" : ""} class="flex w-full items-center justify-between gap-3 rounded-[6px] border border-[#8B5CF6]/50 bg-[#8B5CF6]/12 px-4 py-3 text-left transition-colors hover:border-[#8B5CF6] hover:bg-[#8B5CF6]/20 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6]">
          <span><span class="block text-sm font-medium text-[#F4F4F5]">Choose a template</span><span class="mt-0.5 block text-xs text-[#A1A1AA]">Pick a card and see who is on your team</span></span>
          <i data-lucide="layers" class="h-4 w-4 text-[#A78BFA]"></i>
        </button>`
      : `<div class="flex items-center justify-between gap-3 rounded-[6px] border border-[#8B5CF6]/50 bg-[#8B5CF6]/12 px-4 py-3">
          <div class="flex min-w-0 items-center gap-3">
            <i data-lucide="${tpl.icon}" class="h-4 w-4 shrink-0 text-[#A78BFA]"></i>
            <div class="min-w-0"><div class="text-sm font-medium text-[#F4F4F5]">${escapeHtml(tpl.label)}, ${members.length} agents${team.autoAgents ? ", and automatic ones" : ""}</div><div class="mt-0.5 truncate text-xs text-[#A1A1AA]">${escapeHtml(members.map((m) => m.name).join(", "))}</div></div>
          </div>
          <button type="button" data-action="open-team" class="shrink-0 rounded-[5px] border border-[#27272A] bg-[#18181B] px-3 py-1.5 text-xs font-medium text-[#D4D4D8] hover:border-[#8B5CF6]/60 hover:text-[#F4F4F5] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6]">Change</button>
        </div>`;

  const startersHtml = tpl.starters
    .map(
      (s, idx) => `
    <button type="button" data-action="use-starter" data-starter-index="${idx}" class="group flex items-start justify-between gap-2 rounded-[5px] border border-[#1F1F23] bg-[#0A0A0B] p-3 text-left text-xs leading-snug text-[#A1A1AA] transition-colors hover:border-[#2E2E35] hover:bg-[#111113] hover:text-[#F4F4F5] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6]">
      <span class="line-clamp-2">${escapeHtml(s)}</span>
      <i data-lucide="arrow-up-right" class="h-3.5 w-3.5 shrink-0 text-[#52525B] transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-[#A78BFA]"></i>
    </button>
  `,
    )
    .join("");

  const canSend = canSubmitGoal();

  mount.innerHTML = `
    <div class="relative flex h-full flex-col items-center justify-center overflow-y-auto px-8 py-10">
      <div class="z-10 w-full max-w-[740px]">
        <div class="mb-7 flex flex-col items-center text-center">
          <div class="mb-3.5 flex items-center gap-2 rounded-[4px] border border-[#1F1F23] bg-[#111113] px-2.5 py-1">
            ${renderPixelMascot("Lead", "idle", 22)}
            <span id="agents-up-to" class="font-mono text-[11px] text-[#A1A1AA]" title="${escapeHtml(agentsWhy())}">${upToText(appState.agentsAtOnce)}</span>
          </div>
          <h1 class="text-[26px] font-medium tracking-tight text-[#F4F4F5]">${team === null ? "What should the agents build?" : "Your team is ready. What should it build?"}</h1>
          <p class="mt-1.5 text-sm text-[#71717A]">Say it in your own words. The Lead asks what it needs to know, and nothing starts before you say so.</p>
        </div>

        <div class="mb-4">${teamHtml}</div>

        ${composerHtml({
          box: homeBoxHtml(tpl),
          plan: { isOn: appState.isHomePlanMode, action: "home-plan-mode" },
          send: "submit-goal",
          sendId: "submit-goal-btn",
          canSend,
        })}
        <p class="mt-2 flex items-center justify-center gap-1.5 text-[11px] text-[#8A8A93]"><i data-lucide="folder-git-2" class="h-3 w-3"></i>In <span class="font-mono text-[#D4D4D8]">${escapeHtml(appState.project.name)}</span><span aria-hidden="true">·</span>Enter sends, Shift+Enter makes a new line</p>

        ${appState.homeProblem ? `<p role="alert" class="mt-3 rounded-[5px] border border-[#EF4444]/30 bg-[#EF4444]/10 px-3 py-2 text-xs text-[#FCA5A5]">${escapeHtml(appState.homeProblem)}</p>` : ""}

        <div class="mt-5">
          <div class="mb-2"><span class="font-pixel text-[9px] uppercase tracking-widest text-[#71717A]">Try an example</span></div>
          <div class="grid grid-cols-1 gap-2 sm:grid-cols-3">${startersHtml}</div>
        </div>
      </div>
    </div>
  `;

  const textarea = document.getElementById("goal-prompt");
  fitInput(textarea);
  textarea.addEventListener("input", () => {
    appState.promptText = textarea.value;
    fitInput(textarea);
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

// Over the cards, from the top of one to the top of the other, so it does not hide the line of the steps.
function talkLine({ a, b }) {
  const [from, to] = [a, b].map(getNodePosition);
  const [x1, x2] = [from.x, to.x].map((x) => x + NODE_WIDTH / 2);
  const isAbove = from.x === to.x;
  // In one column a line over the top would be hidden by the cards, so it goes around the side.
  if (isAbove) {
    const [y1, y2] = [from.y, to.y].map((y) => y + NODE_HEIGHT / 2);
    const x = from.x + NODE_WIDTH;
    return {
      path: `M ${x} ${y1} C ${x + 48} ${y1}, ${x + 48} ${y2}, ${x} ${y2}`,
      x: x + 36,
      y: (y1 + y2) / 2,
    };
  }
  const path = `M ${x1} ${from.y} C ${x1} ${from.y - 40}, ${x2} ${to.y - 40}, ${x2} ${to.y}`;
  return { path, x: (x1 + x2) / 2, y: (from.y + to.y) / 2 - 30 };
}

function renderCanvas() {
  keepFocus("canvas-mount", drawCanvas);
}

function drawCanvas() {
  const mount = document.getElementById("canvas-mount");
  const run = getActiveRun();

  if (appState.connection === "rejected") {
    renderMessage(mount, "This link is old", OLD_LINK_TEXT);
    return;
  }

  if (!appState.isLoaded) {
    mount.innerHTML = `
      <div class="flex h-full items-center justify-center">
        <div class="rounded-[6px] border border-[#1F1F23] bg-[#111113] px-10 py-8">
          ${renderPixelLoader("Loading your agents...")}
        </div>
      </div>
    `;
    return;
  }

  if (!run) {
    mount.innerHTML = `
      <div class="flex h-full items-center justify-center px-6">
        <div class="max-w-sm rounded-[6px] border border-[#1F1F23] bg-[#111113] p-6 text-center">
          <div class="mx-auto mb-3 flex justify-center">${renderPixelMascot("Lead", "idle", 44)}</div>
          <h2 class="text-sm font-medium text-[#F4F4F5]">${appState.activeChatId === null ? "Nothing here yet" : "Your agents will appear here"}</h2>
          <p class="mt-1.5 text-xs leading-relaxed text-[#A1A1AA]">${appState.activeChatId === null ? "Start a chat and say what you want to build." : "Tell the Lead what you want. When it knows enough, it shows you the steps and who does them."}</p>
          ${
            appState.activeChatId === null
              ? '<div class="mt-4 flex justify-center"><button type="button" data-action="nav-home" class="rounded-[5px] bg-[#8B5CF6] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#A78BFA]">New chat</button></div>'
              : ""
          }
        </div>
      </div>
    `;
    return;
  }

  const queuedTasks = run.tasks.filter((t) => t.kind === "task" && t.state === "Waiting");
  const approvalCount = run.tasks.filter((t) => t.state === "Waiting for approval").length;
  const blockedCount = run.tasks.filter((t) => t.state === "Blocked").length;
  const doneCount = run.tasks.filter((t) => t.kind === "task" && t.state === "Done").length;
  const selectedTask = run.tasks.find((t) => t.id === appState.selectedTaskId) || null;

  const matchesFilter = (t) => {
    if (appState.canvasFilter === "all") return true;
    if (appState.canvasFilter === "active") return isActiveState(t.state);
    if (appState.canvasFilter === "needs-me") return t.state === "Waiting for approval";
    if (appState.canvasFilter === "blocked") return t.state === "Blocked";
    if (appState.canvasFilter === "done") return t.state === "Done";
    return true;
  };

  // Build SVG edges
  let edgesSvg = "";
  run.tasks.forEach((target) => {
    target.dependencies.forEach((depId) => {
      const source = run.tasks.find((t) => t.id === depId);
      if (!source) return;
      const p1 = getNodePosition(source);
      const p2 = getNodePosition(target);
      const x1 = p1.x + NODE_WIDTH;
      const y1 = p1.y + NODE_HEIGHT / 2;
      const x2 = p2.x;
      const y2 = p2.y + NODE_HEIGHT / 2;
      const midX = x1 + (x2 - x1) * 0.5;
      const d = `M ${x1} ${y1} C ${midX} ${y1}, ${midX} ${y2}, ${x2} ${y2}`;
      const isLive =
        isActiveState(target.state) || (isActiveState(source.state) && target.state === "Waiting");
      const isBlocked = target.state === "Blocked" || source.state === "Blocked";
      const isHighlighted = appState.selectedTaskId === source.id || appState.selectedTaskId === target.id;
      const stroke = isHighlighted ? "#A78BFA" : isBlocked ? "#EF4444" : isLive ? "#8B5CF6" : "#27272A";
      const strokeW = isHighlighted || isLive ? 1.75 : 1.25;
      const dash = isBlocked ? 'stroke-dasharray="4 4"' : "";

      const movingPixels =
        isLive && !isReducedMotion()
          ? `<rect width="5" height="5" x="-2.5" y="-2.5" fill="#A78BFA"><animateMotion dur="2.2s" repeatCount="indefinite" path="${d}" /></rect>
           <rect width="4" height="4" x="-2" y="-2" fill="#8B5CF6" opacity="0.7"><animateMotion dur="2.2s" begin="1.1s" repeatCount="indefinite" path="${d}" /></rect>`
          : "";

      edgesSvg += `<g><path d="${d}" fill="none" stroke="${stroke}" stroke-width="${strokeW}" ${dash} opacity="${isHighlighted ? 0.95 : 0.75}" />${movingPixels}</g>`;
    });
  });

  const talks = talksOf(run);
  const talkButtons = talks.map((talk) => {
    const { path, x, y } = talkLine(talk);
    const isMoving = talk.isWaiting && !isReducedMotion();
    edgesSvg += `<g><path d="${path}" fill="none" stroke="#2DD4BF" stroke-width="1.5" stroke-dasharray="3 4" opacity="0.8" />${isMoving ? `<rect width="5" height="5" x="-2.5" y="-2.5" fill="#5EEAD4"><animateMotion dur="1.6s" repeatCount="indefinite" path="${path}" /></rect>` : ""}</g>`;
    const label = `Messages between ${talk.a.role} and ${talk.b.role}`;
    return `<button type="button" data-canvas-hud="true" data-action="open-talk" data-key="${escapeHtml(talk.key)}" title="${escapeHtml(label)}" aria-label="${escapeHtml(label)}" data-style="transform:translate3d(${x - 20}px, ${y - 11}px, 0)" class="absolute top-0 left-0 z-30 flex h-[22px] w-10 items-center justify-center gap-1 rounded-full border border-[#2DD4BF]/60 bg-[#0B1F1D] font-mono text-[10px] text-[#5EEAD4] hover:bg-[#134E4A] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5EEAD4]"><i data-lucide="message-square" class="h-3 w-3"></i>${talk.messages.length}</button>`;
  });

  // Build Nodes (with subtle purple pixel shimmer strip on live active nodes)
  const nodesHtml = run.tasks
    .map((task) => {
      const pos = getNodePosition(task);
      const meta = STATE_META[task.state];
      const active = isActiveState(task.state);
      const selected = task.id === appState.selectedTaskId;
      const dimmed = !matchesFilter(task);
      const progressTone =
        task.state === "Done"
          ? "green"
          : task.state === "Waiting for approval"
            ? "amber"
            : task.state === "Blocked"
              ? "red"
              : active
                ? "purple"
                : "muted";

      const borderCls = selected
        ? "border-[#8B5CF6] shadow-[0_0_0_1px_rgba(139,92,246,0.35)] z-20"
        : active
          ? "border-[#8B5CF6]/55 hover:border-[#8B5CF6]/85 z-10"
          : task.state === "Blocked"
            ? "border-[#EF4444]/40 hover:border-[#EF4444]/70 z-10"
            : task.state === "Waiting for approval"
              ? "border-[#F59E0B]/40 hover:border-[#F59E0B]/70 z-10"
              : "border-[#1F1F23] hover:border-[#32323A] z-10";

      const bodyLine =
        task.state === "Blocked" && task.blockedReason
          ? `<div class="mt-2.5 rounded-[4px] border border-[#EF4444]/30 bg-[#EF4444]/10 px-2 py-1.5 text-[11px] leading-snug text-[#FCA5A5] line-clamp-3" title="${escapeHtml(task.blockedReason)}">${escapeHtml(task.blockedReason)}</div>`
          : task.asks
            ? `<div class="mt-2.5 rounded-[4px] border border-[#F59E0B]/35 bg-[#F59E0B]/10 px-2 py-1.5 text-[11px] leading-snug text-[#FDE68A]" title="${escapeHtml(task.asks)}"><p class="line-clamp-3 break-words"><strong class="font-medium text-[#FBBF24]">You decide:</strong> ${escapeHtml(task.asks)}</p></div>`
            : `<p class="mt-2 line-clamp-2 text-[11px] leading-snug text-[#A1A1AA]" title="${escapeHtml(task.statusLine)}">${escapeHtml(task.statusLine)}</p>`;

      const quickBtns = task.actions
        .map(
          ({ op, label, main }) =>
            `<button type="button" data-action="task-action" data-run-id="${run.id}" data-task-id="${escapeHtml(task.id)}" data-op="${op}" ${appState.busy.has(`${run.id}/${task.id}`) ? "disabled" : ""} class="rounded-[4px] border px-2 py-0.5 text-[10px] font-medium disabled:opacity-50 ${main ? "border-[#8B5CF6] bg-[#8B5CF6] text-white hover:bg-[#A78BFA]" : "border-[#27272A] bg-[#18181B] text-[#A1A1AA] hover:border-[#8B5CF6]/60 hover:text-[#F4F4F5]"}">${label}</button>`,
        )
        .join("");

      const dissolveHtml = appState.dissolvingTaskIds[task.id] ? renderDissolveGrid(8, 5) : "";
      const activeBannerHtml = active
        ? `
      <div class="pointer-events-none absolute inset-x-0 top-0 h-11 overflow-hidden opacity-70" aria-hidden="true">
        <canvas data-pixel-wave="node-${task.id}" data-wave-on="true" data-wave-intensity="0.55" data-wave-origin="center" class="absolute inset-0"></canvas>
        <div class="absolute inset-0 bg-gradient-to-b from-transparent via-[#111113]/55 to-[#111113]"></div>
      </div>
    `
        : "";

      return `
      <div data-node-card="true" data-action="select-task" data-task-id="${task.id}" role="button" tabindex="0"
        data-style="width:${NODE_WIDTH}px;min-height:${NODE_HEIGHT}px;transform:translate3d(${pos.x}px, ${pos.y}px, 0)"
        class="absolute top-0 left-0 flex flex-col justify-between overflow-hidden rounded-[6px] border bg-[#111113] p-3.5 text-left transition-[border-color,opacity] duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6] ${borderCls} ${dimmed ? "opacity-30" : "opacity-100"}">
        ${activeBannerHtml}
        ${dissolveHtml}
        <div class="relative z-10">
          <div class="flex items-start justify-between gap-2.5">
            <div class="flex items-center gap-2.5 min-w-0">
              ${renderPixelMascot(task.agent, meta.mascotMood, 34)}
              <div class="min-w-0">
                <div class="flex items-center gap-1.5">
                  <span class="text-xs font-medium text-[#F4F4F5] truncate">${escapeHtml(task.agentLabel)}</span>
                  <span class="text-[11px] text-[#71717A] truncate">· ${escapeHtml(task.role)}</span>
                </div>
                <div class="mt-0.5 flex items-center gap-1 font-mono text-[10px] text-[#71717A] truncate">
                  <i data-lucide="folder-git-2" class="h-2.5 w-2.5 shrink-0"></i>
                  <span class="truncate">${escapeHtml(task.detail)}</span>
                </div>
              </div>
            </div>
          </div>
          <h3 class="mt-2.5 truncate text-[13px] font-medium text-[#F4F4F5]" title="${escapeHtml(task.title)}">${escapeHtml(task.title)}</h3>
          <div class="mt-2 flex items-center justify-between gap-2">
            ${renderStateBadge(task.state, false)}
          </div>
          ${bodyLine}
          ${task.skills.length === 0 ? "" : `<p class="mt-1.5 truncate text-[10px] text-[#C4B5FD]" title="Skills it loaded: ${escapeHtml(task.skills.join(", "))}">Skills: ${escapeHtml(task.skills.join(", "))}</p>`}
        </div>
        <div class="relative z-10 mt-3 pt-2.5 border-t border-[#1F1F23]">
          <div class="mb-2 flex items-center justify-between gap-2">
            <div class="flex-1">${renderPixelProgressBar(task.step * 20, 10, progressTone, active)}</div>
            <span class="font-mono text-[10px] text-[#71717A] w-8 text-right">${task.step}/5</span>
          </div>
          <div class="flex min-h-5 items-center justify-end gap-2">
            <div class="flex flex-wrap items-center justify-end gap-1">${quickBtns}</div>
          </div>
        </div>
      </div>
    `;
    })
    .join("");

  const filterButtons = [
    ["all", "All"],
    ["active", "Active"],
    ["needs-me", "Needs me"],
    ["blocked", "Blocked"],
    ["done", "Done"],
  ]
    .map(
      ([k, label]) => `
    <button type="button" data-action="canvas-filter" data-filter="${k}" class="rounded-[4px] px-2 py-1 text-[11px] font-medium transition-colors ${appState.canvasFilter === k ? "bg-[#1F1F23] text-[#F4F4F5]" : "text-[#71717A] hover:text-[#E4E4E7]"}">${label}</button>
  `,
    )
    .join("");

  const selectedBar = selectedTask
    ? `
    <div class="flex items-center gap-3 rounded-[6px] border border-[#8B5CF6]/50 bg-[#111113] px-3.5 py-2.5 shadow-lg">
      ${renderPixelMascot(selectedTask.agent, STATE_META[selectedTask.state].mascotMood, 28)}
      <div class="min-w-0">
        <div class="flex items-center gap-2">
          <span class="text-xs font-medium text-[#F4F4F5] truncate max-w-[220px]">${escapeHtml(selectedTask.title)}</span>
          <span class="shrink-0">${renderStateBadge(selectedTask.state, true)}</span>
        </div>
        <div class="mt-0.5 line-clamp-3 max-w-[480px] text-[11px] break-words text-[#A1A1AA]">${escapeHtml(selectedTask.statusLine)}</div>
      </div>
      <button type="button" data-action="clear-selection" class="ml-1 rounded-[4px] p-1 text-[#71717A] hover:bg-[#18181B] hover:text-[#F4F4F5]" aria-label="Clear selection">
        <i data-lucide="x" class="h-3.5 w-3.5"></i>
      </button>
    </div>
  `
    : "";

  const queuePills =
    queuedTasks.length === 0
      ? '<span class="text-[11px] text-[#71717A]">No tasks waiting</span>'
      : `<div class="flex items-center gap-1.5">${queuedTasks
          .slice(0, 3)
          .map(
            (qt, index) => `
        <button type="button" data-action="select-task" data-task-id="${qt.id}" class="${index === 2 ? "hidden @5xl:flex" : "flex"} items-center gap-1.5 rounded-[4px] border border-[#27272A] bg-[#0A0A0B] px-2 py-0.5 text-[11px] text-[#A1A1AA] hover:border-[#8B5CF6]/50 hover:text-[#F4F4F5]">
          <i data-lucide="clock" class="h-2.5 w-2.5 text-[#71717A]"></i>
          <span class="max-w-[130px] truncate">${escapeHtml(qt.title)}</span>
        </button>
      `,
          )
          .join("")}</div>`;

  mount.innerHTML = `
    <div class="@container relative flex h-full flex-col overflow-hidden">
      <div data-canvas-hud="true" class="z-20 flex flex-wrap items-center justify-between gap-3 border-b border-[#1F1F23] bg-[#0A0A0B]/95 px-4 py-2.5">
        <div class="flex flex-wrap items-center gap-2">
          <div title="${escapeHtml(agentsWhy())}" class="flex items-center gap-2 rounded-[5px] border border-[#8B5CF6]/40 bg-[#8B5CF6]/10 px-2.5 py-1">
            <i data-lucide="cpu" class="h-3.5 w-3.5 text-[#A78BFA]"></i>
            <span class="font-mono text-xs font-medium text-[#F4F4F5]">${slotsText(appState.agentsAtOnce)}</span>
            <span class="text-[11px] text-[#C4B5FD]">agents</span>
          </div>
          <div class="flex items-center gap-1.5 rounded-[5px] border border-[#1F1F23] bg-[#111113] px-2.5 py-1 text-[11px] text-[#A1A1AA]">
            <i data-lucide="clock" class="h-3 w-3 text-[#71717A]"></i>
            <span class="font-mono text-[#E4E4E7]">${queuedTasks.length}</span><span>queued</span>
          </div>
          <div class="flex items-center gap-1.5 rounded-[5px] border border-[#F59E0B]/25 bg-[#F59E0B]/8 px-2.5 py-1 text-[11px] text-[#FBBF24]">
            <i data-lucide="shield-alert" class="h-3 w-3"></i>
            <span class="font-mono">${approvalCount}</span><span>needs me</span>
          </div>
          <div class="flex items-center gap-1.5 rounded-[5px] border border-[#EF4444]/25 bg-[#EF4444]/8 px-2.5 py-1 text-[11px] text-[#F87171]">
            <i data-lucide="alert-triangle" class="h-3 w-3"></i>
            <span class="font-mono">${blockedCount}</span><span>blocked</span>
          </div>
          <div class="flex items-center gap-1.5 rounded-[5px] border border-[#22C55E]/25 bg-[#22C55E]/8 px-2.5 py-1 text-[11px] text-[#4ADE80]">
            <i data-lucide="check-circle-2" class="h-3 w-3"></i>
            <span class="font-mono">${doneCount}</span><span>done</span>
          </div>
        </div>

        <div class="flex items-center gap-2">
          ${renderApprovalSwitch()}
          <div class="hidden items-center rounded-[5px] border border-[#1F1F23] bg-[#111113] p-0.5 @5xl:flex">${filterButtons}</div>
          <div class="h-4 w-px bg-[#1F1F23] hidden @5xl:block"></div>
        </div>
      </div>

      <div id="canvas-viewport" class="relative flex-1 overflow-hidden select-none cursor-grab">
        <div id="canvas-world" data-style="transform:translate3d(${appState.pan.x}px, ${appState.pan.y}px, 0) scale(${appState.zoom});transform-origin:0 0" class="absolute inset-0 will-change-transform">
          <svg width="2200" height="1400" class="pointer-events-none absolute top-0 left-0 overflow-visible">${edgesSvg}</svg>
          ${nodesHtml}${talkButtons.join("")}
        </div>

        <div data-canvas-hud="true" class="pointer-events-auto absolute bottom-4 left-4 z-20 flex max-w-[calc(100%-14rem)] flex-col gap-2 overflow-hidden">
          ${selectedBar}
          <div class="flex items-center gap-2 rounded-[6px] border border-[#1F1F23] bg-[#111113]/95 px-3 py-2">
            <span class="font-pixel text-[9px] uppercase tracking-wider text-[#71717A]">Queue</span>
            <span class="h-3 w-px bg-[#1F1F23]"></span>
            ${queuePills}
          </div>
        </div>

        <div data-canvas-hud="true" class="pointer-events-auto absolute right-4 bottom-4 z-20 flex items-center gap-1 rounded-[6px] border border-[#1F1F23] bg-[#111113] p-1">
          <button type="button" data-action="zoom-out" class="flex h-7 w-7 items-center justify-center rounded-[4px] text-[#A1A1AA] hover:bg-[#18181B] hover:text-[#F4F4F5]" aria-label="Zoom out"><i data-lucide="zoom-out" class="h-3.5 w-3.5"></i></button>
          <span id="zoom-readout" class="w-11 text-center font-mono text-[11px] text-[#E4E4E7]">${Math.round(appState.zoom * 100)}%</span>
          <button type="button" data-action="zoom-in" class="flex h-7 w-7 items-center justify-center rounded-[4px] text-[#A1A1AA] hover:bg-[#18181B] hover:text-[#F4F4F5]" aria-label="Zoom in"><i data-lucide="zoom-in" class="h-3.5 w-3.5"></i></button>
          <div class="mx-0.5 h-4 w-px bg-[#1F1F23]"></div>
          <button type="button" data-action="fit-view" class="flex h-7 items-center gap-1 rounded-[4px] px-2 text-[11px] text-[#A1A1AA] hover:bg-[#18181B] hover:text-[#F4F4F5]"><i data-lucide="maximize-2" class="h-3 w-3"></i><span>Fit</span></button>
        </div>
      </div>
    </div>
  `;

  attachCanvasPanZoom();
}

function getCommandItems() {
  const run = getActiveRun();
  const all = [
    {
      id: "nav-home",
      group: "Navigation",
      label: "New chat (Home)",
      hint: "Screen",
      exec: () => navigate("home"),
    },
    {
      id: "talk-new",
      group: "Navigation",
      label: "Just chat (nothing is built)",
      hint: "Screen",
      exec: () => justChat.openNew(),
    },
    ...justChat.list().map((talk) => ({
      id: "talk-" + talk.id,
      group: "Just chat",
      label: shortTitle(talk.title),
      hint: timeAgo(talk.createdAt),
      exec: () => justChat.show(talk.id),
    })),
    ...appState.chats.map((c) => ({
      id: "chat-" + c.id,
      group: "Chats",
      label: shortTitle(c.title),
      hint: timeAgo(c.createdAt),
      exec: () => openChat(c.id),
    })),
    ...runsWithoutChat(appState.chats, appState.runs).map((r) => ({
      id: "run-" + r.id,
      group: "Earlier runs",
      label: r.title,
      hint: r.createdAt,
      exec: () => {
        openRun(r.id);
      },
    })),
    ...(run ? run.tasks : []).map((t) => ({
      id: "task-" + t.id,
      group: "Agents",
      label: `${t.agentLabel}: ${t.title}`,
      hint: t.state,
      exec: () => {
        appState.selectedTaskId = t.id;
        if (appState.layout === "chat") appState.layout = "both";
        navigate("work");
      },
    })),
    {
      id: "connect",
      group: "Preferences",
      label: "Connect your AI",
      hint: "",
      exec: () => openConnect(),
    },
    {
      id: "toggle-motion",
      group: "Preferences",
      label: appState.reducedMotion ? "Enable animations" : "Enable reduced motion",
      hint: "A11y",
      exec: () => toggleReducedMotion(),
    },
  ];
  const q = appState.commandQuery.trim().toLowerCase();
  return q ? all.filter((i) => i.label.toLowerCase().includes(q) || i.group.toLowerCase().includes(q)) : all;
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
  keepFocus("modal-mount", drawModals);
  const settings = document.getElementById("settings-body");
  if (settings !== null && before === dialog) {
    applyStyles(document.getElementById("modal-mount")); // its size decides how far it can scroll
    settings.scrollTop = scrolled;
  }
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
    const rows =
      items.length === 0
        ? '<div class="py-8 text-center text-xs text-[#71717A]">No matching commands.</div>'
        : items
            .map(
              (item, idx) => `
          <button type="button" data-action="run-command" data-cmd-index="${idx}" class="flex w-full items-center justify-between rounded-[4px] px-3 py-2 text-left text-xs transition-colors ${idx === appState.commandCursor ? "bg-[#8B5CF6]/15 text-[#F4F4F5]" : "text-[#A1A1AA] hover:bg-[#18181B]"}">
            <div class="flex items-center gap-2 min-w-0">
              <span class="font-mono text-[10px] text-[#52525B] w-24 shrink-0 truncate">${escapeHtml(item.group)}</span>
              <span class="truncate">${escapeHtml(item.label)}</span>
            </div>
            <span class="font-mono text-[10px] text-[#71717A] shrink-0">${escapeHtml(item.hint)}</span>
          </button>
        `,
            )
            .join("");

    mount.innerHTML = `
      <div data-action="close-modals" class="fixed inset-0 z-50 flex items-start justify-center bg-black/75 pt-[14vh] px-4" role="dialog" id="dialog" tabindex="-1" aria-modal="true" aria-label="Command menu">
        <div data-stop-prop="true" class="w-full max-w-lg overflow-hidden rounded-[6px] border border-[#27272A] bg-[#111113] shadow-2xl">
          <div class="flex items-center gap-2.5 border-b border-[#1F1F23] px-3.5 py-2.5">
            <i data-lucide="command" class="h-4 w-4 text-[#8B5CF6]"></i>
            <input id="cmd-input" value="${escapeHtml(appState.commandQuery)}" placeholder="Jump to a chat or an agent..." class="w-full bg-transparent text-sm text-[#F4F4F5] placeholder-[#52525B] focus:outline-none" />
            <kbd class="rounded-[4px] border border-[#27272A] bg-[#0A0A0B] px-1.5 py-0.5 font-mono text-[10px] text-[#71717A]">ESC</kbd>
          </div>
          <div id="cmd-list" class="max-h-[340px] overflow-y-auto p-1.5">${rows}</div>
        </div>
      </div>
    `;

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
    const title = isConnect ? "Connect your AI" : "Control room settings";
    const name = isConnect ? "connect" : "settings";
    mount.innerHTML = `
      <div data-action="close-modals" class="fixed inset-0 z-50 flex items-center justify-center bg-black/75 px-4" role="dialog" id="dialog" tabindex="-1" aria-modal="true" aria-label="${isConnect ? title : "Settings"}">
        <div data-stop-prop="true" data-window="${name}" data-style="${modalStyle(name)}" class="relative flex max-h-[92vh] w-full ${isConnectors ? "max-w-2xl" : "max-w-md"} flex-col overflow-hidden rounded-[6px] border border-[#27272A] bg-[#111113] py-5 shadow-2xl">${modalHandles(name)}
          <div class="mx-5 flex items-center justify-between border-b border-[#1F1F23] pb-3">
            <h2 class="text-sm font-medium text-[#F4F4F5]">${title}</h2>
            <button type="button" data-action="close-modals" class="rounded-[4px] p-1 text-[#71717A] hover:bg-[#18181B] hover:text-[#F4F4F5]" aria-label="${isConnect ? "Close" : "Close settings"}">
              <i data-lucide="x" class="h-4 w-4"></i>
            </button>
          </div>
          ${isConnect ? "" : settingsTabs()}
          <div id="settings-body" class="mt-4 min-h-0 flex-1 space-y-3 overflow-y-auto px-5">${isConnectors ? connectors.html() : generalSettings()}</div>
          <div class="mx-5 mt-4 flex flex-wrap items-center justify-end gap-2 border-t border-[#1F1F23] pt-3">
            ${isConnect ? connectors.foot() : `<button type="button" data-action="close-modals" class="rounded-[5px] bg-[#8B5CF6] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#A78BFA]">Done</button>`}
          </div>
        </div>
      </div>
    `;
    if (isConnectors) connectors.attach();
    else {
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
  `<div role="tablist" aria-label="Settings pages" class="mx-5 mt-3 flex gap-1.5">${[
    ["general", "General"],
    ["connectors", "Connectors"],
  ]
    .map(([page, label]) => {
      const isOn = appState.settingsPage === page;
      return `<button type="button" role="tab" aria-selected="${isOn}" data-action="settings-page" data-page="${page}" class="rounded-[4px] border px-2.5 py-1 text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6] ${isOn ? "border-[#8B5CF6] bg-[#8B5CF6]/20 text-[#C4B5FD]" : "border-[#27272A] bg-[#18181B] text-[#A1A1AA] hover:text-[#F4F4F5]"}">${label}</button>`;
    })
    .join("")}</div>`;

const generalSettings = () => `
            <div class="flex items-center justify-between rounded-[5px] border border-[#1F1F23] bg-[#0A0A0B] px-3 py-2.5">
              <div>
                <div class="text-xs font-medium text-[#F4F4F5]">Reduced motion</div>
                <div class="text-[11px] text-[#71717A]">Freezes pixel wave, grid glow, and mascot loops</div>
              </div>
              <button type="button" role="switch" aria-checked="${appState.reducedMotion}" data-action="toggle-reduced-motion" class="rounded-[4px] border px-2.5 py-1 text-xs font-medium transition-colors ${appState.reducedMotion ? "border-[#8B5CF6] bg-[#8B5CF6]/20 text-[#C4B5FD]" : "border-[#27272A] bg-[#18181B] text-[#A1A1AA]"}">${appState.reducedMotion ? "On" : "Off"}</button>
            </div>
            ${
              appState.approvalMode === null
                ? ""
                : `<div class="flex items-center justify-between gap-3 rounded-[5px] border border-[#1F1F23] bg-[#0A0A0B] px-3 py-2.5">
              <div>
                <div class="text-xs font-medium text-[#F4F4F5]">Finished steps</div>
                <div class="text-[11px] text-[#71717A]">Auto: the Lead approves them, and asks you when it is unsure. Manual: you approve each one. The last OK into your project is always yours.</div>
              </div>
              ${renderApprovalSwitch()}
            </div>`
            }
            ${agentsHtml(appState.agentsAtOnce, Boolean(appState.allowance?.pause))}
            ${limitsHtml(appState.limits, appState.allowance)}`;

function renderToast() {
  const mount = document.getElementById("toast-mount");
  if (!appState.toast) {
    mount.innerHTML = "";
    return;
  }
  mount.innerHTML = `
    <div role="status" aria-live="polite" class="flex max-w-sm items-center gap-2 break-words rounded-[5px] border border-[#8B5CF6]/50 bg-[#111113] px-3 py-2 text-xs text-[#F4F4F5] shadow-xl">
      <span class="h-2 w-2 shrink-0 bg-[#8B5CF6]"></span>
      <span class="min-w-0">${escapeHtml(appState.toast)}</span>
    </div>
  `;
}

function triggerScreenDissolve() {
  if (isReducedMotion()) return;
  const el = document.getElementById("screen-dissolve");
  el.innerHTML = renderDissolveGrid(12, 8);
  applyStyles(el);
  el.classList.remove("hidden");
  setTimeout(() => {
    el.classList.add("hidden");
    el.innerHTML = "";
  }, 320);
}

function navigate(nextScreen) {
  if (appState.screen !== nextScreen) {
    triggerScreenDissolve();
    appState.screen = nextScreen;
  }
  renderAll();
}

function applyCanvasTransform() {
  const world = document.getElementById("canvas-world");
  if (world) {
    world.style.transform = `translate3d(${appState.pan.x}px, ${appState.pan.y}px, 0) scale(${appState.zoom})`;
  }
  const readout = document.getElementById("zoom-readout");
  if (readout) {
    readout.textContent = Math.round(appState.zoom * 100) + "%";
  }
}

function attachCanvasPanZoom() {
  const vp = document.getElementById("canvas-viewport");
  if (!vp) return;

  vp.addEventListener("pointerdown", (e) => {
    if (e.target.closest('[data-node-card="true"]') || e.target.closest('[data-canvas-hud="true"]')) return;
    appState.isPanning = true;
    vp.classList.remove("cursor-grab");
    vp.classList.add("cursor-grabbing");
    appState.panStart = {
      x: e.clientX,
      y: e.clientY,
      originX: appState.pan.x,
      originY: appState.pan.y,
    };
    vp.setPointerCapture(e.pointerId);
  });

  vp.addEventListener("pointermove", (e) => {
    if (!appState.isPanning) return;
    appState.pan.x = appState.panStart.originX + (e.clientX - appState.panStart.x);
    appState.pan.y = appState.panStart.originY + (e.clientY - appState.panStart.y);
    applyCanvasTransform();
  });

  const endPan = () => {
    if (!appState.isPanning) return;
    appState.isPanning = false;
    vp.classList.remove("cursor-grabbing");
    vp.classList.add("cursor-grab");
  };
  vp.addEventListener("pointerup", endPan);
  vp.addEventListener("pointercancel", endPan);

  vp.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.07 : 0.93;
      appState.zoom = Number(Math.max(0.5, Math.min(1.5, appState.zoom * factor)).toFixed(2));
      applyCanvasTransform();
    },
    { passive: false },
  );
}

function fitCanvasView() {
  const vp = document.getElementById("canvas-viewport");
  const run = getActiveRun();
  if (!vp || !run || run.tasks.length === 0) {
    appState.pan = { x: 24, y: 18 };
    appState.zoom = 0.9;
    applyCanvasTransform();
    return;
  }
  const maxCol = Math.max(...run.tasks.map((t) => t.column));
  const maxRow = Math.max(...run.tasks.map((t) => t.row));
  const contentW = CANVAS_ORIGIN_X * 2 + (maxCol + 1) * NODE_WIDTH + maxCol * COL_GAP;
  const contentH = CANVAS_ORIGIN_Y * 2 + (maxRow + 1) * NODE_HEIGHT + maxRow * ROW_GAP;
  const availW = vp.clientWidth - 40;
  const availH = vp.clientHeight - 100;
  // Next to the chat there is less room, so it may get smaller than the zoom buttons go.
  const nextZoom = Math.max(0.35, Math.min(1.05, Math.min(availW / contentW, availH / contentH)));
  appState.zoom = Number(nextZoom.toFixed(2));
  appState.pan = {
    x: Math.max(16, Math.round((vp.clientWidth - contentW * appState.zoom) / 2)),
    y: 16,
  };
  applyCanvasTransform();
}

// ---------------------------------------------------------------------------------------------
// The review window: the plan, the change of one task, or the whole plan before it goes into main.
// ---------------------------------------------------------------------------------------------
const panelButton = (op, label, isMain = false, isOff = false) =>
  `<button type="button" data-action="panel-action" data-op="${op}" ${isOff || appState.panel.isSending ? "disabled" : ""} class="${isMain ? MAIN_BUTTON : BUTTON}">${label}</button>`;
function diffLines(text) {
  return text
    .split("\n")
    .map((line) => {
      const color = line.startsWith("@@")
        ? "text-[#A78BFA]"
        : /^(?:diff |index |\+\+\+|---)/.test(line)
          ? "text-[#71717A]"
          : line.startsWith("+")
            ? "text-[#4ADE80]"
            : line.startsWith("-")
              ? "text-[#F87171]"
              : "";
      return `<span class="${color}">${escapeHtml(line)}</span>`;
    })
    .join("\n");
}

const noteBox = () =>
  `<textarea id="panel-note" rows="3" maxlength="2000" aria-label="Note for the agent" placeholder="What should the agent do differently?" class="w-full resize-none rounded-[5px] border border-[#1F1F23] bg-[#0A0A0B] p-3 text-xs text-[#F4F4F5] placeholder-[#52525B] focus:border-[#8B5CF6]/60 focus:outline-none">${escapeHtml(appState.panel.note)}</textarea>`;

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

// The Lead answers in the chat, where the user can go on asking. Plans from before the chat have none.
function askBox(planId) {
  if (chatOf(planId) === undefined) return "";
  return `
    ${heading("Not sure? Ask the Lead")}
    <div class="flex items-end gap-2">
      <textarea id="panel-question" rows="1" maxlength="1000" aria-label="Question for the Lead" placeholder="Leave it empty and the Lead explains it in plain words" class="min-h-9 w-full resize-y rounded-[5px] border border-[#1F1F23] bg-[#0A0A0B] px-3 py-2 text-xs text-[#F4F4F5] placeholder-[#71717A] focus:border-[#8B5CF6]/60 focus:outline-none">${escapeHtml(appState.questions.get(questionKey(appState.panel)) ?? "")}</textarea>
      <button type="button" data-action="ask-lead" ${appState.panel.isSending ? "disabled" : ""} class="${BUTTON} h-9 shrink-0">Ask the Lead</button>
    </div>
    ${appState.panel.askProblem ? `<p id="ask-problem" role="alert" class="mt-1.5 text-xs text-[#F87171]">${escapeHtml(appState.panel.askProblem)}</p>` : ""}`;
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
  if (appState.activeChatId !== chat.id) openChat(chat.id);
  if (appState.layout === "agents") appState.layout = "both";
  renderAll();
  await refresh();
  drawChat(true);
}

// A long change is not shown whole. A file without any room in it is then at least named.
const changeHtml = ({ text, cutFiles, files, moreFiles }) => `
  ${cutFiles > 0 ? heading("Changed files") + list(files, moreFiles) : ""}
  ${heading("What changes")}${pre(diffLines(text))}`;

// `said`: from checksChanged, or null. "Passed" is all the user would see otherwise.
const checksBox = (said) =>
  said === null
    ? ""
    : `<div data-checks-changed class="mt-4 rounded-[5px] border border-[#F59E0B]/60 bg-[#F59E0B]/12 p-3">
      <h3 class="flex items-center gap-2 text-[13px] font-medium text-[#FBBF24]"><i data-lucide="alert-triangle" class="h-4 w-4 shrink-0"></i>The checks themselves were changed</h3>
      <p class="mt-1.5 mb-2 text-xs leading-relaxed text-[#FDE68A]">${escapeHtml(said.text)}</p>
      ${list(said.files, 0)}
    </div>`;

// A step that is part of the plan already: only to look at.
function changePanel({ live, difference, plan }) {
  const main = plan.final?.branch ?? "main";
  return {
    body: `
      <p class="mt-4 text-xs text-[#D4D4D8]">${acceptedBy(live)}.</p>
      ${checksBox(checksOfStep(live))}
      ${changeWarnings(difference).map(warning).join("")}
      ${changeHtml(difference)}`,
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
    ? `<div class="mt-4 rounded-[5px] border border-[#F59E0B]/35 bg-[#F59E0B]/10 p-3"><h3 class="mb-1 text-xs font-medium text-[#FBBF24]">Why you decide this one</h3><p class="text-[13px] leading-relaxed break-words whitespace-pre-wrap text-[#F4F4F5]">${escapeHtml(asks)}</p></div>`
    : `<p class="mt-4 text-xs text-[#D4D4D8]">${escapeHtml(statusLine)}</p>`;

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
      ${fold(panel, "technical", "Technical details: every line that changes", changeHtml(difference), needsLook)}
      ${heading("Send back with a note")}
      ${noteBox()}`,
    note: "Approving does not touch your project yet.",
    buttons: panelButton("send-back", "Send back") + panelButton("approve-work", "Approve", true),
  };
}

// What two agents wrote to each other. Their words are only shown: nothing in them can do anything.
function talkPanel({ runId, talkKey }) {
  const run = findRun(runId);
  const talk = run && talksOf(run).find(({ key }) => key === talkKey);
  const messages = (talk?.messages ?? []).map(
    (message) => `
      <li class="rounded-[5px] border border-[#1F1F23] bg-[#0A0A0B] p-3">
        <div class="flex items-center justify-between gap-3 text-[11px]"><span class="font-medium text-[#5EEAD4]">${escapeHtml(headline(run, message))}</span><span class="shrink-0 text-[#71717A]">${escapeHtml(timeAgo(message.timestamp))}</span></div>
        <p class="mt-1.5 text-[13px] leading-relaxed break-words whitespace-pre-wrap text-[#E4E4E7]">${escapeHtml(message.text)}</p>
        ${replyLine(message) === null ? "" : `<p class="mt-1.5 text-[11px] text-[#A1A1AA]">${escapeHtml(replyLine(message))}</p>`}
      </li>`,
  );
  return {
    title: "Messages between agents",
    body: `<ul class="mt-4 space-y-2.5">${messages.join("")}</ul>`,
    note: "Agents can only tell each other things. They cannot approve work or change what another one may do.",
    buttons: "",
  };
}

// With Auto on, this is where the user first sees what the Lead accepted.
const stepLine = ({ id, number, goal, said, canSee, changesChecks }) => `
  <li class="flex items-center gap-3 px-3 py-2">
    <span class="w-4 shrink-0 font-mono text-[11px] text-[#71717A]">${number}</span>
    <div class="min-w-0 flex-1">
      <div class="text-xs break-words text-[#E4E4E7]">${escapeHtml(shortTitle(goal))}</div>
      <div class="mt-0.5 text-[11px] text-[#A1A1AA]">${escapeHtml(said)}${changesChecks ? '<span class="text-[#FBBF24]"> · Changed the checks</span>' : ""}</div>
    </div>
    ${canSee ? `<button type="button" data-action="open-change" data-task-id="${escapeHtml(id)}" aria-label="See the change of step ${number}" ${appState.panel.isSending ? "disabled" : ""} class="${BUTTON} shrink-0">See the change</button>` : ""}
  </li>`;

function stepsHtml(plan) {
  const steps = finalSteps(plan);
  if (steps.length === 0) return "";
  return `${heading("Steps")}<ol class="divide-y divide-[#1F1F23] rounded-[5px] border border-[#1F1F23] bg-[#0A0A0B]">${steps.map(stepLine).join("")}</ol>`;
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
      ${news === null ? "" : `<p class="mt-3 text-xs leading-relaxed text-[#D4D4D8]">${escapeHtml(news)}</p>`}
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
  }[panel.kind];
  const { title, body, note, buttons, close } = draw(panel, panelButton);
  mount.innerHTML = `
    <div data-action="close-modals" class="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4" role="dialog" id="dialog" tabindex="-1" aria-modal="true" aria-label="${escapeHtml(title)}">
      <div data-stop-prop="true" data-window="panel" data-style="${modalStyle("panel")}" class="relative flex max-h-[88vh] w-full max-w-3xl flex-col rounded-[6px] border border-[#27272A] bg-[#111113] shadow-2xl">${modalHandles("panel")}
        <div class="flex items-center justify-between gap-3 border-b border-[#1F1F23] px-5 py-3">
          ${panel.back ? `<button type="button" data-action="close-modals" class="${BUTTON} -ml-1.5 inline-flex shrink-0 items-center gap-1"><i data-lucide="chevron-left" class="h-3.5 w-3.5"></i>${panel.backLabel ?? "Back to the whole plan"}</button>` : ""}
          <h2 class="min-w-0 flex-1 truncate text-sm font-medium text-[#F4F4F5]" title="${escapeHtml(title)}">${escapeHtml(title)}</h2>
          <button type="button" data-action="close-modals" class="rounded-[4px] p-1 text-[#71717A] hover:bg-[#18181B] hover:text-[#F4F4F5]" aria-label="Close"><i data-lucide="x" class="h-4 w-4"></i></button>
        </div>
        <div id="panel-body" class="min-h-0 flex-1 overflow-y-auto px-5 pb-4">${body}</div>
        <div class="border-t border-[#1F1F23] px-5 py-3">
          ${panel.problem ? `<p role="alert" class="mb-2 text-xs text-[#F87171]">${escapeHtml(panel.problem)}</p>` : ""}
          <div class="flex flex-wrap items-center justify-between gap-3">
            <span class="text-[11px] text-[#71717A]">${escapeHtml(note)}</span>
            <div class="ml-auto flex gap-2">${close ? `<button type="button" data-action="close-modals" class="${BUTTON}">${close}</button>` : ""}${buttons}</div>
          </div>
        </div>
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
      panel.note.trim() === ""
        ? { ok: false, error: "Write a note first, so the agent knows what to change." }
        : api.send("POST", `/api/tasks/${card.id}/send-back`, {
            commit: difference.commit,
            note: panel.note,
          }),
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

// Asks the server each time: it knows the newest version, and starts a preview that has ended again.
async function openPreview(planId) {
  if (api === null) return;
  closeModals();
  const mine = { planId, status: "opening", opened: Date.now(), over: shownKey() };
  appState.preview = mine;
  if (appState.layout === "chat") appState.layout = "both";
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
  setTimeout(fitCanvasView, 20);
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
      appState.promptText = "";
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
  const { template, ...team } = teamResult(appState.team);
  const reply = await api.send("POST", "/api/lead-chats", {
    ...{ text, template, team },
    ...{ planMode: appState.isHomePlanMode, files: files.map(({ id }) => id) },
  });
  appState.isSubmittingGoal = false;
  if (!reply.ok) {
    appState.homeProblem = reply.error;
    return renderAll();
  }
  appState.promptText = "";
  composer.take("home", files);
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
  if (isChatLocked() || chat.state === "answering") return;
  setDraft(id, "");
  composer.take(id, files);
  if (await sendChat(text || ONLY_FILES, files)) return;
  setDraft(id, joinDrafts(text, appState.drafts.get(id) ?? ""));
  composer.giveBack(id, files);
}

async function approvePlan(planId, revision) {
  const reply = await api.send("POST", `/api/plans/${planId}/approve`, { revision });
  // It can be an earlier version, while the canvas shows the newer one that failed.
  if (reply.ok && getActiveSummary()?.planIds.includes(planId)) appState.activeRunId = planId;
  const plan = findRun(planId)?.plan;
  return reply.ok || !plan ? reply : { ...reply, error: approvalText(reply, plan) };
}

// Start: approves exactly the version on the card, then lets the agents begin.
async function startPlan(planId, revision) {
  const approved = await approvePlan(planId, revision);
  if (!approved.ok) return approved;
  const started = await api.send("POST", `/api/plans/${planId}/start`);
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
    if (appState.layout === "chat") appState.layout = "both";
    renderAll();
    return void setTimeout(fitCanvasView, 20);
  }
  void taskAction(runId, taskId, op);
}

function drawChat(toEnd = false) {
  if (appState.screen !== "work" || document.getElementById("chat-items") === null) return;
  const { chat, isSendingChat } = appState;
  // Once the server knows the message, the chat has it itself.
  const { pendingMessage } = appState;
  const isHere = pendingMessage?.chatId === appState.activeChatId && chat?.state !== "answering";
  const message = isHere ? { text: pendingMessage.text, files: pendingMessage.files } : null;
  const turns = chat?.turns.length ?? 0;
  const items = chat === null ? [] : chatItems(chat, appState.runs);
  updateChat(withPending(items, turns, message), {
    toEnd,
    isAnswering: chat?.state === "answering",
    isSending: isSendingChat || chat === null,
    problem: appState.chatProblem,
    planMode: planModeNow(),
    canvasRunId: isCanvasShown() ? appState.activeRunId : null,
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
    updateSend(appState.isSendingChat || appState.chat === null);
  });
  input.addEventListener("keydown", (e) => {
    // While a word is being composed (for example in Hindi or Japanese), Enter only accepts the word.
    if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
    e.preventDefault();
    void sendDraft();
  });
}

// The frame around the chat and the canvas. Made once and then only filled, so the message box, its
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
            : `<section id="chat-pane" data-window="chat" aria-label="Chat" class="flex h-full min-w-0 flex-col border-r border-[#1F1F23] bg-[#0A0A0B]">
          <div data-drag="move:chat" class="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-[#1F1F23] pr-2 pl-4">
            <h2 class="text-xs font-medium text-[#A1A1AA]">Chat</h2>
            <button id="chat-float" type="button" data-action="toggle-float" data-name="chat" class="rounded-[4px] px-2 py-1 text-[11px] font-medium text-[#A1A1AA] hover:bg-[#18181B] hover:text-[#F4F4F5]"></button>
          </div>
          ${renderChatShell(appState.drafts.get(appState.activeChatId) ?? "")}${floatHandles("chat")}</section>
        <div id="chat-splitter" data-drag="pane:chat" class="tessera-splitter" role="separator" aria-orientation="vertical" aria-label="Width of the chat" tabindex="0"></div>`
        }
        <section id="canvas-mount" aria-label="Agents" class="h-full min-w-0 flex-1"></section>
        <section id="preview-mount" data-window="preview" aria-label="Preview" class="hidden h-full min-w-0 flex-1 flex-col"></section>
      </div>`;
    if (appState.activeChatId !== null) attachChat();
  }
  applyLayout();
  renderCanvas();
  drawChat(isNew);
}

// A chat that floats leaves its place to the agents, also when only the chat was asked for.
const isCanvasShown = () =>
  (appState.layout !== "chat" || appState.activeChatId === null || isFloating("chat")) &&
  (appState.preview === null || isFloating("preview") || appState.layout === "chat");

function applyLayout() {
  const pane = document.getElementById("chat-pane");
  const layout = pane === null ? "agents" : appState.layout;
  const { preview } = appState;
  const previewMount = document.getElementById("preview-mount");
  keepFocus("preview-mount", () => drawPreview(previewMount, preview));
  const isPreviewShown = preview !== null && layout !== "chat";
  const previewFloats = isPreviewShown && isFloating("preview");
  drawFloat("preview", previewFloats);
  previewMount.classList.toggle("hidden", !isPreviewShown);
  previewMount.classList.toggle("flex", isPreviewShown);
  document.getElementById("canvas-mount").classList.toggle("hidden", !isCanvasShown());
  if (pane === null) return;
  const log = document.getElementById("chat-log");
  const top = log.scrollTop;
  pane.classList.toggle("hidden", layout === "agents");
  const floats = isFloating("chat") && layout !== "agents";
  const isBeside = layout === "both" && !floats;
  pane.classList.toggle("flex-1", layout === "chat" && !floats);
  pane.classList.toggle("shrink-0", isBeside);
  document.getElementById("chat-splitter").classList.toggle("hidden", !isBeside);
  document.getElementById("chat-float").textContent = floats ? "Put back" : "Pop out";
  drawFloat("chat", floats);
  if (isBeside) drawPane("chat");
  if (log.scrollTop !== top) log.scrollTop = top;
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

// The canvas follows the newest plan of the open chat, until the user picks another one.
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
  const [plans, allowance, approval, agentsAtOnce] = await Promise.all(
    ["/api/plans?limit=20", "/api/allowance", "/api/approval", "/api/agents-at-once"].map((path) =>
      api.get(path),
    ),
  );
  if (!plans.ok) return;
  if (allowance.ok) appState.allowance = allowance.data;
  if (approval.ok) appState.approvalMode = approval.data.mode;
  if (agentsAtOnce.ok) appState.agentsAtOnce = agentsAtOnce.data;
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
  for (const card of runs.flatMap((r) => r.tasks)) flashIfChanged(card);
  const cardsBefore = getActiveRun()?.tasks.length;
  appState.runs = runs;
  followNewestPlan();
  // New cards may be outside the view. Otherwise it stays where the user put it.
  if (getActiveRun()?.tasks.length !== cardsBefore) setTimeout(fitCanvasView, 20);
  appState.isLoaded = true;
}

function flashIfChanged(card) {
  if (isReducedMotion() || card.kind !== "task") return;
  const before = appState.runs.flatMap((r) => r.tasks).find((t) => t.kind === "task" && t.id === card.id);
  if (before === undefined || before.state === card.state) return;
  appState.dissolvingTaskIds[card.id] = true;
  setTimeout(() => {
    delete appState.dissolvingTaskIds[card.id];
    if (appState.screen === "work" && !appState.isPanning) renderScreen();
  }, 320);
}

// One at a time; what arrives meanwhile leads to exactly one more. Resolves when all of it is on screen.
function refresh() {
  if (api === null) return Promise.resolve();
  isRefreshWanted = true;
  refreshing ??= refreshNow().finally(() => (refreshing = null));
  return refreshing;
}

async function refreshNow() {
  while (isRefreshWanted) {
    isRefreshWanted = false;
    await Promise.all([loadPlans(), loadAgents(), connectors.refresh()]);
  }
  const { runs, allowance, chats, chat, chatProblem, approvalMode, agentsAtOnce } = appState;
  // The note is in here because it changes as time goes by.
  const { usage, hasUsageFailed } = appState;
  const note = [usage === null, hasUsageFailed, usageCards(usage ?? [], allowance?.pause)];
  const text = JSON.stringify([
    ...[runs, allowance, note, chats, chat, chatProblem, approvalMode, agentsAtOnce],
    justChat.shown(),
  ]);
  if (text === shownText || appState.isPanning) return;
  shownText = text;
  renderQuietly();
}

// For news from the server: leaves Home and open windows alone, so nobody is cut off while typing.
function renderQuietly() {
  dropStalePreview();
  renderSidebar();
  renderTopbar();
  renderAllowanceBar();
  if (appState.screen === "work") renderWorkspace();
  const upTo = document.getElementById("agents-up-to"); // only a text, on Home
  if (upTo !== null)
    Object.assign(upTo, { textContent: upToText(appState.agentsAtOnce), title: agentsWhy() });
  if (appState.screen === "talk") justChat.render();
  followUndo();
  planWindow.follow();
  giveWindow.follow();
  paint();
  syncPixelWaveCanvases();
}

function renderScreen() {
  if (appState.screen === "home") renderHomeScreen();
  else if (appState.screen === "talk") justChat.render();
  else renderWorkspace();
  paint();
  syncPixelWaveCanvases();
}

function renderAll() {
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

function showToast(text) {
  appState.toast = text;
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

function showWork(chatId, runId) {
  if (chatId !== appState.activeChatId) {
    appState.activeChatId = chatId;
    appState.chat = null;
    appState.chatProblem = null;
    shownText = ""; // the frame is new and empty, so draw it even if the server has no news
  }
  appState.activeRunId = runId;
  appState.selectedTaskId = null;
  navigate("work");
  setTimeout(fitCanvasView, 20);
}

const openRun = (id) => showWork(null, id);

function openChat(id) {
  const planIds = appState.chats.find((c) => c.id === id)?.planIds ?? [];
  const planId = currentPlanId(planIds, appState.runs);
  followedPlanId = planIds.at(-1);
  showWork(id, planId);
  document.getElementById("chat-input")?.focus();
  void refresh();
}

// The Workspace button: back to what was open, or else to the newest work.
function openWorkspace() {
  if (appState.activeChatId !== null || getActiveRun()) {
    return showWork(appState.activeChatId, appState.activeRunId);
  }
  const chat = appState.chats.at(0);
  if (chat) return openChat(chat.id);
  showWork(null, appState.runs.at(0)?.id ?? null);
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
  const isBusy = appState.commandOpen || appState.settingsOpen || appState.panel !== null;
  const { activeElement: at } = document;
  if (!isBusy && !(at?.matches("input, textarea") && at.value !== "")) openConnect();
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

function selectTask(id) {
  appState.selectedTaskId = id;
  renderScreen();
}

function zoomBy(step) {
  appState.zoom = Number(Math.max(0.5, Math.min(1.5, appState.zoom + step)).toFixed(2));
  applyCanvasTransform();
}

const ACTIONS = new Map([
  [
    "toggle-sidebar",
    () => {
      appState.sidebarCollapsed = !appState.sidebarCollapsed;
      renderAll();
    },
  ],
  ["nav-home", () => navigate("home")],
  ["nav-canvas", () => openWorkspace()],
  [
    "set-layout",
    (el) => {
      appState.layout = el.dataset.layout;
      renderAll();
      setTimeout(fitCanvasView, 20);
    },
  ],
  ["select-chat", (el) => openChat(el.dataset.id)],
  ["select-run", (el) => openRun(el.dataset.id)],
  ["chat-choice", (el) => void sendChat(el.dataset.text)],
  ["chat-op", (el) => chatOp(el.dataset)],
  ...composer.actions,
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
  ["chat-stop", () => void chatRequest(() => api.send("POST", chatUrl("/stop")))],
  ["open-team", chooseTeam],
  ["open-preview", (el) => openPreview(el.dataset.id)],
  ["close-preview", closePreview],
  ["open-change", openChange],
  ...justChat.actions,
  ["plan-edit", (el) => planWindow.act(el.dataset)],
  ["ask-lead", () => void askLead()],
  ["set-approval", (el) => void setApproval(el.dataset.mode)],
  [
    "toggle-float",
    ({ dataset: { name } }) => {
      setFloating(name, !isFloating(name));
      renderScreen();
      setTimeout(fitCanvasView, 20);
    },
  ],
  ["open-talk", (el) => openPanel({ kind: "talk", runId: appState.activeRunId, talkKey: el.dataset.key })],
  [
    "use-starter",
    (el) => {
      appState.promptText = getLook().starters.at(Number(el.dataset.starterIndex)) ?? "";
      renderScreen();
      document.getElementById("goal-prompt")?.focus();
    },
  ],
  ["submit-goal", () => void submitGoal()],
  ["select-task", (el) => selectTask(el.dataset.taskId)],
  ["clear-selection", () => selectTask(null)],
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
  [
    "canvas-filter",
    (el) => {
      appState.canvasFilter = el.dataset.filter;
      renderScreen();
    },
  ],
  ["zoom-in", () => zoomBy(0.1)],
  ["zoom-out", () => zoomBy(-0.1)],
  ["fit-view", () => fitCanvasView()],
  ["open-command", () => openCommands()],
  [
    "open-settings",
    () => {
      closeModals();
      const limits = appState.allowance?.limits;
      appState.limits = limits ? { draft: draftOf(limits), problem: null, isSending: false } : null;
      Object.assign(appState, { settingsOpen: true, settingsPage: "general" });
      showModals();
    },
  ],
  ["open-connect", () => openConnect()],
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
]);

document.addEventListener("click", (e) => {
  const el = e.target.closest("[data-action]");
  if (el === null) {
    const isEmptyCanvas =
      e.target.closest("#canvas-viewport") && !e.target.closest('[data-canvas-hud="true"]');
    if (isEmptyCanvas && appState.selectedTaskId !== null) selectTask(null);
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

document.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    if (appState.commandOpen) closeModals();
    else openCommands();
  } else if (e.key === "Escape" && (appState.commandOpen || appState.settingsOpen || appState.panel)) {
    e.preventDefault();
    closeWindow();
  } else if ((e.key === "Enter" || e.key === " ") && e.target.matches?.('[data-node-card="true"]')) {
    e.preventDefault(); // a card is no real button, so the keyboard needs this
    selectTask(e.target.dataset.taskId);
  }
});

// ---------------------------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------------------------
const LOST_AFTER_MS = 2000;

async function start() {
  initPixelGrid();
  listenForDrags(() => appState.screen === "work" && fitCanvasView());
  if (api === null) appState.homeProblem = OLD_LINK_TEXT;
  renderAll();
  if (api === null) return;
  const [project, templates, agents] = await Promise.all(
    ["/api/project", "/api/templates", "/api/agents"].map((path) => api.get(path)),
  );
  if (project.ok) appState.project = project.data;
  if (templates.ok) appState.templates = templates.data;
  if (agents.ok) appState.agents = agents.data;
  if (!templates.ok) appState.homeProblem = templates.error;
  renderAll();
  void offerConnect();
  void projects.look();

  let timer;
  let lostTimer;
  followEvents(
    token,
    () => {
      // Events come in bursts; one look a little later covers them. The wait is not started anew by
      // each event: with a busy agent the screen would then never be up to date.
      timer ??= setTimeout(() => {
        timer = undefined;
        void refresh();
      }, 250);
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
  // Nor does the end of an allowance window.
  window.setInterval(() => document.hidden || void refresh(), 60_000);
}
void start();
