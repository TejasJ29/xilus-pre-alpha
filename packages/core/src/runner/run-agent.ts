// Runs one agent on a task and writes every step to the event log while it happens.
// It does not change task status (run/build-task.ts does that).
//
// runProgram works for any command-line agent and holds the rules no adapter can change: the time
// limit, the stop of the whole process tree, and what may go in the log. runAgent is Claude Code.
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import type {
  AgentAdapter,
  AgentEvent,
  BuilderJob,
  Launch,
  LimitsCheck,
  LimitsProof,
  ModelPick,
  OutputReader,
  ProofPlace,
  ReaderOutcome,
} from "../agents/adapter.ts";
import {
  addSettings,
  claudeLaunch,
  PIPE_GRACE_MS,
  startProgram,
  type ProgramHandle,
  type RunOptions,
  type StartExtras,
  type ToolSettings,
} from "../claude.ts";
import { killTree } from "../process-tree.ts";
import { recordPlanLimits } from "../storage/tool-usage.ts";
import { recordReadings, type WindowReading } from "../storage/allowance.ts";
import type { Database } from "../storage/db.ts";
import { markProgram, thisApp } from "../old-program.ts";
import { saveBuilderProcess } from "../storage/builder-process.ts";
import { saveEvent, type NewEvent } from "../storage/events.ts";
import { cleanEvents, createClaudeReader, splitAllowance, type InitInfo } from "./record.ts";
import { CHANGES_FILES, createFileTools, type DoFileWork } from "./file-tools.ts";
import { clean } from "./redact.ts";
import { removeFolder } from "../remove-folder.ts";

export type RunLimits = {
  taskId: string;
  agentId: string;
  cwd: string;
  // Stop the run (whole process tree) if it is still going after this many ms.
  timeoutMs?: number;
  // After a stop or time-out, how long to wait for the process to close before giving up on it.
  // Only tests change this.
  stopGraceMs?: number;
  settings?: ToolSettings; // see LimitsProof
  startsIn?: string; // instead of cwd, see startsApart in LimitsProof
  doFileWork?: DoFileWork; // for an agent that asks the app for its files
  whyNotNow?: () => string | null; // see ConversationRules
  onRefusal?: (reason: string) => void;
  hideAccount?: (text: string) => string; // see AgentAdapter
  // Called right after the start with the process number. If it throws, the run is stopped.
  onStarted?: (pid: number) => void;
  // Every output line counts: one that is not a JSON object is then lost output too.
  strictOutput?: boolean;
  tool?: Pick<AgentAdapter, "id" | "planLimits">; // when it is not Claude: for the count of its usage
};

export type RunAgentOptions = RunOptions & RunLimits;

const STOP_GRACE_MS = 30_000;

export type RunResult = ReaderOutcome & {
  exitCode: number | null;
  stopped: boolean;
  timedOut: boolean; // the run hit timeoutMs and was killed (stopped is also true then)
  eventsLost: number;
  // The agent, or something it started, may still be alive: a stop failed, or its output stayed open.
  mayStillRun: boolean;
};

export type AgentResult = RunResult & {
  init: InitInfo | null; // the tools and MCP servers the agent said it started with
};

export type AgentRun<Result = AgentResult> = { stop: (reason?: string) => void; done: Promise<Result> };

export type RunExtras = Pick<StartExtras, "prefixArgs" | "pipeGraceMs">;

const NO_OUTCOME: ReaderOutcome = { sessionId: null, resultText: null, isError: false };

// Kills the process and everything under it; reports failure instead of throwing.
function killProcessTree(pid: number | undefined): { failed: boolean; output: string } {
  if (pid === undefined) return { failed: true, output: "no process id" };
  try {
    const result = killTree(pid);
    return { failed: result.status !== 0, output: result.output };
  } catch (err) {
    return { failed: true, output: err instanceof Error ? err.message : String(err) };
  }
}

// The end says what went wrong. Secrets are hidden first: a cut could leave half of one.
const MAX_LOGGED_STDERR = 4000;
const endOfStderr = (stderr: string) =>
  clean(stderr, Math.max(stderr.length, MAX_LOGGED_STDERR)).slice(-MAX_LOGGED_STDERR);

const errorMessage = (err: unknown) => (err instanceof Error ? err.message : String(err));

// `command` and `extras` exist so tests can run a fake program instead of Claude.
export function runAgent(
  db: Database,
  opts: RunAgentOptions,
  command = "claude",
  extras: RunExtras = {},
): AgentRun {
  const reader = createClaudeReader();
  const run = runProgram(db, opts, { launch: () => claudeLaunch(opts), reader }, command, extras);
  return { stop: run.stop, done: run.done.then((result) => ({ ...result, init: reader.init() })) };
}

// `launch` gives the program's arguments and `reader` understands its output. Both belong to an
// adapter, so nothing here relies on them behaving well.
export function runProgram(
  db: Database,
  opts: RunLimits,
  { launch, reader }: { launch: () => Launch; reader: OutputReader },
  command: string,
  extras: RunExtras = {},
): AgentRun<RunResult> {
  const ctx = { agentId: opts.agentId, taskId: opts.taskId };
  let stopped = false;
  let timedOut = false;
  let finished = false; // the process has exited (its pid may already belong to someone else)
  let eventsLost = 0;
  let mayStillRun = false;

  // A failed write must never stop the run or reject `done`. We count it and
  // log a short line (no payload, so no secrets) so the gap is not silent.
  function save(event: NewEvent) {
    try {
      saveEvent(db, { ...ctx, ...event });
    } catch (err) {
      eventsLost++;
      const reason = err instanceof Error ? err.message : "unknown error";
      console.error(`event log write failed (${event.type}, task ${opts.taskId}): ${reason}`);
    }
  }

  // Without the task id: any later event of an approved task would end its approval (approvedCommit
  // in storage/tasks.ts). A failed save only costs a number; it is no gap in the agent's output.
  function saveAllowance(readings: WindowReading[]) {
    try {
      recordReadings(db, { agentId: opts.agentId }, readings);
    } catch (err) {
      console.error(`could not save the allowance (task ${opts.taskId}): ${errorMessage(err)}`);
    }
  }

  // The same for another AI.
  function savePlanLimits(line: Record<string, unknown>) {
    const { tool, agentId } = opts;
    if (tool?.planLimits === undefined) return;
    try {
      const seen = tool.planLimits(line);
      if (seen.length > 0) recordPlanLimits(db, { tool: tool.id, agentId }, seen);
    } catch (err) {
      console.error(`could not save the limits of ${tool.id}: ${errorMessage(err)}`);
    }
  }
  const withTool = (event: NewEvent): NewEvent =>
    opts.tool !== undefined && event.type === "usage_recorded"
      ? { ...event, payload: { ...event.payload, tool: opts.tool.id } }
      : event;

  let gapNoted = false;
  // Part of the output could not be logged. Said once in the log, so the gap is not silent there either.
  function noteGap() {
    eventsLost++;
    if (gapNoted) return;
    gapNoted = true;
    const message = "part of the agent's output could not be logged";
    save({ type: "error", payload: { kind: "adapter", message } });
  }

  function logLine(line: Record<string, unknown>) {
    try {
      const { events: found, readings } = splitAllowance(reader.read(line));
      saveAllowance(readings);
      savePlanLimits(line);
      const events = cleanEvents(found, ctx);
      for (const event of events) save(withTool(event));
      if (events.length < found.length) noteGap();
    } catch {
      noteGap(); // the error text may quote the output, so it is not logged
    }
  }

  // Work with files that the app does for the agent goes in the log here, where it is done: never as the
  // agent's program tells it.
  function logged(doFileWork: DoFileWork): DoFileWork {
    const log = (events: AgentEvent[]) => cleanEvents(events, ctx).forEach(save);
    return async (work) => {
      const { tool, input, id: toolUseId = null } = work;
      log([{ type: "tool_called", payload: { tool, toolUseId, input } }]);
      const result = await doFileWork(work);
      if (settled) return result; // a long search can end after the run; nothing of it counts any more
      if (!result.ok) log([{ type: "error", payload: { kind: "tool", toolUseId, message: result.text } }]);
      else if (CHANGES_FILES.has(tool)) log([{ type: "file_changed", payload: { path: input.path, tool } }]);
      return result;
    };
  }

  // What the program itself printed. A message without its text is better than one with an address in it.
  function ownMessage(text: string): string {
    try {
      return opts.hideAccount === undefined ? text : opts.hideAccount(text);
    } catch {
      return "";
    }
  }

  function outcome(): ReaderOutcome {
    try {
      const { sessionId, resultText, isError } = reader.outcome();
      // Checked at run time too: an adapter that leaves something out must not count as a success.
      return {
        sessionId,
        resultText: typeof resultText === "string" ? resultText : null,
        isError: isError !== false,
      };
    } catch {
      return { ...NO_OUTCOME, isError: true }; // an unreadable ending is never a good one
    }
  }

  // The program could not even start (not installed, refused by Windows, bad arguments).
  // That is a failed run, not an exception. The message never contains the prompt.
  function failedStart(err: unknown): AgentRun<RunResult> {
    save({ type: "error", payload: { kind: "process", exitCode: null, stderr: clean(errorMessage(err)) } });
    const result = {
      ...NO_OUTCOME,
      exitCode: null,
      stopped: false,
      timedOut: false,
      eventsLost,
      mayStillRun,
    };
    return { stop: () => {}, done: Promise.resolve(result) };
  }

  let handle: ProgramHandle;
  try {
    // Each event is saved right away, so the dashboard can show progress live.
    const { settings, whyNotNow, onRefusal } = opts;
    const doFileWork = opts.doFileWork && logged(opts.doFileWork);
    const rules = { whyNotNow, onRefusal };
    const spec = { cwd: opts.startsIn ?? opts.cwd, launch, settings, doFileWork, rules };
    handle = startProgram(spec, command, { ...extras, onEvent: logLine });
  } catch (err) {
    return failedStart(err);
  }
  // Set on exit, not only on close: a background process can keep the pipes open long after the
  // agent is gone, and stop() must never send taskkill to a pid that may have been reused.
  handle.child.on("exit", () => {
    finished = true;
  });

  // `done` resolves exactly once: when the process closes, or when we give up waiting for it.
  let settle: (result: RunResult) => void = () => {};
  let settled = false;
  let graceTimer: ReturnType<typeof setTimeout> | undefined;
  function finish(result: RunResult) {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    clearTimeout(graceTimer);
    settle(result);
  }

  function resultFor(exitCode: number | null): RunResult {
    const otherLines = opts.strictOutput === true && handle.printedOther() ? 1 : 0;
    return {
      ...outcome(),
      exitCode,
      stopped,
      timedOut,
      eventsLost: eventsLost + handle.droppedLines() + otherLines,
      mayStillRun,
    };
  }

  function stop(reason = "stopped by user") {
    if (stopped || finished) return;
    stopped = true;
    handle.hangUp();
    // Kill the whole tree: killing only the parent can leave its children running.
    const { failed: killFailed, output } = killProcessTree(handle.child.pid);
    const payload: Record<string, unknown> = { kind: "stopped", reason };
    if (killFailed) {
      mayStillRun = true;
      payload.killFailed = true;
      payload.output = clean(output);
      // Second try: at least end the agent process itself.
      try {
        handle.child.kill();
      } catch {
        // nothing more we can do; the grace timer below still ends the run
      }
    }
    save({ type: "error", payload });
    // If the process still has not closed after the grace time, give up on it, so whoever
    // waits on `done` (for example the one-plan-at-a-time lock) is never held forever.
    graceTimer = setTimeout(() => {
      if (finished || settled) return;
      mayStillRun = true;
      save({ type: "error", payload: { kind: "stuck", reason: "the process did not close after the stop" } });
      finish(resultFor(null));
    }, opts.stopGraceMs ?? STOP_GRACE_MS);
  }

  // A hung agent must not block forever: stop it the same way a user would.
  const timer =
    opts.timeoutMs === undefined
      ? undefined
      : setTimeout(() => {
          if (stopped || finished) return;
          timedOut = true;
          stop("timed out");
        }, opts.timeoutMs);

  const done = new Promise<RunResult>((resolve) => {
    settle = resolve;
  });
  try {
    if (handle.child.pid !== undefined) opts.onStarted?.(handle.child.pid);
  } catch (err) {
    console.error(`could not note the program of task ${opts.taskId}: ${errorMessage(err)}`);
    stop("the app could not note which program it started");
  }

  handle.done.then(
    ({ code, stderr, pipesHeld }) => {
      finished = true;
      if (pipesHeld) mayStillRun = true;
      if (settled) return; // we already gave up on this process after a stop
      if (code !== 0 && !stopped) {
        const said = endOfStderr(ownMessage(stderr));
        save({ type: "error", payload: { kind: "process", exitCode: code, stderr: said } });
      }
      finish(resultFor(code));
    },
    (err: unknown) => {
      finished = true;
      if (settled) return;
      // The program could not even start (for example it was refused by Windows).
      save({ type: "error", payload: { kind: "process", exitCode: null, stderr: clean(errorMessage(err)) } });
      finish({ ...resultFor(null), ...NO_OUTCOME });
    },
  );

  return { stop, done };
}

// How long one question of a proof may take. Long, because the first start of a big program is slow
// on Windows, where a virus scanner reads it first.
const QUESTION_LIMIT_MS = 60_000;
const MAX_ANSWER_CHARS = 1024 * 1024;
const MAX_MODELS_CHARS = 8 * 1024 * 1024; // about 2000 characters for each model

export type BuilderLimits = RunLimits & {
  ownDir: string; // absolute, outside the worktree: only used for a tool that needs a proof
  questionLimitMs?: number; // only tests change this
};

export type BuilderResult = RunResult & {
  refusal: string | null; // why the agent was never started, such as: its tool did not prove its limits
  // False when part of the output is missing, for a tool whose limits are read from all of it.
  outputWhole: boolean;
};

const NOT_PROVEN = "the builder did not prove its limits";

// The top folder of the worktree, for names, and all of it, for links. Null when the tool may start.
function folderProblem(cwd: string, { refuses, followsLinks }: LimitsProof): string | null {
  const names = new Set(refuses.map((name) => name.toLowerCase()));
  const folders = [cwd];
  for (let folder = folders.pop(); folder !== undefined; folder = folders.pop()) {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the worktree the app made, and folders in it
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      const shown = JSON.stringify(clean(relative(cwd, path), 200));
      if (folder === cwd && names.has(entry.name.toLowerCase())) {
        return `this agent cannot work in a project with ${shown}: its tool would take settings or programs from it`;
      }
      // On Windows a junction counts as a link too.
      if (followsLinks && entry.isSymbolicLink()) {
        return `this agent cannot work in a project with links to other places: ${shown}`;
      }
      if (entry.isDirectory()) folders.push(path);
    }
  }
  return null;
}

// True if `folder` is not `other` and not somewhere in it.
function isApart(folder: string, other: string): boolean {
  const path = relative(other, folder);
  return path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path);
}

// Where the program starts, see startsApart.
const startFolder = ({ cwd, ownDir }: ProofPlace, { startsApart }: LimitsProof) =>
  startsApart === true ? join(ownDir, "work") : cwd;

// A new, empty folder with only the adapter's files in it.
function prepareOwnDir(ownDir: string, files: Record<string, string>): void {
  removeFolder(ownDir);
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the app's own folder for this run
  mkdirSync(ownDir, { recursive: true });
  for (const [name, text] of Object.entries(files)) {
    const path = join(ownDir, name);
    if (path === ownDir || isApart(path, ownDir)) throw new Error("outside its folder");
    /* eslint-disable security/detect-non-literal-fs-filename -- checked just above */
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    /* eslint-enable security/detect-non-literal-fs-filename */
  }
}

type Answer = { text: string | null; mayStillRun: boolean };
type Asking = { stop: () => boolean; done: Promise<Answer> };

// Runs one question and collects all it prints. The text is null unless the program ended well and
// nothing of its answer is missing.
function ask(
  spec: Parameters<typeof startProgram>[0],
  command: string,
  extras: RunExtras,
  ms: number,
  graceMs: number, // how long to wait for its end after it was stopped
  maxChars = MAX_ANSWER_CHARS,
): Asking {
  const handle = startProgram(spec, command, extras);
  let text = "";
  let tooLong = false;
  let ended = false;
  let killFailed = false;
  handle.child.stdout!.on("data", (chunk: string) => {
    tooLong ||= text.length + chunk.length > maxChars;
    if (!tooLong) text += chunk;
  });
  handle.child.on("exit", () => {
    ended = true;
  });
  let giveUp: () => void = () => {};
  const gaveUp = new Promise<Answer>((resolve) => {
    giveUp = () => resolve({ text: null, mayStillRun: true });
  });
  let graceTimer: ReturnType<typeof setTimeout> | undefined;
  let isStopped = false;
  // False if something of it still runs for sure. If not, its end tells: something it started can still
  // hold the output. An end that does not come tells the same.
  const stop = () => {
    isStopped = true;
    if (!ended && killProcessTree(handle.child.pid).failed) {
      killFailed = true;
      handle.child.kill();
    }
    graceTimer ??= setTimeout(giveUp, graceMs);
    return !killFailed;
  };
  const timer = setTimeout(() => {
    if (!stop()) giveUp();
  }, ms);
  const end = handle.done.then(
    ({ code, pipesHeld }) => ({
      text: code === 0 && !pipesHeld && !tooLong && !isStopped ? text : null,
      mayStillRun: pipesHeld || killFailed,
    }),
    () => ({ text: null, mayStillRun: false }),
  );
  const done = Promise.race([end, gaveUp]).finally(() => {
    clearTimeout(timer);
    clearTimeout(graceTimer);
  });
  return { stop, done };
}

// The adapter's answer is not trusted to have the right form.
function questionProblem(check: LimitsCheck | undefined): string | null {
  if (check?.kind === "kept") return null;
  const reason: unknown = check?.kind === "broken" || check?.kind === "missing" ? check.reason : null;
  return typeof reason === "string" && reason.trim() !== "" ? clean(reason, 300) : NOT_PROVEN;
}

type ProofOptions = Pick<BuilderLimits, "timeoutMs" | "stopGraceMs" | "questionLimitMs">;

// Asks a tool for its limits, with nothing of it started before every answer was good. Used right before
// every run, and when the user switches the tool on.
function createProof(
  { id }: AgentAdapter,
  asked: LimitsProof,
  place: ProofPlace,
  opts: ProofOptions,
  command: string,
  extras: RunExtras,
) {
  const { cwd, ownDir } = place;
  const startedAt = Date.now();
  const timeLeft = () => (opts.timeoutMs === undefined ? Infinity : startedAt + opts.timeoutMs - Date.now());
  let stopReason: string | null = null;
  let mayStillRun = false;
  let stopNow: (reason: string) => void = () => {};

  const notRun = (refusal: string | null, timedOut = false): BuilderResult => ({
    ...NO_OUTCOME,
    exitCode: null,
    stopped: stopReason !== null,
    timedOut,
    eventsLost: 0,
    mayStillRun,
    refusal,
    outputWhole: true,
  });

  // The settings when everything was answered well, otherwise the reason or the stop.
  async function askAll(): Promise<ToolSettings | BuilderResult> {
    const problem = asked.problem?.() ?? folderProblem(cwd, asked);
    if (problem !== null) return notRun(problem);
    prepareOwnDir(ownDir, asked.files(place));
    const startsIn = startFolder(place, asked);
    // Without `recursive` it fails when the adapter has put something there already.
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- in the app's own folder for this run
    if (startsIn !== cwd) mkdirSync(startsIn);
    // A copy, so nothing can change it between the questions and the run.
    const settings = Object.freeze({
      toolId: id,
      ownDir,
      values: Object.freeze({ ...asked.settings(place) }),
    });
    addSettings({}, settings); // throws here already if one is not allowed
    if (asked.questions.length === 0) return notRun(NOT_PROVEN);
    const graceMs = opts.stopGraceMs ?? STOP_GRACE_MS;
    for (const { args, conversation, check } of asked.questions) {
      const ms = Math.min(opts.questionLimitMs ?? QUESTION_LIMIT_MS, Math.max(timeLeft(), 0));
      const launch = () => ({ args, conversation: conversation?.(place) });
      const asking = ask({ cwd: startsIn, launch, settings }, command, extras, ms, graceMs);
      stopNow = () => {
        if (!asking.stop()) mayStillRun = true;
      };
      const answer = await asking.done;
      stopNow = () => {};
      if (answer.mayStillRun) mayStillRun = true;
      if (stopReason !== null) return notRun(null);
      if (timeLeft() <= 0) {
        stopReason = "timed out";
        return notRun(null, true);
      }
      if (mayStillRun) return notRun("a check of the builder's limits may still be running");
      if (answer.text === null) return notRun("the builder's tool did not say what it can do");
      const wrong = questionProblem(check(answer.text, place));
      if (wrong !== null) return notRun(wrong);
    }
    return settings;
  }

  return {
    notRun,
    timeLeft,
    // Its folder is emptied, so it must never be the worktree or hold it.
    isSafe: isAbsolute(ownDir) && isApart(ownDir, cwd) && isApart(cwd, ownDir),
    // The error may quote private settings.
    prove: () => askAll().catch(() => notRun(NOT_PROVEN)),
    isStopped: () => stopReason !== null,
    // From now on a stop goes to the run itself.
    handOver: (stop: (reason: string) => void) => (stopNow = stop),
    stop(reason = "stopped by user") {
      stopReason ??= reason;
      stopNow(reason);
    },
    removeOwnDir() {
      try {
        removeFolder(ownDir);
      } catch {
        // Its name only: the next run of this task tries again before it starts.
        console.error(`could not remove the settings folder ${basename(ownDir)}`);
      }
    },
  };
}

// Runs a builder. A tool that needs a proof (see LimitsProof) must give it here first, in the same
// folder and with the same settings as the run: no adapter can leave that out or answer for the tool.
// A tool without one is started as it is, and is judged by what its run reports (run/build-task.ts).
export function runBuilder(
  db: Database,
  opts: BuilderLimits,
  { adapter, job, reader }: { adapter: AgentAdapter; job: BuilderJob; reader: OutputReader },
  command: string,
  extras: RunExtras = {},
): AgentRun<BuilderResult> {
  const canOnlyRead = adapter.proof?.startsApart === true || adapter.proof?.provesReading === true;
  if (job.readOnly === true && !canOnlyRead) {
    throw new Error("this tool cannot be held to only reading");
  }
  const tool = adapter.id === "claude" ? undefined : adapter;
  let refusal: string | null = null;
  const onRefusal = (reason: string) => (refusal = questionProblem({ kind: "broken", reason }));
  const launch = () => adapter.launch(job);
  if (adapter.proof === undefined) {
    // Not for a tool with a proof: that starts more than one program, so after a crash nobody can tell.
    const from = Date.now();
    const onStarted = (pid: number) =>
      saveBuilderProcess(db, opts.taskId, { ...markProgram(pid, from), app: thisApp() });
    const rules = { onStarted, onRefusal, hideAccount: adapter.hideAccount };
    const run = runProgram(db, { ...opts, ...rules, tool }, { launch, reader }, command, extras);
    return {
      stop: run.stop,
      done: run.done.then((result) => ({ ...result, refusal, outputWhole: true })),
    };
  }

  const place: ProofPlace = { cwd: job.cwd, ownDir: opts.ownDir, model: job.model, readOnly: job.readOnly };
  const proof = createProof(adapter, adapter.proof, place, opts, command, extras);

  async function run(): Promise<BuilderResult> {
    if (!proof.isSafe) return proof.notRun(NOT_PROVEN);
    try {
      // The Lead with a tool that is off: it is not even started for the proof.
      const isOff = job.readOnly === true ? (opts.whyNotNow?.() ?? null) : null;
      if (isOff !== null) return proof.notRun(isOff);
      const proven = await proof.prove();
      if (!("values" in proven)) return proven;
      if (proof.isStopped()) return proof.notRun(null);
      // A proof takes a while. The user may have switched the agent off meanwhile.
      const whyNotNow = () => opts.whyNotNow?.() ?? adapter.proof!.problem?.() ?? null;
      const whyNot = whyNotNow();
      if (whyNot !== null) return proof.notRun(whyNot);
      const limits = { ...opts, timeoutMs: opts.timeoutMs && Math.max(proof.timeLeft(), 1) };
      const started = runProgram(
        db,
        {
          ...limits,
          whyNotNow,
          onRefusal,
          hideAccount: adapter.hideAccount,
          settings: proven,
          strictOutput: true,
          tool,
          startsIn: startFolder(place, adapter.proof!),
          doFileWork: createFileTools(job.cwd, { readOnly: job.readOnly === true }),
        },
        { launch, reader },
        command,
        extras,
      );
      proof.handOver(started.stop);
      const result = await started.done;
      return { ...result, refusal, outputWhole: result.eventsLost === 0 && !result.mayStillRun };
    } finally {
      proof.removeOwnDir();
    }
  }

  return { stop: proof.stop, done: run() };
}

// Only the proof, without a run: may this tool be switched on? Null means that its limits are kept. A
// reason holds nothing the tool printed but names. It proves nothing for later: every run asks again.
export function proveLimits(
  adapter: AgentAdapter,
  place: ProofPlace,
  command: string,
  opts: ProofOptions = {},
  extras: RunExtras = {},
): AgentRun<string | null> {
  if (adapter.proof === undefined) return { stop: () => {}, done: Promise.resolve(NOT_PROVEN) };
  const proof = createProof(adapter, adapter.proof, place, opts, command, extras);

  async function run(): Promise<string | null> {
    if (!proof.isSafe) return NOT_PROVEN;
    try {
      const result = await proof.prove();
      if ("values" in result) return proof.isStopped() ? "it was stopped" : null;
      if (result.refusal !== null) return result.refusal;
      return result.timedOut ? "it took too long to answer" : "it was stopped";
    } finally {
      proof.removeOwnDir();
    }
  }
  return { stop: proof.stop, done: run() };
}

// Asks a tool which models the user could choose (see ModelPick). Null: it gave no whole answer in time.
export function askModels(
  { id }: Pick<AgentAdapter, "id">,
  { args, files, settings }: ModelPick,
  { cwd, ownDir }: { cwd: string; ownDir: string },
  command: string,
  opts: { timeoutMs: number },
  extras: RunExtras = {},
): AgentRun<string | null> {
  try {
    prepareOwnDir(ownDir, files(ownDir));
    const own = { toolId: id, ownDir, values: settings(ownDir) };
    const spec = { cwd, launch: () => ({ args }), settings: own };
    const asking = ask(spec, command, extras, opts.timeoutMs, PIPE_GRACE_MS, MAX_MODELS_CHARS);
    return { stop: () => void asking.stop(), done: asking.done.then(({ text }) => text) };
  } catch {
    return { stop: () => {}, done: Promise.resolve(null) }; // the error may quote private settings
  }
}
