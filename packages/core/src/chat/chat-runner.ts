// The "Just chat" template: the user talks with one AI that can do nothing but talk. It never
// makes plans or tasks. Each answer is a fresh run with no tools, in an empty folder of the app's
// own, and is only shown if the run proves it really had no tools.
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmdirSync, rmSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import type { OutputReader } from "../agents/adapter.ts";
import { claudeLaunch, type RunOptions } from "../claude.ts";
import { createClaudeReader, readInit, type InitInfo } from "../runner/record.ts";
import { clean } from "../runner/redact.ts";
import { pauseText } from "../run/pausing.ts";
import { sandboxProblem } from "../review/run-review.ts";
import { runProgram, type RunExtras, type RunResult } from "../runner/run-agent.ts";
import { modelFor, otherThinker, runReader, type ReaderResult } from "../runner/run-reader.ts";
import { chatTaskId, listChatEvents, listChatStarts, type ChatStart } from "../storage/chats.ts";
import { allowancePause } from "../storage/allowance.ts";
import { HELD_ANSWER } from "../storage/resume.ts";
import { filesIn, MAX_FILES_TOLD, type AttachedFile, type Attachments } from "../storage/attachments.ts";
import type { Database } from "../storage/db.ts";
import { saveEvent, type NewEvent } from "../storage/events.ts";
import { listedChats, readChatMarks, saveChatChange, type ChatChange } from "./chat-marks.ts";
import { buildChatPrompt, type PastTurn } from "./chat-prompt.ts";
import { createWaitingAnswers, lastQuestions } from "./pick-up.ts";

export const CHAT_MODEL = "sonnet"; // fixed here: a request can never choose it
export const MAX_CHAT_TEXT = 8000;
export const APP_CLOSED = "the app was closed";
export const MAX_RUNNING_CHATS = 2; // each answer uses the user's usage allowance
export const CHAT_TIME_LIMIT_MS = 5 * 60_000;
// Small enough that even the worst text (6 bytes a character once escaped) stays under the
// event log's size limit, above which an event is replaced by a preview.
const MAX_STORED_CHARS = 10_000;
const LIST_LIMIT = 50;
const TITLE_CHARS = 100;

// Stored as the failure of a turn that has no outcome and no running agent.
export const CUT_OFF = "no answer was saved: the run was cut off";

export type TurnState = "answering" | "ready" | "failed";
export type Turn = {
  text: string;
  files: AttachedFile[];
  answer: string | null;
  state: TurnState;
  reason: string | null; // only when failed
  // Set when there is no answer because the user's allowance ran low: until then (ISO 8601). Then it is no
  // failure of the chat, and sending the text again works.
  pausedUntil: string | null;
  askedAt: string;
  answeredAt: string | null;
};
export type Chat = { id: string; state: TurnState; reason: string | null; turns: Turn[] };
export type ChatSummary = {
  id: string;
  title: string;
  createdAt: string;
  pinned: boolean;
  archived: boolean;
};

export type ChatRefusal =
  { ok: false; kind: "not_found" } | { ok: false; kind: "busy"; reason: string; pausedUntil?: string };
export type ChatResult = { ok: true; chatId: string } | ChatRefusal;

export type ChatRunner = {
  start: (text: string, files?: AttachedFile[]) => ChatResult;
  send: (chatId: string, text: string, files?: AttachedFile[]) => ChatResult;
  stop: (chatId: string) => ChatResult;
  change: (chatId: string, change: ChatChange) => ChatResult; // its name, pinned, archived
  get: (chatId: string) => Chat | null;
  list: () => ChatSummary[];
  // What runs now, in words for the user; empty when idle.
  running: () => string[];
  // Call once at startup: asks again what was being answered when the app was closed. How many.
  resume: () => number;
  // Stops every answer and waits. What was being answered is asked again at the next start. After this
  // nothing new starts.
  stopRunning: () => Promise<void>;
};

export type ChatConfig = {
  chatsDir: string; // inside the app's data folder, never in the user's project
  attachments?: Attachments; // without it nothing can be attached
  command?: string; // tests pass a fake program
  extras?: RunExtras;
  timeoutMs?: number; // only tests shorten it
  again?: number[]; // waits before a question is asked again after the run failed
};

const notFound = { ok: false, kind: "not_found" } as const;
const busy = (reason: string) => ({ ok: false, kind: "busy", reason }) as const;

// The run must itself report no other tools than it was given (none, or Read for attached files) and no MCP
// servers. Unknown counts as not safe.
function initProblem(init: InitInfo, allowed: string[]): string | null {
  if (init.tools === null) return "the run did not list its tools";
  if (init.tools.some((tool) => !allowed.includes(tool))) return "the run had tools";
  if (init.mcpServers === null) return "the run did not list its MCP servers";
  if (init.mcpServers > 0) return "the run loaded MCP servers";
  return null;
}

// Watches the run for the proof, and keeps the agent's words out of the log: the answer is written
// there once, by us, and only after the proof.
// `onProblem` is called once, as soon as the run shows that it is not what we asked for.
function createChatReader(
  onProblem: (reason: string) => void,
  allowed: string[],
): OutputReader & { problem: () => string | null } {
  const claude = createClaudeReader();
  let reported = false;
  let found: string | null = null;
  const note = (problem: string | null) => {
    if (problem === null || found !== null) return;
    found = problem;
    onProblem(problem);
  };
  return {
    read(line) {
      const init = readInit(line);
      if (init !== null) {
        reported = true;
        note(initProblem(init, allowed));
      }
      const events = claude.read(line);
      // Second proof: whatever the list said, a tool call means it had a tool.
      const isOther = (tool: unknown) => typeof tool !== "string" || !allowed.includes(tool);
      if (events.some(({ type, payload }) => type === "tool_called" && isOther(payload.tool))) {
        note("the run used a tool");
      }
      const proven = reported && found === null;
      return events.filter(
        (e) => e.type !== "agent_message" && !(e.type === "error" && e.payload.kind === "result" && !proven),
      );
    },
    outcome: () => claude.outcome(),
    problem: () => (reported ? found : "the run did not report how it started"),
  };
}

function checkText(text: string): string {
  const trimmed = typeof text === "string" ? text.trim() : "";
  if (trimmed === "" || trimmed.length > MAX_CHAT_TEXT || trimmed.includes("\0")) {
    throw new Error(`text must be 1 to ${MAX_CHAT_TEXT} characters`);
  }
  return trimmed;
}

// Puts the log back together as turns. An outcome belongs to the text before it, because a chat
// only ever answers one text at a time.
function readTurns(db: Database, chatId: string, answering: boolean): Turn[] {
  const turns: Turn[] = [];
  for (const { type, timestamp, payload } of listChatEvents(db, chatId)) {
    if (type === "user_prompt") {
      turns.push({
        text: String(payload.text),
        files: filesIn(payload.files),
        answer: null,
        state: "failed",
        reason: CUT_OFF,
        pausedUntil: null,
        askedAt: timestamp,
        answeredAt: null,
      });
      continue;
    }
    const turn = turns.at(-1);
    if (turn === undefined) continue;
    turn.answeredAt = timestamp;
    if (type === "agent_message") {
      Object.assign(turn, { state: "ready", answer: String(payload.text), reason: null });
    } else {
      turn.reason = String(payload.reason);
      turn.pausedUntil = typeof payload.pausedUntil === "string" ? payload.pausedUntil : null;
    }
  }
  const last = turns.at(-1);
  if (last !== undefined && answering && last.answeredAt === null) {
    Object.assign(last, { state: "answering", reason: null });
  }
  return turns;
}

function failureOf(result: RunResult, problem: string | null): string | null {
  if (result.timedOut) return "the answer took too long";
  if (result.exitCode !== 0) return "the agent did not finish cleanly";
  if (result.isError) return "the agent reported an error";
  if (result.mayStillRun) return "the agent may not have ended";
  if (problem !== null) return problem;
  if (!result.resultText?.trim()) return "the agent gave no answer";
  return null;
}

// `refusal`: why it was not started, or stopped by the app. That says more than how the program ended.
type ChatEnd = { result: RunResult; problem: string | null; refusal?: string };
type ChatRun = { stop: () => void; done: Promise<ChatEnd> };
type Running = { stop: (reason: string) => void; done: Promise<void> };

export function createChatRunner(db: Database, config: ChatConfig): ChatRunner {
  const { chatsDir, attachments, command, extras, timeoutMs = CHAT_TIME_LIMIT_MS, again = [] } = config;
  if (!isAbsolute(chatsDir)) throw new Error("chatsDir must be an absolute path");
  const running = new Map<string, Running>();
  let closed = false;
  const waiting = createWaitingAnswers(db, {
    canStart: () => !closed && running.size < MAX_RUNNING_CHATS && allowancePause(db) === null,
    start(chatId) {
      const turns = readTurns(db, chatId, false);
      const last = turns.at(-1)!;
      answer(chatId, last.text, last.files, turns.slice(0, -1), { isAgain: true });
    },
    giveUp: (chatId) => saveFailure(chatId, HELD_ANSWER),
  });
  // Failed, and about to be asked again by itself.
  const repeating = new Map<string, ReturnType<typeof setTimeout>>();
  const isAnswering = (chatId: string) => running.has(chatId) || waiting.has(chatId) || repeating.has(chatId);
  const tried = new Map<string, number>(); // by chat: how often the present question has failed

  // True if it will be asked again. Not once the app is closing.
  function repeat(chatId: string): boolean {
    const n = tried.get(chatId) ?? 0;
    const wait = again.at(n);
    if (wait === undefined || closed) return false;
    tried.set(chatId, n + 1);
    const timer = setTimeout(() => {
      repeating.delete(chatId);
      const turns = readTurns(db, chatId, false);
      const last = turns.at(-1)!;
      try {
        answer(chatId, last.text, last.files, turns.slice(0, -1), { isAgain: true });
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

  function saveOutcome(chatId: string, event: Pick<NewEvent, "type" | "payload">): void {
    saveEvent(db, { ...event, taskId: chatTaskId(chatId), agentId: "chat" });
  }

  function saveFailure(chatId: string, reason: string, pausedUntil?: string): void {
    saveOutcome(chatId, { type: "error", payload: { kind: "chat", chatId, reason, pausedUntil } });
  }

  // A new empty folder for every run: nothing an earlier run left behind can be in it.
  function makeFolder(): string {
    /* eslint-disable security/detect-non-literal-fs-filename -- our own data folder */
    mkdirSync(chatsDir, { recursive: true });
    return mkdtempSync(join(chatsDir, "run-"));
    /* eslint-enable security/detect-non-literal-fs-filename */
  }

  // rmdir only removes an empty folder, so it can never delete anything of value. `own`: our copies in it.
  function removeFolder(dir: string, own?: string): void {
    try {
      if (own !== undefined) rmSync(join(dir, own), { recursive: true, force: true });
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- a folder we just made
      rmdirSync(dir);
    } catch {
      // left behind: harmless
    }
  }

  // `isAgain`: the question is in the log already.
  function answer(
    chatId: string,
    text: string,
    files: AttachedFile[],
    before: Turn[],
    { isAgain = false } = {},
  ): void {
    if (!isAgain) tried.delete(chatId);
    const history: PastTurn[] = before.map((turn) => ({ user: turn.text, assistant: turn.answer }));
    const chatStart = before.length === 0;
    const cwd = makeFolder();
    try {
      const asked = { source: "dashboard", chatId, chatStart, resumable: true };
      const payload = { ...asked, text: clean(text, MAX_STORED_CHARS), files };
      if (!isAgain) saveEvent(db, { type: "user_prompt", taskId: chatTaskId(chatId), payload });
    } catch (err) {
      removeFolder(cwd);
      throw err;
    }
    const all = [...before.flatMap((turn) => turn.files), ...files].slice(-MAX_FILES_TOLD);
    const handed = attachments?.handOver(all, cwd) ?? [];
    const own = handed[0]?.path.split("/")[0];
    const images = handed.flatMap(({ kind, path }) => (kind === "image" ? [join(cwd, path)] : []));
    const tools = handed.length === 0 ? [] : ["Read"];

    const options: RunOptions = {
      prompt: buildChatPrompt(history, text, handed),
      cwd,
      model: CHAT_MODEL,
      tools, // [] becomes --tools "": no built-in tools at all
      images,
      sandboxed: true, // no settings files and no MCP servers, and it reads only in its folder
      talkOnly: true, // no CLAUDE.md, and no second copy of the chat outside our log
      // No resumeSessionId: see chat-prompt.ts.
    };
    // Remembered here too: a stop after the process exited must still not show an answer.
    let stopReason: string | null = null;
    const stopRun = (reason: string) => {
      stopReason ??= reason;
      run.stop();
    };
    // An agent with tools must not go on working, even if nobody would see its answer.
    const run = command === undefined && otherThinker(db, "chat") !== null ? askOther() : askClaude();

    // Another AI than Claude gets the read-only tools it needs to start at all, in this empty folder.
    function askOther(): ChatRun {
      const limits = { taskId: chatTaskId(chatId), agentId: "chat", timeoutMs };
      const { stop, done } = runReader(db, "chat", { ...options, ...limits });
      const problemOf = ({ init, said }: ReaderResult) => sandboxProblem(init) ?? said;
      return {
        stop,
        done: done.then((result) => ({ result, problem: problemOf(result), refusal: result.init?.refusal })),
      };
    }
    function askClaude(): ChatRun {
      const reader = createChatReader(stopRun, tools);
      const model = command === undefined ? modelFor(db, "chat", CHAT_MODEL) : CHAT_MODEL;
      const { stop, done } = runProgram(
        db,
        { taskId: chatTaskId(chatId), agentId: "chat", cwd, timeoutMs },
        { launch: () => claudeLaunch({ ...options, model }), reader },
        command ?? "claude",
        extras,
      );
      return { stop, done: done.then((result) => ({ result, problem: reader.problem() })) };
    }

    const done = run.done
      .then(({ result, problem, refusal }) => {
        // Nothing is saved: the question is asked again at the next start.
        if (stopReason === APP_CLOSED) return;
        if (stopReason !== null) return saveFailure(chatId, stopReason);
        const failure = refusal ?? failureOf(result, problem);
        // Claude can refuse in the middle of an answer.
        const pause = failure === null ? null : allowancePause(db);
        if (pause !== null) return saveFailure(chatId, pauseText(pause), pause.until);
        // Never after a run that may live on, or that had tools.
        const canRepeat = !result.mayStillRun && problem === null && refusal === undefined;
        if (failure !== null) return canRepeat && repeat(chatId) ? undefined : saveFailure(chatId, failure);
        const stored = clean(result.resultText ?? "", MAX_STORED_CHARS);
        saveOutcome(chatId, { type: "agent_message", payload: { chatId, text: stored } });
      })
      // The turn then reads as cut off. Only a short line: never the answer, which may hold secrets.
      .catch((err: unknown) => console.error(`could not save chat ${chatId}: ${clean(String(err), 200)}`))
      .finally(() => {
        running.delete(chatId);
        removeFolder(cwd, own);
        waiting.drain();
      });
    running.set(chatId, { stop: stopRun, done });
  }

  function start(text: string, files: AttachedFile[] = []): ChatResult {
    const checked = checkText(text);
    const refused = refusal();
    if (refused !== null) return refused;
    const chatId = randomUUID();
    answer(chatId, checked, files, []);
    return { ok: true, chatId };
  }

  function send(chatId: string, text: string, files: AttachedFile[] = []): ChatResult {
    const checked = checkText(text);
    const turns = readTurns(db, chatId, false);
    if (turns.length === 0) return notFound;
    if (isAnswering(chatId)) return busy("the chat is still answering");
    const refused = refusal();
    if (refused !== null) return refused;
    answer(chatId, checked, files, turns);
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
    return listChatEvents(db, chatId).length === 0 ? notFound : busy("the chat is not answering");
  }

  function get(chatId: string): Chat | null {
    const turns = readTurns(db, chatId, isAnswering(chatId));
    const last = turns.at(-1);
    return last === undefined ? null : { id: chatId, state: last.state, reason: last.reason, turns };
  }

  function change(chatId: string, changes: ChatChange): ChatResult {
    if (listChatEvents(db, chatId).length === 0) return notFound;
    if (changes.archived === true && isAnswering(chatId)) return busy("the chat is still answering");
    saveChatChange(db, chatTaskId(chatId), chatId, changes);
    return { ok: true, chatId };
  }

  function list(): ChatSummary[] {
    const marksOfTask = readChatMarks(db);
    const marksOf = ({ chatId }: ChatStart) => marksOfTask(chatTaskId(chatId));
    const all = listChatStarts(db, Number.MAX_SAFE_INTEGER);
    return listedChats(all, marksOf, LIST_LIMIT).map((chat) => {
      const { title, pinned, archived } = marksOf(chat);
      const { chatId: id, text, timestamp: createdAt } = chat;
      return { id, title: title ?? text.slice(0, TITLE_CHARS), createdAt, pinned, archived };
    });
  }

  async function stopRunning(): Promise<void> {
    closed = true;
    waiting.close();
    for (const timer of repeating.values()) clearTimeout(timer);
    repeating.clear();
    const runs = [...running.values()];
    for (const run of runs) run.stop(APP_CLOSED);
    // runProgram always settles, at the latest a grace time after the stop.
    await Promise.all(runs.map((run) => run.done));
  }

  const runningNow = () =>
    running.size === 0 ? [] : [running.size === 1 ? "1 chat" : `${running.size} chats`];

  const resume = () => waiting.add(lastQuestions(db, "chat"));

  return { start, send, stop, change, get, list, running: runningNow, resume, stopRunning };
}
