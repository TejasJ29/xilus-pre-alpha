// Asks a read-only reviewer agent to check one finished task, or a whole finished plan, and records the verdict.
// It does not change task status (run/check-work.ts and run/check-plan.ts act on the verdict).
import { realpathSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import type { StartExtras } from "../claude.ts";
import type { InitInfo } from "../runner/record.ts";
import { clean, cleanDeep } from "../runner/redact.ts";
import { runReader } from "../runner/run-reader.ts";
import type { Database } from "../storage/db.ts";
import { saveEvent, type NewEvent } from "../storage/events.ts";
import { getTask, hasControlChars } from "../storage/tasks.ts";
import { isInsideDir, isUncPath } from "../worktree.ts";
import { buildPlanReviewPrompt, type PlanPromptInput } from "./plan-prompt.ts";
import { buildReviewerPrompt } from "./reviewer-prompt.ts";

// Callers must treat "unclear" exactly like "fail": only "pass" may move a task forward.
export type Verdict = "pass" | "fail" | "unclear";

export type ReviewResult = {
  verdict: Verdict;
  findings: string;
  sessionId: string | null;
  eventsLost: number;
  // So a screen can say why there is no verdict. A time-out sets both (like AgentResult).
  stopped: boolean;
  timedOut: boolean;
  // The reviewer, or something it started, may still be alive in worktreePath. Never with a verdict.
  mayStillRun: boolean;
};

// What a review of a task and of a whole plan have in common.
type FolderInput = {
  worktreePath: string;
  changedFiles: string[];
  // Those of them that decide what `npm run check` does; the reviewer is warned about them.
  checkFiles?: string[];
  checksSummary: string;
  // The commit that is checked out in worktreePath. Saved with the verdict.
  commit?: string;
  // Taken out of worktreePath, so that they cannot instruct the reviewer (own-copy.ts).
  removedFiles?: string[];
  // Where the user said that what looks like a key is not secret.
  notSecret?: string[];
  // When given, worktreePath must be inside this folder.
  worktreesRoot?: string;
};

export type ReviewInput = FolderInput & {
  taskId: string;
  userNotes?: string[]; // what the user asked for when sending earlier work back
  difference?: { text: string; cutFiles: number }; // see ReviewPromptInput
};

export type PlanReviewInput = FolderInput & {
  logId: string; // the id the events get in place of a task's
  facts: Record<string, unknown>; // saved with the verdict: what exactly was reviewed
  plan: PlanPromptInput["plan"];
  cancelledTasks: string[]; // their goals
  notFromTasks: string[]; // changed files that came along with other commits
  diff: string; // the whole difference, checked by the caller against MAX_PLAN_DIFF_CHARS
};

export const REVIEW_MODEL = "sonnet";

// A stuck review would hold the merge gate for ever. Ten minutes is far more than reading one
// task's changes should take, and is the same limit the lead agent gets.
export const REVIEW_TIME_LIMIT_MS = 10 * 60_000;

// `prefixArgs` and `pipeGraceMs` are only for tests.
// `onStart` receives the running reviewer's stop function, so the user or a server can stop it.
export type ReviewExtras = Pick<StartExtras, "prefixArgs" | "pipeGraceMs"> & {
  timeoutMs?: number;
  onStart?: (stop: () => void) => void;
};

const READ_ONLY_TOOLS = new Set(["Read", "Grep", "Glob"]);

// Strict on purpose: the reviewer's text is untrusted. Only the first non-empty
// line counts, and it must be exactly PASS or FAIL (optionally in markdown bold).
export function parseVerdict(resultText: string | null): Verdict {
  const firstLine = resultText?.split(/\r?\n/).find((line) => line.trim() !== "");
  const word = firstLine?.trim().replace(/^\*\*(.*)\*\*$/, "$1");
  if (word === "PASS") return "pass";
  if (word === "FAIL") return "fail";
  return "unclear";
}

// The reviewer must really have run with only the read tools and no MCP servers. The run's init
// event says what it had; if that is missing or shows more, its verdict cannot be trusted.
export function sandboxProblem(init: InitInfo | null): string | null {
  if (init === null) return "the run did not report how it started";
  if (init.refusal !== undefined) return init.refusal;
  if (init.tools === null) return "the run did not list its tools";
  if (init.tools.some((tool) => !READ_ONLY_TOOLS.has(tool))) {
    return "the run had tools other than Read, Grep and Glob";
  }
  if (init.mcpServers === null) return "the run did not list its MCP servers";
  if (init.mcpServers > 0) return "the run loaded MCP servers";
  return null;
}

function validate(input: FolderInput): void {
  const {
    changedFiles,
    checkFiles = [],
    removedFiles = [],
    notSecret = [],
    worktreePath,
    worktreesRoot,
  } = input;
  // A newline in a name could add fake lines or headings to the reviewer prompt.
  const badFile = (f: unknown) => typeof f !== "string" || f.trim() === "" || hasControlChars(f, false);
  for (const [name, files] of Object.entries({ changedFiles, checkFiles, removedFiles, notSecret })) {
    if (!Array.isArray(files) || files.some(badFile)) {
      throw new Error(`${name} must be an array of non-empty strings without NUL or newline characters`);
    }
  }
  if (typeof input.checksSummary !== "string") throw new Error("checksSummary must be a string");
  if (typeof worktreePath !== "string" || !isAbsolute(worktreePath)) {
    throw new Error("worktreePath must be an absolute path");
  }
  // A network path would make the reviewer read (and Windows authenticate to) another machine.
  if (isUncPath(worktreePath)) throw new Error("worktreePath must be a local path, not a network path");
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- checked to be an absolute directory; only used as cwd
  if (!statSync(worktreePath, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error("worktreePath must be an existing directory");
  }
  if (worktreesRoot !== undefined) {
    if (typeof worktreesRoot !== "string" || !isAbsolute(worktreesRoot) || isUncPath(worktreesRoot)) {
      throw new Error("worktreesRoot must be an absolute local path");
    }
    // Real paths, so a junction or link inside the root cannot point the reviewer somewhere else.
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- checked absolute local paths
    const real = (p: string) => (statSync(p, { throwIfNoEntry: false }) ? realpathSync.native(p) : p);
    if (!isInsideDir(real(worktreesRoot), real(worktreePath))) {
      throw new Error("worktreePath must be inside the worktrees folder");
    }
  }
}

// `command` and `extras` exist so tests can run a fake program instead of Claude.
export async function runReview(
  db: Database,
  input: ReviewInput,
  command?: string,
  extras: ReviewExtras = {},
): Promise<ReviewResult> {
  validate(input);
  const task = getTask(db, input.taskId);
  if (!task) throw new Error(`task not found: ${input.taskId}`);

  const { changedFiles, checkFiles, checksSummary, userNotes, commit, worktreePath } = input;
  const { difference, removedFiles, notSecret } = input;
  const prompt = buildReviewerPrompt({
    task,
    changedFiles,
    checkFiles,
    checksSummary,
    userNotes,
    difference,
    removedFiles,
    notSecret,
  });
  // The log says when the reviewer did not see everything.
  const facts = difference?.cutFiles ? { filesNotShownWhole: difference.cutFiles } : {};
  return review(db, { logId: task.id, facts, prompt, worktreePath, commit }, command, extras);
}

// The same reviewer, with the same limits, for everything a plan would bring into main.
export async function runPlanReview(
  db: Database,
  input: PlanReviewInput,
  command?: string,
  extras: ReviewExtras = {},
): Promise<ReviewResult> {
  validate(input);
  const { logId, facts, worktreePath, commit } = input;
  const prompt = buildPlanReviewPrompt(input);
  return review(db, { logId, facts, prompt, worktreePath, commit }, command, extras);
}

type Review = Pick<PlanReviewInput, "logId" | "facts" | "worktreePath" | "commit"> & { prompt: string };

async function review(
  db: Database,
  { logId, facts, prompt, worktreePath, commit }: Review,
  command: string | undefined,
  extras: ReviewExtras,
): Promise<ReviewResult> {
  const { timeoutMs = REVIEW_TIME_LIMIT_MS, onStart, ...startExtras } = extras;
  const run = runReader(
    db,
    "reviewer",
    {
      taskId: logId,
      agentId: "reviewer",
      prompt,
      cwd: worktreePath,
      model: REVIEW_MODEL,
      tools: ["Read", "Grep", "Glob"], // read-only: no Bash, Edit or Write
      sandboxed: true, // keeps those reads inside the worktree and loads no settings files or MCP servers
      timeoutMs,
      // No resumeSessionId: the reviewer always starts fresh, so it is not biased by the builder.
    },
    command,
    startExtras,
  );
  // Remembered here too: runAgent ignores a stop once the process has exited, but its result may
  // still be on the way, and someone who pressed stop must never see that turn into a pass.
  let stopRequested = false;
  onStart?.(() => {
    stopRequested = true;
    run.stop();
  });
  const result = await run.done;
  const stopped = stopRequested || result.stopped;
  const { timedOut, mayStillRun } = result;

  // From here on nothing may throw: the caller has to learn about mayStillRun.
  let saved = true;
  const save = (event: NewEvent) => {
    try {
      saveEvent(db, { taskId: logId, agentId: "reviewer", ...event });
    } catch (err) {
      saved = false;
      console.error(`could not save the review of ${logId}: ${clean(String(err), 200)}`);
    }
  };

  // A crash, a stop, an error result, a run that is not completely over or one that had more than
  // the read tools means no trustworthy verdict, whatever the text says.
  const exitedCleanly = result.exitCode === 0 && !stopped;
  const problem = sandboxProblem(result.init);
  if (exitedCleanly && problem !== null) {
    save({
      type: "error",
      payload: { kind: "sandbox", reason: problem, tools: cleanDeep(result.init?.tools ?? null, 100) },
    });
  }
  const trusted = exitedCleanly && !mayStillRun && !result.isError && problem === null;
  const verdict = trusted ? parseVerdict(result.resultText) : "unclear";
  // Without an answer the user reads why there is none, if the tool said so.
  const why = result.init?.refusal ?? result.said;
  const findings = clean(result.resultText ?? (why === null ? "" : `The reviewer could not work: ${why}`));

  save({
    type: "review_result",
    payload: {
      ...facts,
      passed: verdict === "pass",
      // Does not count yet: the caller must look at what changed meanwhile (recordReviewCompared).
      ...(verdict === "pass" ? { toCompare: true } : {}),
      verdict,
      findings,
      stopped,
      timedOut,
      mayStillRun,
      commit: commit ?? null,
    },
  });

  const { sessionId, eventsLost } = result;
  // A verdict that is not in the log does not count.
  const known = saved ? verdict : "unclear";
  return { verdict: known, findings, sessionId, eventsLost, stopped, timedOut, mayStillRun };
}
