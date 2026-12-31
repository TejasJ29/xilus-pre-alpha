// The project chat: the user talks with the Lead about what to build. The Lead can read a copy of the project
// and nothing else. When it knows enough it gives a proposal, and the app then has a plan made of it.
// That only reads too: the plan waits for the user's Start like any other.
import { randomUUID } from "node:crypto";
import { basename, isAbsolute, join } from "node:path";
import { leadFolder, type PlanModel } from "../plan/run-planning.ts";
import { sandboxProblem } from "../review/run-review.ts";
import { cleanTyped } from "../run/findings.ts";
import { pauseText } from "../run/pausing.ts";
import { clean, holdsKey } from "../runner/redact.ts";
import type { RunExtras } from "../runner/run-agent.ts";
import { runReader, type ReaderResult } from "../runner/run-reader.ts";
import { allowancePause } from "../storage/allowance.ts";
import { HELD_ANSWER } from "../storage/resume.ts";
import type { Projects } from "../run/projects.ts";
import {
  filesIn,
  MAX_FILES_TOLD,
  type AttachedFile,
  type Attachments,
  type HandedFile,
} from "../storage/attachments.ts";
import type { Database } from "../storage/db.ts";
import { saveEvent, type NewEvent } from "../storage/events.ts";
import { getPlan } from "../storage/plans.ts";
import { listPlanTasks } from "../storage/tasks.ts";
import type { PlanTeam } from "../templates/plan-team.ts";
import { listBuildRoles } from "../templates/roles.ts";
import { KEY_IN_TEXT, listedChats, readChatMarks, saveChatChange, type ChatChange } from "./chat-marks.ts";
import {
  APP_CLOSED,
  CHAT_TIME_LIMIT_MS,
  CUT_OFF,
  MAX_CHAT_TEXT,
  MAX_RUNNING_CHATS,
  type ChatRefusal,
  type ChatResult,
  type TurnState,
} from "./chat-runner.ts";
import { parseLeadAnswer, type LeadFix, type LeadProposal } from "./lead-chat-answer.ts";
import { buildLeadChatPrompt } from "./lead-chat-prompt.ts";
import { createWaitingAnswers, lastQuestions } from "./pick-up.ts";
import {
  leadChatTaskId,
  leadRunTaskId,
  listLeadChatEvents,
  listLeadChatIds,
  planIdsOf,
} from "./lead-chat-store.ts";

export const LEAD_CHAT_MODEL: PlanModel = "sonnet"; // a request can never choose it
// Small enough that the worst text (6 bytes a character once escaped) stays under the event log's size limit.
const MAX_STORED_CHARS = 10_000;
const LIST_LIMIT = 50;
const TITLE_CHARS = 100;
const PLANS_TOLD = 3; // the newest plans of the chat the Lead is told about
const SECRET_IN_GOAL =
  "the Lead's goal holds something that looks like a real password or key, so it was not used; ask for the goal again without it";
export { KEY_IN_TEXT };
const AT_WORK = "its agents are still at work; archive it when they are done";

// Shown while the log has no request for the plan of a proposal. Both are saved in one go, so that is only
// so when something went wrong in between.
const NOT_ASKED = "the app was closed, or had a problem, before it could ask for the plan";

export type LeadTurnAnswer = {
  message: string;
  choices: string[];
  // planProblem: why no plan could be asked for. Then, and when the plan failed, it can be asked for again.
  // isDraft: written in plan mode, and the user has not said yet to use it.
  proposal: (LeadProposal & { planId: string | null; planProblem: string | null; isDraft: boolean }) | null;
  // Only offered: the user starts it, with the same requests as the buttons of that plan.
  fix: (LeadFix & { planId: string }) | null;
};
export type LeadTurn = {
  text: string;
  planMode: boolean; // the Lead only writes the plan; the app does nothing with it by itself
  files: AttachedFile[];
  askedAt: string;
  answeredAt: string | null;
  state: TurnState;
  reason: string | null; // only when failed
  pausedUntil: string | null; // failed because the user's allowance ran low, until then (ISO 8601)
  answer: LeadTurnAnswer | null;
};
export type LeadChat = {
  id: string;
  template: string;
  team: PlanTeam | null;
  project: ChatProject | null; // null: from before the user could choose one
  state: TurnState;
  turns: LeadTurn[];
};
// Without its folder, because the page can read the log.
type ChatProject = { id: string; name: string };
export type LeadChatSummary = {
  id: string;
  title: string;
  template: string;
  createdAt: string;
  planIds: string[]; // oldest first
  project: string; // the name of the project it is about
  state: TurnState; // of its newest answer
  turns: number;
  pinned: boolean;
  archived: boolean;
};

export type PlanRequest = { ok: true; planId: string } | ChatRefusal;
// What the server's plan starter answers (plan-routes.ts).
export type PlanStart = { ok: true; planId: string } | { ok: false; error: string; pausedUntil?: string };

export type MessageExtras = { planMode?: boolean; files?: AttachedFile[] };
export type ChatFolder = { ok: true; dir: string } | ChatRefusal;

export type LeadChatRunner = {
  // `team` is checked already (plan-team.ts). It stays the same for the whole chat.
  start: (text: string, template: string, team?: PlanTeam | null, extras?: MessageExtras) => ChatResult;
  send: (chatId: string, text: string, extras?: MessageExtras) => ChatResult;
  stop: (chatId: string) => ChatResult;
  requestPlan: (chatId: string) => PlanRequest;
  change: (chatId: string, change: ChatChange) => ChatResult; // its name, pinned, archived
  get: (chatId: string) => LeadChat | null;
  list: () => LeadChatSummary[];
  folder: (chatId: string) => ChatFolder; // of its project; only for the app itself, never for the page
  running: () => string[]; // in words for the user; empty when idle
  // Call once at startup, after the plans that were being made: asks again what was being answered when the
  // app was closed, and asks for the plan of an answer that never got to it. How many answers.
  resume: () => number;
  stopRunning: () => Promise<void>; // after this nothing new starts
};

export type LeadChatConfig = {
  projectDir: string;
  // Which project the user has chosen, and where an earlier one is. Without it there is only projectDir.
  projects?: Pick<Projects, "current" | "find">;
  attachments?: Attachments; // without it nothing can be attached
  scratchDir: string; // in the app's data folder: the copies of the project the Lead reads
  startPlan: (goal: string, template: string, team: PlanTeam | null, projectDir?: string) => PlanStart;
  describePlan: (planId: string) => unknown; // how far a plan is, for the Lead
  model?: PlanModel;
  command?: string; // tests pass a fake program
  extras?: RunExtras;
  timeoutMs?: number; // only tests shorten it
  again?: number[]; // waits before a message is asked again after the Lead's run failed
};

const NEEDS_GIT =
  "files can only be attached when the project has a git history: the Lead gets them in a copy of it";
const PROJECT_GONE = "the project of this chat is not on this computer any more";
const notFound = { ok: false, kind: "not_found" } as const;
const busy = (reason: string) => ({ ok: false, kind: "busy", reason }) as const;

function checkText(text: string): string {
  const trimmed = typeof text === "string" ? text.trim() : "";
  if (trimmed === "" || trimmed.length > MAX_CHAT_TEXT || trimmed.includes("\0")) {
    throw new Error(`text must be 1 to ${MAX_CHAT_TEXT} characters`);
  }
  // It is stored and sent to agents again and again, so a key in it would end up in many places.
  if (holdsKey(trimmed)) throw new Error(KEY_IN_TEXT);
  return trimmed;
}

const textOrNull = (value: unknown) => (typeof value === "string" ? value : null);

// Puts the log back together. A chat answers one text at a time, so what follows a text belongs to it.
function readChat(db: Database, chatId: string, answering: boolean): LeadChat | null {
  const turns: LeadTurn[] = [];
  let template = "";
  let team: PlanTeam | null = null;
  let project: ChatProject | null = null;
  for (const { type, timestamp, payload } of listLeadChatEvents(db, chatId)) {
    if (type === "user_prompt") {
      if (payload.leadChatStart === true) {
        template = String(payload.template);
        team = (payload.team as PlanTeam | undefined) ?? null;
        project = (payload.project as ChatProject | undefined) ?? null;
      }
      turns.push({
        text: String(payload.text),
        planMode: payload.planMode === true,
        files: filesIn(payload.files),
        askedAt: timestamp,
        answeredAt: null,
        state: "failed",
        reason: CUT_OFF,
        pausedUntil: null,
        answer: null,
      });
      continue;
    }
    if (payload.planRequest === true) {
      const proposal = newestProposal(turns);
      const { planId, problem } = payload;
      const outcome = { planId: textOrNull(planId), planProblem: textOrNull(problem), isDraft: false };
      if (proposal) Object.assign(proposal, outcome);
      continue;
    }
    const turn = turns.at(-1);
    if (turn === undefined) continue;
    turn.answeredAt = timestamp;
    if (type === "agent_message") {
      const { message, choices, proposal, fix = null } = payload as unknown as LeadTurnAnswer;
      const answer = {
        message,
        choices,
        proposal: proposal && {
          ...proposal,
          ...{ planId: null, planProblem: turn.planMode ? null : NOT_ASKED, isDraft: turn.planMode },
        },
        fix,
      };
      Object.assign(turn, { state: "ready", reason: null, answer });
    } else {
      turn.reason = String(payload.reason);
      turn.pausedUntil = textOrNull(payload.pausedUntil);
    }
  }
  const last = turns.at(-1);
  if (last === undefined) return null;
  if (answering && last.answeredAt === null) Object.assign(last, { state: "answering", reason: null });
  return { id: chatId, template, team, project, state: last.state, turns };
}

const newestProposal = (turns: LeadTurn[]) =>
  turns.findLast((turn) => turn.answer?.proposal)?.answer?.proposal ?? null;

function failureOf(result: ReaderResult): string | null {
  if (result.timedOut) return "the answer took too long";
  if (result.init?.refusal !== undefined) return `the Lead could not work: ${result.init.refusal}`;
  if (result.exitCode !== 0) return "the Lead did not finish cleanly";
  if (result.isError) return `the Lead reported an error${result.said === null ? "" : `: ${result.said}`}`;
  if (result.mayStillRun) return "the Lead may not have ended";
  return null;
}

// Who works for a chat.
type Crew = Pick<LeadChat, "template" | "team" | "project">;
type Message = { text: string } & Required<MessageExtras>;
type Running = { stop: (reason: string) => void; done: Promise<void> };

export function createLeadChatRunner(db: Database, config: LeadChatConfig): LeadChatRunner {
  const { projects, scratchDir, attachments, command, extras, model = LEAD_CHAT_MODEL } = config;
  const { timeoutMs = CHAT_TIME_LIMIT_MS, again = [] } = config;
  if (!isAbsolute(scratchDir)) throw new Error("scratchDir must be an absolute path");
  const running = new Map<string, Running>();
  let closed = false;
  const waiting = createWaitingAnswers(db, {
    canStart: () => !closed && running.size < MAX_RUNNING_CHATS && allowancePause(db) === null,
    start(chatId) {
      const chat = readChat(db, chatId, false)!;
      const { text, planMode, files } = chat.turns.at(-1)!;
      answer(chatId, chat, { text, planMode, files }, chat.turns.slice(0, -1), { isAgain: true });
    },
    giveUp: (chatId) => saveFailure(chatId, HELD_ANSWER),
  });
  // Failed, and about to be asked again by itself.
  const repeating = new Map<string, ReturnType<typeof setTimeout>>();
  const isAnswering = (chatId: string) => running.has(chatId) || waiting.has(chatId) || repeating.has(chatId);
  const tried = new Map<string, number>(); // by chat: how often the present message has failed

  // True if it will be asked again. Not once the app is closing.
  function repeat(chatId: string): boolean {
    const n = tried.get(chatId) ?? 0;
    const wait = again.at(n);
    if (wait === undefined || closed) return false;
    tried.set(chatId, n + 1);
    const timer = setTimeout(() => {
      repeating.delete(chatId);
      const chat = readChat(db, chatId, false)!;
      const { text, planMode, files } = chat.turns.at(-1)!;
      try {
        answer(chatId, chat, { text, planMode, files }, chat.turns.slice(0, -1), { isAgain: true });
      } catch (err) {
        console.error(`could not ask chat ${chatId} again: ${clean(String(err), 200)}`);
      }
    }, wait);
    timer.unref();
    repeating.set(chatId, timer);
    return true;
  }

  function refusal(): ChatRefusal | null {
    if (closed) return busy("the server is shutting down");
    if (running.size >= MAX_RUNNING_CHATS) {
      return busy(`${MAX_RUNNING_CHATS} chat answers are already running`);
    }
    const pause = allowancePause(db);
    return pause === null ? null : { ...busy(pauseText(pause)), pausedUntil: pause.until };
  }

  function save(chatId: string, type: NewEvent["type"], payload: Record<string, unknown>, agentId?: string) {
    saveEvent(db, { type, agentId, taskId: leadChatTaskId(chatId), payload: { chatId, ...payload } });
  }
  const saveFailure = (chatId: string, reason: string, pausedUntil?: string) =>
    save(chatId, "error", { kind: "lead_chat", reason, pausedUntil }, "lead");

  // A chat stays with the project it began in, whatever the user has chosen since. Null: that is gone.
  function folderOf(chatId: string, project: ChatProject | null): string | null {
    if (project !== null) return projects?.find(project.id)?.dir ?? null;
    const planId = planIdsOf(db, chatId).at(-1);
    return (planId === undefined ? undefined : getPlan(db, planId)?.projectDir) ?? config.projectDir;
  }

  // Remembers in the chat what came of it, so the page can show the plan or offer to ask again.
  function askForPlan(chatId: string, goal: string, { template, team, project }: Crew): PlanStart {
    const projectDir = folderOf(chatId, project);
    const result: PlanStart =
      projectDir === null
        ? { ok: false, error: PROJECT_GONE }
        : config.startPlan(goal, template, team, projectDir);
    const text = result.ok ? "asked for a plan" : "no plan could be asked for";
    const outcome = result.ok ? { planId: result.planId } : { problem: clean(result.error, 300) };
    save(chatId, "agent_message", { planRequest: true, text, ...outcome }, "lead");
    return result;
  }

  function saveAnswer(
    chatId: string,
    crew: Crew & { planMode: boolean },
    result: ReaderResult,
    stopReason: string | null,
  ): void {
    if (stopReason !== null) return saveFailure(chatId, stopReason);
    // Like the planner: what the run was really started with decides, not what was asked for.
    const toolProblem = sandboxProblem(result.init);
    const failure = failureOf(result) ?? toolProblem;
    if (failure !== null) {
      // Claude can refuse in the middle of an answer. A run with tools it must not have stays a failure.
      const pause = result.init !== null && toolProblem !== null ? null : allowancePause(db);
      if (pause !== null) return saveFailure(chatId, pauseText(pause), pause.until);
      const canRepeat = !result.mayStillRun && toolProblem === null && result.init?.refusal === undefined;
      return canRepeat && repeat(chatId) ? undefined : saveFailure(chatId, failure);
    }
    const answer = parseLeadAnswer(result.resultText);
    if (answer === null) {
      return repeat(chatId)
        ? undefined
        : saveFailure(chatId, "the Lead gave an answer the app could not read");
    }
    if (answer === "goal_holds_secret") return saveFailure(chatId, SECRET_IN_GOAL);
    const planId = planIdsOf(db, chatId).at(-1);
    // Without a plan there is nothing to correct, and in plan mode nothing is.
    const fix =
      answer.fix === null || planId === undefined || crew.planMode ? null : { ...answer.fix, planId };
    save(chatId, "agent_message", { text: answer.message, ...answer, fix }, "lead");
    // In plan mode it waits for the user: requestPlan. While the app closes, the next start asks (resume).
    if (answer.proposal === null || crew.planMode || closed) return;
    // Older plans that wait for Start stay until this one is ready (replaceOlderPlans).
    askForPlan(chatId, answer.proposal.goal, crew);
  }

  // `isAgain`: the message is in the log already.
  function answer(
    chatId: string,
    crew: Crew,
    { text, planMode, files }: Message,
    before: LeadTurn[],
    { isAgain = false } = {},
  ): void {
    if (!isAgain) tried.delete(chatId);
    const { template, team, project } = crew;
    const about = project === null ? {} : { project };
    const start = before.length === 0 ? { leadChatStart: true, template, team, ...about } : {};
    const mode = planMode ? { planMode } : {};
    const typed = cleanTyped(text, MAX_STORED_CHARS);
    const asked = { source: "dashboard", resumable: true, ...start, ...mode, text: typed, files };
    if (!isAgain) save(chatId, "user_prompt", asked);
    const projectDir = folderOf(chatId, project);
    if (projectDir === null) return saveFailure(chatId, PROJECT_GONE);
    let folder: ReturnType<typeof leadFolder>;
    try {
      folder = leadFolder({ id: randomUUID(), projectDir }, scratchDir);
    } catch (err) {
      const why = clean(err instanceof Error ? err.message : String(err), 200);
      return saveFailure(chatId, `no copy of the project could be made: ${why}`);
    }
    const all = [...before.flatMap((turn) => turn.files), ...files].slice(-MAX_FILES_TOLD);
    // Without a copy the Lead reads the user's own folder, and nothing is ever put in there.
    if (all.length > 0 && folder.cwd === projectDir) return saveFailure(chatId, NEEDS_GIT);
    let handed: HandedFile[];
    try {
      handed = attachments?.handOver(all, folder.cwd) ?? [];
    } catch {
      folder.remove();
      return saveFailure(chatId, "the attached files could not be copied for the Lead");
    }
    const prompt = buildLeadChatPrompt({
      files: handed,
      history: before.map((turn) => ({ user: turn.text, lead: turn.answer })),
      message: text,
      roles: listBuildRoles(template, team),
      autoAgents: team?.autoAgents === true,
      planMode,
      plans: planIdsOf(db, chatId).slice(-PLANS_TOLD).map(config.describePlan),
    });
    const run = runReader(
      db,
      "lead",
      {
        taskId: leadRunTaskId(chatId),
        agentId: "lead",
        prompt,
        cwd: folder.cwd,
        model,
        tools: ["Read", "Grep", "Glob"], // read-only: no Bash, Edit or Write
        images: handed.flatMap(({ kind, path }) => (kind === "image" ? [join(folder.cwd, path)] : [])),
        sandboxed: true, // keeps reads inside the copy and loads no settings files or MCP servers
        timeoutMs,
        // No resumeSessionId: see lead-chat-prompt.ts.
      },
      command,
      extras,
    );
    // Remembered here too: a stop after the process exited must still not show an answer.
    let stopReason: string | null = null;
    const done = run.done
      .then((result) => {
        if (result.mayStillRun) console.error(`kept ${folder.cwd}: the Lead may still use it`);
        else folder.remove();
        // Nothing is saved when the app closes: the message is asked again at the next start.
        if (stopReason !== APP_CLOSED) {
          saveAnswer(chatId, { template, team, project, planMode }, result, stopReason);
        }
      })
      // The turn then reads as cut off. Only a short line: never the answer, which may hold secrets.
      .catch((err: unknown) => console.error(`could not save chat ${chatId}: ${clean(String(err), 200)}`))
      .finally(() => {
        running.delete(chatId);
        waiting.drain();
      });
    const stop = (reason: string) => {
      stopReason ??= reason;
      run.stop();
    };
    running.set(chatId, { stop, done });
  }

  function start(
    text: string,
    template: string,
    team: PlanTeam | null = null,
    { planMode = false, files = [] }: MessageExtras = {},
  ): ChatResult {
    const checked = checkText(text);
    if (listBuildRoles(template, team).length === 0) throw new Error("this template cannot create tasks");
    const refused = refusal();
    if (refused !== null) return refused;
    const chatId = randomUUID();
    const now = projects?.current();
    const project = now === undefined ? null : { id: now.id, name: now.name };
    answer(chatId, { template, team, project }, { text: checked, planMode, files }, []);
    return { ok: true, chatId };
  }

  function send(
    chatId: string,
    text: string,
    { planMode = false, files = [] }: MessageExtras = {},
  ): ChatResult {
    const checked = checkText(text);
    const chat = readChat(db, chatId, false);
    if (chat === null) return notFound;
    if (isAnswering(chatId)) return busy("the chat is still answering");
    const refused = refusal();
    if (refused !== null) return refused;
    answer(chatId, chat, { text: checked, planMode, files }, chat.turns);
    return { ok: true, chatId };
  }

  function stop(chatId: string): ChatResult {
    const run = running.get(chatId);
    if (run !== undefined) {
      run.stop("stopped by the user");
      return { ok: true, chatId };
    }
    if (repeating.has(chatId) || waiting.has(chatId)) {
      clearTimeout(repeating.get(chatId));
      repeating.delete(chatId);
      waiting.delete(chatId);
      saveFailure(chatId, "stopped by the user");
      return { ok: true, chatId };
    }
    return readChat(db, chatId, false) === null ? notFound : busy("the chat is not answering");
  }

  function requestPlan(chatId: string): PlanRequest {
    const chat = readChat(db, chatId, false);
    if (chat === null) return notFound;
    if (closed) return busy("the server is shutting down");
    if (isAnswering(chatId)) return busy("the chat is still answering");
    const proposal = newestProposal(chat.turns);
    if (proposal === null) return busy("the Lead has not made a proposal yet");
    if (proposal.planId !== null && getPlan(db, proposal.planId)?.status !== "failed") {
      return busy("there is already a plan for this");
    }
    const result = askForPlan(chatId, proposal.goal, chat);
    return result.ok ? result : { ...busy(result.error), pausedUntil: result.pausedUntil };
  }

  // Still being planned, or a builder has a step. Nobody should lose sight of that.
  const isAtWork = (chatId: string) =>
    planIdsOf(db, chatId).some(
      (planId) =>
        getPlan(db, planId)?.status === "planning" ||
        listPlanTasks(db, planId).some(({ status }) => status === "claimed" || status === "working"),
    );

  function change(chatId: string, changes: ChatChange): ChatResult {
    if (readChat(db, chatId, false) === null) return notFound;
    if (changes.archived === true) {
      if (isAnswering(chatId)) return busy("the chat is still answering");
      if (isAtWork(chatId)) return busy(AT_WORK);
    }
    saveChatChange(db, leadChatTaskId(chatId), chatId, changes);
    return { ok: true, chatId };
  }

  function list(): LeadChatSummary[] {
    const marksOfTask = readChatMarks(db);
    const marksOf = (id: string) => marksOfTask(leadChatTaskId(id));
    const all = listLeadChatIds(db, Number.MAX_SAFE_INTEGER);
    return listedChats(all, marksOf, LIST_LIMIT).flatMap((id): LeadChatSummary[] => {
      const chat = readChat(db, id, isAnswering(id));
      const first = chat?.turns[0];
      if (!chat || !first) return [];
      const { title, pinned, archived } = marksOf(id);
      return [
        {
          ...{ id, title: title ?? first.text.slice(0, TITLE_CHARS), template: chat.template },
          ...{ createdAt: first.askedAt, planIds: planIdsOf(db, id) },
          project: chat.project?.name ?? basename(folderOf(id, null) ?? ""),
          ...{ state: chat.state, turns: chat.turns.length, pinned, archived },
        },
      ];
    });
  }

  function folder(chatId: string): ChatFolder {
    const chat = readChat(db, chatId, false);
    if (chat === null) return notFound;
    const dir = folderOf(chatId, chat.project);
    return dir === null ? busy(PROJECT_GONE) : { ok: true, dir };
  }

  async function stopRunning(): Promise<void> {
    closed = true;
    waiting.close();
    for (const timer of repeating.values()) clearTimeout(timer);
    repeating.clear();
    const runs = [...running.values()];
    for (const run of runs) run.stop(APP_CLOSED);
    // runAgent always settles, at the latest a grace time after the stop.
    await Promise.all(runs.map((run) => run.done));
  }

  function resume(): number {
    const questions = lastQuestions(db, "lead-chat");
    // Answered, but the app closed before it asked for the plan.
    for (const { chatId, isAnswered } of questions) {
      const chat = isAnswered ? readChat(db, chatId, false) : null;
      const proposal = chat?.turns.at(-1)?.answer?.proposal;
      if (!chat || proposal?.planProblem !== NOT_ASKED) continue;
      askForPlan(chatId, proposal.goal, chat);
    }
    return waiting.add(questions);
  }

  return {
    start,
    send,
    stop,
    requestPlan,
    change,
    resume,
    get: (chatId) => readChat(db, chatId, isAnswering(chatId)),
    list,
    folder,
    running: () => (running.size === 0 ? [] : [running.size === 1 ? "1 chat" : `${running.size} chats`]),
    stopRunning,
  };
}
