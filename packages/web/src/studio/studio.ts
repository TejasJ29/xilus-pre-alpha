// Everything the page knows, in one place: it asks the server, keeps the answers, and tells the screens when
// something changed. The server decides everything; this only shows it and sends the user's decisions.
import { useSyncExternalStore } from "react";
import { createApi, followEvents, type Api, type Connection, type Reply } from "../tessera/api.ts";
import type { AgentsAtOnce } from "../tessera/agents-at-once.ts";
import type { Allowance } from "../tessera/allowance.ts";
import type { Chat, ChatSummary } from "../tessera/chat.ts";
import type { Talk, TalkSummary } from "../tessera/just-chat.ts";
import { refusalText } from "../tessera/page-logic.ts";
import type { PlanDraft } from "../tessera/plan-edit.ts";
import { runFromPlan, type Plan, type Run } from "../tessera/runs.ts";
import type { TemplateInfo } from "../tessera/team/team.ts";
import { readApproval, type ApprovalMode } from "./lib/approval.ts";
import { isMoving, readConnections, type Connections } from "./lib/connections.ts";
import { plainRefusal } from "./lib/requests.ts";

export type Notice = { id: number; text: string; tone: "problem" | "plain" };
// What is open besides the lists: a chat with the Lead, a plain talk, or one plan.
export type Opened = { kind: "chat" | "talk" | "run"; id: string } | null;

export type State = {
  connection: Connection | "connecting";
  project: string | null;
  templates: TemplateInfo[] | null;
  connections: Connections | null;
  connectionsProblem: string | null;
  isListLoaded: boolean;
  listProblem: string | null;
  chats: ChatSummary[];
  talks: TalkSummary[];
  runs: Run[];
  allowance: Allowance | null;
  agentsAtOnce: AgentsAtOnce | null; // how many can work at the same time, and how many do
  approvalMode: ApprovalMode | null; // who accepts finished steps; null: not known, or there is no choice
  opened: Opened;
  chat: Chat | null;
  talk: Talk | null;
  openProblem: string | null;
  busy: ReadonlySet<string>; // what has been pressed and not answered yet
  planDrafts: ReadonlyMap<string, PlanDraft>; // steps changed by hand and not saved, by the id of the plan
  notices: Notice[];
};

const EMPTY: State = {
  connection: "connecting",
  project: null,
  templates: null,
  connections: null,
  connectionsProblem: null,
  isListLoaded: false,
  listProblem: null,
  chats: [],
  talks: [],
  runs: [],
  allowance: null,
  agentsAtOnce: null,
  approvalMode: null,
  opened: null,
  chat: null,
  talk: null,
  openProblem: null,
  busy: new Set(),
  planDrafts: new Map(),
  notices: [],
};

const LOOK_AGAIN_MS = 1000;
const LOOK_LIMIT = 90; // then something is wrong, and the user is told
// A look can take long when a tool does not answer, and switching one on includes the proof of its limits.
const LONG_WAIT_MS = 65_000;

// `reply`: the refusal as the server gave it, for who needs more than its words.
export type Done =
  { ok: true; data: unknown } | { ok: false; error: string; reply: Extract<Reply, { ok: false }> };

export function createStudio(token: string) {
  const api: Api = createApi(token);
  let state = EMPTY;
  const listeners = new Set<() => void>();
  let noticeId = 0;
  // What was typed in a window and not sent, by what it is about. It outlives the window.
  const drafts = new Map<string, string>();

  function set(patch: Partial<State>): void {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  }

  function notify(text: string, tone: Notice["tone"] = "problem"): void {
    if (state.notices.some((notice) => notice.text === text)) return;
    set({ notices: [...state.notices, { id: ++noticeId, text, tone }] });
  }
  const dismiss = (id: number) => set({ notices: state.notices.filter((notice) => notice.id !== id) });

  // Null: they were saved or thrown away. Kept here, so that no closed window can lose what was typed.
  function keepPlanDraft(planId: string, draft: PlanDraft | null): void {
    const planDrafts = new Map(state.planDrafts);
    if (draft === null) planDrafts.delete(planId);
    else planDrafts.set(planId, draft);
    set({ planDrafts });
  }

  // ---- The AI tools ------------------------------------------------------------------------------

  function takeConnections(reply: Reply): boolean {
    const found = reply.ok ? readConnections(reply.data) : null;
    if (found === null) return false;
    set({ connections: found, connectionsProblem: null });
    if (isMoving(found)) void lookUntilDone();
    return true;
  }

  const NOT_UNDERSTOOD = "The app sent an answer this page does not understand.";

  // Cheap: the server answers with what its last look found.
  async function loadConnections(): Promise<void> {
    const reply = await api.get("/api/connections");
    // What the page knew stays while nothing answers. The line at the top says so then.
    if (takeConnections(reply) || state.connections !== null) return;
    set({ connectionsProblem: reply.ok ? NOT_UNDERSTOOD : reply.error });
  }

  // For all answers that are the new state of the tools.
  async function changeConnections(method: "POST" | "PUT", path: string, body: unknown): Promise<Reply> {
    const reply = await api.send(method, `/api/connections/${path}`, body, LONG_WAIT_MS);
    if (reply.ok && !takeConnections(reply)) return { ok: false, status: 200, error: NOT_UNDERSTOOD };
    return reply;
  }
  const sendCheck = () => changeConnections("POST", "check", {});
  const sendSwitch = (id: string, on: boolean) =>
    changeConnections("PUT", `agents/${encodeURIComponent(id)}`, { on });
  // `model`: the one the user has just said yes to, after reading what it means.
  const sendTool = (id: string, on: boolean, model?: string) =>
    changeConnections(
      "PUT",
      `tools/${encodeURIComponent(id)}`,
      model === undefined ? { on } : { on, model, hasAgreed: true },
    );

  // The server has no event for the end of a look or a proof, so it is asked again, and never without end.
  let isWaitingForLook = false;
  async function lookUntilDone(): Promise<void> {
    if (isWaitingForLook) return;
    isWaitingForLook = true;
    for (let i = 0; i < LOOK_LIMIT && state.connections && isMoving(state.connections); i++) {
      await new Promise((resolve) => setTimeout(resolve, LOOK_AGAIN_MS));
      await loadConnections();
    }
    if (state.connections && isMoving(state.connections)) {
      set({ connectionsProblem: "Looking takes longer than it should. Check again, or restart the app." });
    }
    isWaitingForLook = false;
  }

  // ---- How many agents work at the same time -----------------------------------------------------

  async function sendAgentsAtOnce(agents: AgentsAtOnce["setting"]): Promise<Reply> {
    const reply = await api.send("PUT", "/api/agents-at-once", { agents });
    if (reply.ok) set({ agentsAtOnce: reply.data as AgentsAtOnce });
    return reply;
  }

  // ---- Chats and plans ---------------------------------------------------------------------------

  // What does not change any more. A merged plan still can: it can be taken out again.
  const isSettled = ({ plan }: Run) =>
    plan.liveTasks !== undefined && ["undone", "dropped"].includes(plan.final?.state ?? "");
  const findRun = (id: string) => state.runs.find((run) => run.id === id);

  async function loadOpened(): Promise<void> {
    const { opened } = state;
    if (opened === null || opened.kind === "run") return;
    const path = opened.kind === "chat" ? "lead-chats" : "chats";
    const reply = await api.get(`/api/${path}/${opened.id}`);
    if (state.opened !== opened) return; // another one was opened meanwhile
    if (!reply.ok) {
      const isKnown = state.chat !== null || state.talk !== null;
      if (!isKnown) set({ openProblem: reply.status === 404 ? "This chat does not exist." : reply.error });
      return;
    }
    if (opened.kind === "chat") set({ chat: reply.data as Chat, openProblem: null });
    else set({ talk: reply.data as Talk, openProblem: null });
  }

  async function loadList(): Promise<void> {
    const [chats, talks, plans, allowance, approval, agentsAtOnce] = await Promise.all([
      api.get("/api/lead-chats"),
      api.get("/api/chats"),
      api.get("/api/plans?limit=20"),
      api.get("/api/allowance"),
      api.get("/api/approval"),
      api.get("/api/agents-at-once"),
    ]);
    if (allowance.ok) set({ allowance: allowance.data as Allowance });
    if (agentsAtOnce.ok) set({ agentsAtOnce: agentsAtOnce.data as AgentsAtOnce });
    if (approval.ok) set({ approvalMode: readApproval(approval.data) });
    if (!chats.ok || !plans.ok) {
      const failed = chats.ok ? plans : chats;
      return set({ listProblem: failed.ok ? null : failed.error });
    }
    const summaries = chats.data as ChatSummary[];
    const listed = plans.data as Plan[];
    // The list of plans is short, so the ones of the open work are asked for one by one.
    const { opened } = state;
    const wanted =
      opened?.kind === "run" ? [opened.id] : (summaries.find(({ id }) => id === opened?.id)?.planIds ?? []);
    const missing = wanted.filter((id) => !listed.some((plan) => plan.id === id));
    const loadPlan = async (id: string, known?: Plan): Promise<Plan[]> => {
      const reply = await api.get(`/api/plans/${id}`);
      if (reply.ok) return [reply.data as Plan];
      return known ? [findRun(id)?.plan ?? known] : [];
    };
    const found = await Promise.all([
      ...listed.map((plan): Plan[] | Promise<Plan[]> => {
        const run = findRun(plan.id);
        if (plan.status !== "approved") return [plan];
        return run && isSettled(run) ? [run.plan] : loadPlan(plan.id, plan);
      }),
      ...missing.map((id) => loadPlan(id)),
    ]);
    // During a pause the Lead cannot look at finished steps either, so Start would not help them.
    const leadDecides = state.approvalMode === "auto" && !state.allowance?.pause;
    set({
      chats: summaries,
      talks: talks.ok ? (talks.data as TalkSummary[]) : state.talks,
      runs: found.flat().map((plan) => runFromPlan(plan, { leadDecides })),
      isListLoaded: true,
      listProblem: null,
    });
  }

  async function loadBasics(): Promise<void> {
    const [project, templates] = await Promise.all([api.get("/api/project"), api.get("/api/templates")]);
    set({
      ...(project.ok ? { project: (project.data as { name: string }).name } : {}),
      ...(templates.ok ? { templates: templates.data as TemplateInfo[] } : {}),
    });
  }

  // One at a time; what arrives meanwhile leads to exactly one more. Resolves when all of it is there.
  let refreshing: Promise<void> | null = null;
  let isWanted = false;
  function refresh(): Promise<void> {
    isWanted = true;
    refreshing ??= (async () => {
      while (isWanted) {
        isWanted = false;
        await Promise.all([
          loadOpened(),
          loadList(),
          loadConnections(), // another page may have switched something
          ...(state.templates === null || state.project === null ? [loadBasics()] : []),
        ]);
      }
    })().finally(() => (refreshing = null));
    return refreshing;
  }

  function open(opened: Opened): void {
    if (state.opened?.id === opened?.id && state.opened?.kind === opened?.kind) return;
    set({ opened, chat: null, talk: null, openProblem: null });
    if (opened !== null) void refresh();
  }

  // ---- The user's decisions ----------------------------------------------------------------------

  // One press, one request. It counts as answered once the screen shows the new state, so nobody can
  // decide the same thing twice. Null: it is on its way already.
  async function act(key: string, work: () => Promise<Reply>): Promise<Done | null> {
    if (state.busy.has(key)) return null;
    set({ busy: new Set([...state.busy, key]) });
    try {
      const reply = await work();
      await refresh();
      return reply.ok ? reply : { ok: false, error: plainRefusal(refusalText(reply)), reply };
    } finally {
      const busy = new Set(state.busy);
      busy.delete(key);
      set({ busy });
    }
  }

  function start(): void {
    void refresh();
    followEvents(
      token,
      () => void refresh(),
      (connection) => set({ connection }),
    );
  }

  return {
    ...{ api, start, refresh, open, act, notify, dismiss },
    ...{ loadConnections, sendCheck, sendSwitch, sendTool, sendAgentsAtOnce },
    ...{ findRun, drafts, keepPlanDraft },
    read: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

export type Studio = ReturnType<typeof createStudio>;

// The whole state. The page is small, so every change simply draws it again.
export const useStudioState = (studio: Studio): State => useSyncExternalStore(studio.subscribe, studio.read);
