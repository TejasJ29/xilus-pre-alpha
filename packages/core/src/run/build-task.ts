// Runs one claimed task: worktree, builder agent, limits, commit. It ends in 'review' or 'blocked'.
// Also runs a fix round: the same agent again, in the same worktree, when its work did not pass.
import { mkdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { LimitsCheck, LimitsReader } from "../agents/adapter.ts";
import type { AgentRegistry, FoundAgent } from "../agents/registry.ts";
import { placesOf } from "../gate/secret-scan.ts";
import { runBuilder, type BuilderResult, type RunExtras } from "../runner/run-agent.ts";
import { pickRecord, SHADOW_AGENT } from "../shadow/pick-skills.ts";
import { saveBuilderStarting } from "../storage/builder-process.ts";
import { adviceFor, lastRepair } from "../storage/repairs.ts";
import { leadLook } from "./lead-look.ts";
import type { RepairOptions } from "./repair.ts";
import { saveBuilderLimits, unfinishedWork } from "../storage/resume.ts";
import { usesClaudeAllowance } from "../agents/claude-adapter.ts";
import type { AllowancePause } from "../storage/allowance.ts";
import type { Database } from "../storage/db.ts";
import {
  cutOffPayload,
  lastWords,
  newestEventId,
  pausePayload,
  usedToolSince,
  type Fix,
  type FolderWork,
} from "../storage/pauses.ts";
import { allowedIn, secretsPayload } from "../storage/secrets.ts";
import {
  changeTaskStatus,
  getTask,
  handInUnchanged,
  planCollected,
  recordTaskStarted,
  setTaskWorkspace,
  tryReport,
  userNotes,
  type Task,
} from "../storage/tasks.ts";
import { latestTaskEvent } from "../storage/events.ts";
import { roleAdvice } from "../templates/roles.ts";
import { findQuestion, MAX_QUESTIONS } from "../team/read-messages.ts";
import { saveNotes, saveUnasked, teamView } from "../team/team-view.ts";
import { addWorktree, gitLinkProblem, readGitLink, removeHalfWorktree } from "../worktree.ts";
import type { AgentCountOptions } from "./agent-count.ts";
import { buildBuilderPrompt, type BuilderPromptInput } from "./builder-prompt.ts";
import { pickForTry, recordedSkills, roleOf, type ShadowConfig } from "./builder-skills.ts";
import { commitCheck, saveAddedCheck } from "./basic-check.ts";
import { checkFilesOf, hasCheckScript } from "./check-scripts.ts";
import type { PlanRepo } from "./plan-branch.ts";
import type { ChecksConfig } from "./check-work.ts";
import { startPoint } from "./collect-work.ts";
import { commitWork, NOTHING_CHANGED } from "./commit-work.ts";
import { shortReason } from "./findings.ts";
import { passQuestionOn } from "./pass-question.ts";
import { AllowancePaused, passGate, pauseText, type PauseNow } from "./pausing.ts";

export const BUILD_TIME_LIMIT_MS = 30 * 60_000;

export type BuildConfig = {
  worktreesRoot: string; // absolute; each task gets a folder in it named after its id
  agents: Pick<AgentRegistry, "find"> & Partial<Pick<AgentRegistry, "availableIds">>; // the latter: to hand on
  timeoutMs?: number;
  cancelWaitMs?: number; // how long a cancel waits for the builder to end
  // How finished work is checked. Without it nothing is checked: a task then stays in 'review' and
  // never counts as passed.
  checks?: ChecksConfig;
  shadow?: ShadowConfig; // only for tests
  agentsAtOnce?: AgentCountOptions;
  repair?: RepairOptions; // set: the app repairs small problems itself (repair.ts)
  // The rest is only for tests: a fake program instead of the agent's own, and a separate hooks folder.
  command?: string;
  extras?: RunExtras;
  emptyHooksDir?: string;
};

// Holds a folder for each run of a tool that needs settings of its own (see LimitsProof).
export const agentSettingsRoot = (worktreesRoot: string) => join(dirname(worktreesRoot), "agent-settings");

// Shared with the task runner, which sets `stopped` and calls stopAgent to end what is running now:
// a builder, a gate, a review, or a wait for a free place.
export type BuildControl = {
  stopped: boolean;
  stopAgent: () => void;
  stopReason?: string; // why, if the user asked for it
  closing?: boolean; // the app is closing: what is cut off is picked up at the next start
  stillRunning?: boolean; // set here when something this job started may still be alive
  phase?: "checking" | "reviewing" | "lead_deciding"; // for a task in 'review'; a whole plan has no "lead_deciding"
  // Set while the Lead decides on the task: the user took the decision back, so only its run (or its
  // correction, while that waits for a free place) is ended. The work itself is not touched.
  endLead?: () => void;
  pauseNow: PauseNow; // see passGate
  // Ends a builder of Claude because the allowance runs low. Not set while anything else runs: a reviewer or a
  // skill pick is short and may finish, and the project's checks use no allowance.
  pauseAgent?: (pause: AllowancePause) => void;
};

// Ends what runs now and everything it started.
export function stopJob(control: BuildControl, reason?: string): void {
  control.stopReason ??= reason; // the first reason given stays
  control.stopped = true;
  control.stopAgent();
}

// Every agent must prove, after the run, that it kept to its limits. No proof is a problem too,
// also when the adapter's own check fails or gives an answer we do not know.
function checkLimits(reader: LimitsReader, outputWhole: boolean): LimitsCheck {
  const missing = { kind: "missing", reason: "the builder did not prove its limits" } as const;
  try {
    const check = reader.limits() as LimitsCheck | undefined;
    if (check?.kind === "kept" && !outputWhole) {
      return { ...missing, reason: "part of the builder's output was lost, so its limits are not proven" };
    }
    if (check?.kind === "kept") return check;
    if (check?.kind !== "broken" && check?.kind !== "missing") return missing;
    // An empty reason must not read as "no problem" further on.
    const { reason } = check as { reason?: unknown };
    return typeof reason === "string" && reason.trim() !== "" ? check : { ...check, reason: missing.reason };
  } catch {
    return missing;
  }
}

export const stopText = (control: BuildControl) => control.stopReason ?? "the builder was stopped";

export const CLOSED_REASON = "the app was closed while this step was running";

// The step's agent may not run. Another one may be able to do it (hand-over.ts).
export class AgentUnusable extends Error {}

// The agent left everything as it was although the checks or the reviewer want something else.
class StuckInFix extends Error {}

// Saved with the block of a step that another agent may solve.
export type HandOverWhy = "failed_rounds" | "agent_unusable";

// The app closed while a builder ran. `unproven`: see TaskPause.
class AppClosed extends Error {
  readonly unproven: boolean;
  constructor(unproven: boolean) {
    super(CLOSED_REASON);
    this.unproven = unproven;
  }
}

function runProblem(result: BuilderResult, limits: LimitsCheck, control: BuildControl): string | null {
  if (control.stopReason !== undefined) return control.stopReason;
  if (result.timedOut) return "the builder ran out of time";
  if (control.stopped || result.stopped) return stopText(control);
  if (result.refusal !== null) return result.refusal;
  if (limits.kind === "broken") return limits.reason;
  // A program that never started has no proof either; "did not finish" is the clearer reason.
  if (result.exitCode !== 0) return "the builder did not finish cleanly";
  if (result.isError) {
    // No new try can help with that.
    const isSignIn =
      /not (logged|signed) in|please (log|sign) in|\/login|authentication|invalid api key|401/i;
    const said = result.resultText ?? "";
    return isSignIn.test(said) ? "the agent is not signed in" : "the builder reported an error";
  }
  if (limits.kind !== "kept") return limits.reason;
  return result.resultText === null ? "the builder gave no final answer" : null;
}

// A retry gets a folder and branch of its own: the old ones were an agent's, so they are untrusted.
export function folderName(taskId: string, attempt: number): string {
  return attempt === 1 ? taskId : `${taskId}-${attempt}`;
}

// Task ids are UUIDs, so this normally changes nothing; addWorktree checks the result again.
export function branchFor(taskId: string, attempt = 1): string {
  const slug = taskId.toLowerCase().replace(/[^a-z0-9-]/g, "-");
  return `task/${folderName(slug.slice(0, 50), attempt)}`;
}

// Saved with the task's last event, so a cancel after a restart still knows it (builderMayStillRun).
export const stillRunningNote = (control: BuildControl) =>
  control.stillRunning ? { mayStillRun: true } : {};

export type Folder = {
  branch: string;
  worktreePath: string;
  gitLink: string; // the .git file from before any agent worked there
  baseCommit: string; // where the branch started; a fix round keeps the first one
};

type UsableAgent = Extract<FoundAgent, { ok: true }>;

// The task's agent as it is now. Throws when it may not run.
// Never another agent instead: the user approved this one (SPEC 14a).
function agentOf(
  { agents }: BuildConfig,
  { assignedAgent }: Task,
  options?: { isUnderWay: boolean },
): UsableAgent {
  const found = agents.find(assignedAgent, options);
  if (!found.ok) throw new AgentUnusable(found.reason);
  return found;
}

// Claude's allowance holds only Claude's agents back.
const pauseFor = (adapter: UsableAgent["adapter"], control: BuildControl): PauseNow =>
  usesClaudeAllowance(adapter) ? control.pauseNow : () => null;

type RunJob = Omit<BuilderPromptInput, "lastWords" | "team"> & AgainJob & { task: Task };

const goOnOf = ({ fix }: Pick<AgainJob, "fix">): FolderWork =>
  fix === undefined ? { kind: "build" } : { kind: "fix", ...fix };

const ONLY_ASKS = `the agent did not finish: it used its ${MAX_QUESTIONS} questions and still only asks`;

// Runs of the agent in its worktree, one more after every question it asks, then one commit by the app.
async function runAndSubmit(
  db: Database,
  config: BuildConfig,
  control: BuildControl,
  first: UsableAgent,
  job: RunJob,
): Promise<void> {
  const { task } = job;
  const goOnWith = goOnOf(job);
  let answer = await runOnce(db, config, control, first, job);
  if (config.checks?.lead !== undefined) {
    const { lead, scratchDir } = config.checks;
    const place = { db, control, lead, scratchDir, emptyHooksDir: config.emptyHooksDir };
    // Ends for certain: every question is saved, and after one too many comes the error.
    for (let question = findQuestion(answer); question !== null; question = findQuestion(answer)) {
      if (getTask(db, task.id)?.status !== "working") return;
      const { questionsLeft, asked } = teamView(db, task);
      if (questionsLeft > 0) await passQuestionOn(place, task, job.folder, question, goOnWith);
      else if (asked.length === MAX_QUESTIONS) saveUnasked(db, task, question);
      // A question is no finished work, so nothing is handed in.
      else throw new Error(`${ONLY_ASKS}: ${question.text}`);
      // The answer can take minutes, and a tool of another company may be switched off by now.
      const agent = agentOf(config, task, { isUnderWay: true });
      answer = await runOnce(db, config, control, agent, job);
    }
    saveNotes(db, task, answer);
  }
  submitWork(db, config, control, task, job, goOnWith);
}

// One run of the agent in its worktree. The same rules every time. Gives its final answer, and throws with
// a readable reason when the work cannot be used.
async function runOnce(
  db: Database,
  config: BuildConfig,
  control: BuildControl,
  { adapter, agent }: UsableAgent,
  job: RunJob,
): Promise<string> {
  const { task, folder, wasPaused } = job;
  const goOnWith = goOnOf(job);
  const { worktreePath } = folder;
  const notes = userNotes(db, task.id);
  // When the user has just sent the work back, that note is the newest one and has its own place.
  const earlier = job.fix?.from === "user" ? notes.slice(0, -1) : notes;
  const said = wasPaused ? lastWords(db, task) : undefined;
  // Not in a fix round: that has findings of its own.
  const advice = adviceFor(db, task.id);
  const report = [tryReport(db, task.id), advice === null ? null : `What the Lead advises:\n${advice}`]
    .filter((part) => part !== null)
    .join("\n\n");
  const lastTry = job.fix === undefined && report !== "" ? report : undefined;
  const prompt = buildBuilderPrompt({
    ...job,
    userNotes: earlier,
    lastTry,
    lastWords: said,
    team: config.checks?.lead === undefined ? undefined : teamView(db, task),
  });
  const reader = adapter.createReader();
  const startsAfter = newestEventId(db);
  const pauseNow = pauseFor(adapter, control);
  passGate(pauseNow, goOnWith);
  // Noted as soon as it is shown, so that it is also known after the app died.
  let isProven = false;
  const watched = {
    ...reader,
    read(line: Parameters<typeof reader.read>[0]) {
      const events = reader.read(line);
      if (!isProven && reader.limits?.().kind === "kept") {
        isProven = true;
        saveBuilderLimits(db, task.id);
      }
      return events;
    },
  };
  saveBuilderStarting(db, task.id);
  const run = runBuilder(
    db,
    {
      taskId: task.id,
      agentId: agent.id,
      cwd: worktreePath,
      timeoutMs: config.timeoutMs ?? BUILD_TIME_LIMIT_MS,
      ownDir: join(agentSettingsRoot(config.worktreesRoot), basename(worktreePath)),
      whyNotNow() {
        const now = config.agents.find(task.assignedAgent, { isUnderWay: true });
        return now.ok ? null : now.reason;
      },
    },
    { adapter, job: { prompt, cwd: worktreePath, model: agent.model }, reader: watched },
    config.command ?? adapter.program,
    config.extras,
  );
  control.stopAgent = () => run.stop();
  const stoppedFor: { pause: AllowancePause | null } = { pause: null };
  if (usesClaudeAllowance(adapter)) {
    control.pauseAgent = (pause) => {
      stoppedFor.pause = pause;
      run.stop(pauseText(pause));
    };
  }
  const result = await run.done;
  control.pauseAgent = undefined;
  // Never set back: what an earlier run left behind may still be there.
  if (result.mayStillRun) control.stillRunning = true;

  // control is checked too: runBuilder ignores a stop that comes just after the program ended.
  const limits = checkLimits(reader, result.outputWhole);
  const problem = runProblem(result, limits, control);
  // Not during a pause: then it waits as a paused one, below.
  const isPause = () => pauseNow() !== null || stoppedFor.pause !== null;
  if (problem !== null && control.closing && control.stopReason === undefined && !isPause()) {
    // An agent that broke its limits never goes on, also when the app closed at the same moment.
    if (limits.kind === "broken") throw new Error(limits.reason);
    const unproven = limits.kind !== "kept" && usedToolSince(db, task.id, agent.id, startsAfter);
    if (result.refusal === null) throw new AppClosed(unproven);
  }
  if (problem !== null) {
    // Claude can also refuse by itself, in the middle of a run. The user's own stop comes first, and an
    // agent that broke its limits never goes on.
    // Refused because it was switched off while it was at work: that another agent can solve.
    const isOff = result.refusal !== null && !config.agents.find(task.assignedAgent, { isUnderWay: true }).ok;
    if (control.stopReason === undefined && isOff) throw new AgentUnusable(problem);
    if (control.stopReason !== undefined || result.refusal !== null) throw new Error(problem);
    if (limits.kind === "broken") throw new Error(stoppedFor.pause === null ? problem : limits.reason);
    const pause = pauseNow() ?? stoppedFor.pause;
    if (pause === null) throw new Error(problem);
    const unproven = limits.kind !== "kept" && usedToolSince(db, task.id, agent.id, startsAfter);
    throw new AllowancePaused(pause, goOnWith, unproven);
  }
  return result.resultText ?? "";
}

// The scan found a key or password. `payload` goes into the log, and holds no secret. With it the user can
// say "not a secret".
export class SecretsFound extends Error {
  readonly payload: Record<string, unknown>;
  constructor(reason: string, payload: Record<string, unknown>) {
    super(reason);
    this.payload = payload;
  }
}

// One commit by the app of what the agent left in its folder.
export function submitWork(
  db: Database,
  config: BuildConfig,
  control: BuildControl,
  task: Task,
  { folder, previousCommit }: Pick<AgainJob, "folder" | "previousCommit">,
  goOnWith: FolderWork,
): void {
  // The user may have cancelled the task meanwhile; then its work is not wanted.
  if (getTask(db, task.id)?.status !== "working") return;

  const { worktreePath, gitLink, baseCommit } = folder;
  const { emptyHooksDir } = config;
  const allowedSecret = allowedIn(db, task.id);
  const input = { task, worktreePath, gitLink, baseCommit, previousCommit, allowedSecret, emptyHooksDir };
  const work = commitWork(input);
  if (!work.ok) {
    const { reason, secrets } = work;
    // It passed all checks before the Lead wanted something else, so this is no failure: the user decides
    // between the two (isLeftToUser in ask-for-decision.ts).
    const forLead = goOnWith.kind === "fix" && goOnWith.from === "lead" && reason === NOTHING_CHANGED;
    if (forLead && handInUnchanged(db, task.id, stillRunningNote(control))) return;
    const isStuck =
      reason === NOTHING_CHANGED &&
      goOnWith.kind === "fix" &&
      (goOnWith.from === "checks" || goOnWith.from === "reviewer");
    if (secrets === undefined) throw isStuck ? new StuckInFix(reason) : new Error(reason);
    const values = secrets.flatMap((secret) => secret.values);
    throw new SecretsFound(reason, secretsPayload(placesOf(secrets), values, goOnWith));
  }
  // work.files is everything since the first base commit, also after a fix round.
  const checkFiles = checkFilesOf({ projectDir: worktreePath, emptyHooksDir }, baseCommit, work.files);
  const facts = { baseCommit, commit: work.commit, fileCount: work.files.length, checkFiles };
  const details = { ...facts, resumable: true }; // its checks go on after a restart
  changeTaskStatus(db, task.id, "review", { details: { ...details, ...stillRunningNote(control) } });
}

// True when this try is a repair for which the Lead shall look first, and has not yet.
const openLook = (db: Database, id: string) =>
  lastRepair(db, id)?.look === true && adviceFor(db, id) === null;

// The commit this step starts from: `from`, or the app's own on top of it that adds a check script.
function withBasicCheck(
  db: Database,
  { checks }: BuildConfig,
  { planId }: Task,
  repo: PlanRepo,
  from: string,
): string {
  if (!checks || planId === null || planCollected(db, planId) !== null) return from;
  if (hasCheckScript(repo, from)) return from;
  const commit = commitCheck(repo, from, checks.scratchDir);
  if (commit === null) return from;
  saveAddedCheck(db, repo, planId, { commit, base: from });
  return commit;
}

// Everything between 'claimed' and 'review'. Throws with a readable reason when it cannot go on.
async function build(
  db: Database,
  task: Task,
  projectDir: string,
  config: BuildConfig,
  control: BuildControl,
  attempt: number,
): Promise<void> {
  if (control.stopped) throw new Error(stopText(control));
  const { adapter } = agentOf(config, task); // before the pick, which would be for nothing
  const pauseNow = pauseFor(adapter, control);
  const { worktreesRoot, emptyHooksDir } = config;
  const branch = branchFor(task.id, attempt);
  const worktreePath = join(worktreesRoot, folderName(task.id, attempt));
  const from = startPoint(db, task.planId, { projectDir, emptyHooksDir });
  if (!from.ok) throw new Error(from.reason);
  // Before the first step is built, so that no work is wasted on a project whose work cannot be checked.
  const baseCommit = withBasicCheck(db, config, task, { projectDir, emptyHooksDir }, from.commit);
  // Before the worktree is made: a stop during the pick then leaves nothing behind. The pick runs in
  // the place this task already has, so it adds no agent to the limit.
  const role = roleOf(db, task);
  passGate(pauseNow, { kind: "start" });
  const pick = await pickForTry({
    db,
    task,
    role,
    shadowDir: join(dirname(worktreesRoot), "shadow"),
    shadow: config.shadow,
    // Switched off by the user, or Claude cannot be started here or has to rest: then it must not run either.
    switchedOff: !config.agents.find(SHADOW_AGENT).ok || control.pauseNow() !== null,
    onStart: (stop) => (control.stopAgent = stop),
  });
  if (pick.mayStillRun) {
    control.stillRunning = true;
    const why = control.stopped ? `${stopText(control)}; ` : "";
    throw new Error(`${why}the agent that picks skills, or something it started, may still be running`);
  }
  if (control.stopped) throw new Error(stopText(control));
  // The same problem as before: the Lead looks once, so that this try differs.
  if (config.checks && openLook(db, task.id)) {
    const wentWrong = tryReport(db, task.id) ?? "the last try did not work";
    await leadLook(db, config.checks, control, task, baseCommit, wentWrong, emptyHooksDir);
    if (control.stopped) throw new Error(stopText(control));
  }
  // Before the folder is made: then there is nothing to keep.
  passGate(pauseNow, { kind: "start" });
  // The pick can take a minute: the user may have switched the agent off meanwhile, or chosen another model.
  const found = agentOf(config, task);
  const { skills } = pick;
  const skillText = roleAdvice(role, skills);
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the app's own data folder, checked by the task runner
  mkdirSync(worktreesRoot, { recursive: true });
  // The app can have closed while this folder was being made. No agent has worked in it then.
  // Only for a step that goes on: a folder or branch of this try is then left from that half-made start.
  const isGoingOn = latestTaskEvent(db, task.id, "task_unblocked")?.payload.continued === true;
  if (isGoingOn) removeHalfWorktree(projectDir, worktreePath, branch, { worktreesRoot, emptyHooksDir });
  addWorktree(projectDir, worktreePath, branch, { worktreesRoot, emptyHooksDir }, baseCommit);
  setTaskWorkspace(db, task.id, { branch, worktreePath });
  const gitLink = readGitLink(worktreePath); // read now, before any agent can touch it
  if (gitLink === null) throw new Error("the new worktree has no .git file");
  // The checks later compare the branch with this commit and the .git file with this text, so both
  // are kept in the log.
  const skillPick = pickRecord(pick);
  const started = { baseCommit, branch, worktreePath, gitLink, skills, skillPick, try: attempt };
  recordTaskStarted(db, task.id, started);

  const folder = { branch, worktreePath, gitLink, baseCommit };
  await runAndSubmit(db, config, control, found, { task, skillText, folder });
}

// Another run in a folder that has work of this try already.
export type AgainJob = {
  folder: Folder;
  fix?: Fix;
  previousCommit?: string; // for a fix: the work that did not pass
  wasPaused?: boolean;
};

export async function buildAgain(
  db: Database,
  task: Task,
  config: BuildConfig,
  control: BuildControl,
  job: AgainJob,
): Promise<void> {
  // Switched off since it began: the agent still finishes this step, except with a tool of another company
  // (see AgentRegistry). New steps do not get it.
  const found = agentOf(config, task, { isUnderWay: true });
  const linkProblem = gitLinkProblem(job.folder.worktreePath, job.folder.gitLink);
  if (linkProblem !== null) throw new Error(linkProblem);
  // No new pick: it goes on with the advice its try started with.
  const role = roleOf(db, task);
  const skillText = roleAdvice(role, recordedSkills(db, task.id, role));
  await runAndSubmit(db, config, control, found, { ...job, task, skillText });
}

// Never rejects: whatever goes wrong with one task must not reach the others or the server.
// The worktree and branch are kept, so the user can see what happened. True if work was handed in.
export async function settle(
  db: Database,
  task: Task,
  control: BuildControl,
  work: () => Promise<void>,
): Promise<boolean> {
  try {
    await work();
    return getTask(db, task.id)?.status === "review";
  } catch (err) {
    let reason = shortReason(err);
    try {
      const now = getTask(db, task.id);
      if (now?.status === "claimed" || now?.status === "working") {
        const paused = err instanceof AllowancePaused ? pausePayload(err.pause) : {};
        const secrets = err instanceof SecretsFound ? err.payload : {};
        // Cut off by closing the app, and nothing of it is left: its folder is picked up later.
        const isCutOff =
          control.closing === true &&
          control.stopReason === undefined &&
          !control.stillRunning &&
          (err instanceof AppClosed || reason === stopText(control));
        const unproven = err instanceof AppClosed && err.unproven;
        const goOnWith = unfinishedWork(db, now);
        const cutOff = isCutOff ? cutOffPayload({ goOnWith, unproven, held: null }) : {};
        if (isCutOff) reason = CLOSED_REASON;
        const handOverWhy: HandOverWhy | null =
          err instanceof AgentUnusable
            ? "agent_unusable"
            : err instanceof StuckInFix
              ? "failed_rounds"
              : null;
        const handOver = handOverWhy === null ? {} : { handOver: handOverWhy };
        const details = { ...paused, ...secrets, ...cutOff, ...handOver, ...stillRunningNote(control) };
        changeTaskStatus(db, task.id, "blocked", { reason, details });
      }
    } catch (saveErr) {
      // The task stays 'claimed' or 'working'; the next start of the server blocks it.
      console.error(`could not block task ${task.id} (${reason}): ${shortReason(saveErr)}`);
    }
    return false;
  }
}

// `attempt` is 1 for the first start and goes up with every retry.
export function buildTask(
  db: Database,
  task: Task,
  projectDir: string,
  config: BuildConfig,
  control: BuildControl,
  attempt: number,
): Promise<boolean> {
  return settle(db, task, control, () => build(db, task, projectDir, config, control, attempt));
}

// `task` has just been moved from 'review' back to 'working'.
export function fixTask(
  db: Database,
  task: Task,
  config: BuildConfig,
  control: BuildControl,
  input: Folder & Fix & { commit: string },
): Promise<boolean> {
  const { round, from, findings, commit, branch, worktreePath, gitLink, baseCommit } = input;
  const job = {
    fix: { round, from, findings },
    folder: { branch, worktreePath, gitLink, baseCommit },
    previousCommit: commit,
  };
  return settle(db, task, control, () => buildAgain(db, task, config, control, job));
}
