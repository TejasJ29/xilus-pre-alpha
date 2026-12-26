// The shadow agent (SPEC 3a-1): a cheap model without tools that picks the 1 to 3 skills that fit one
// task best. It only ever chooses from the role's own list, and whenever anything is not right the
// builder simply gets the default skills. Nothing here can hold up or change a task.
import { readdirSync } from "node:fs";
import { isAbsolute } from "node:path";
import type { InitInfo } from "../runner/record.ts";
import { clean, cleanDeep } from "../runner/redact.ts";
import type { AgentResult, RunExtras } from "../runner/run-agent.ts";
import { runReader } from "../runner/run-reader.ts";
import type { Database } from "../storage/db.ts";
import { saveEvent } from "../storage/events.ts";
import type { Task } from "../storage/tasks.ts";
import { chooseSkills } from "../templates/roles.ts";
import { loadSkill, MAX_SKILLS_PER_PROMPT, skillVersion } from "../templates/skills.ts";
import type { Role } from "../templates/templates.ts";
import { isUncPath } from "../worktree.ts";
import { parsePick } from "./parse-pick.ts";
import { buildShadowPrompt } from "./shadow-prompt.ts";

export type PickInput = {
  task: Pick<Task, "id" | "goal" | "allowedFiles">;
  userGoal: string;
  // From findBuildRole. Its `skills` are the candidates: nothing else can ever be picked.
  role: Role | null;
  // An empty folder outside the project, made by the caller (who also removes it afterwards).
  emptyDir: string;
};

export type SkillPick = {
  skills: string[];
  source: "shadow" | "default";
  // With source "shadow" these are the agent's own words: cleaned, but still untrusted. Show or log
  // them, but never put them in another agent's prompt.
  reason: string;
  // The shadow agent, or something it started, may still be alive.
  mayStillRun: boolean;
};

// The answer is a few words. A task should not wait longer than this for mere advice.
export const SHADOW_AGENT = "claude-haiku"; // the agent in the registry that it runs as
export const SHADOW_TIME_LIMIT_MS = 60_000;

// `prefixArgs` and `pipeGraceMs` are only for tests.
// `onStart` receives the running agent's stop function, so the user or a server can stop it.
export type PickExtras = RunExtras & {
  timeoutMs?: number;
  onStart?: (stop: () => void) => void;
};

// The run must prove, with its init event, that it had no tools and no MCP servers.
export function noToolsProblem(init: InitInfo | null): string | null {
  if (init === null) return "the shadow agent did not report how it started";
  if (init.refusal !== undefined) return init.refusal;
  if (init.tools === null) return "the shadow agent did not list its tools";
  if (init.tools.length > 0) return "the shadow agent had tools";
  if (init.mcpServers === null) return "the shadow agent did not list its MCP servers";
  if (init.mcpServers > 0) return "the shadow agent loaded MCP servers";
  return null;
}

function folderProblem(dir: string): string | null {
  if (!isAbsolute(dir) || isUncPath(dir)) return "the shadow agent's folder is not an absolute local path";
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- checked absolute local path; only its names are read
    return readdirSync(dir).length === 0 ? null : "the shadow agent's folder is not empty";
  } catch {
    return "the shadow agent's folder cannot be read";
  }
}

// Why the answer of this run cannot be used, or null.
function runProblem(result: AgentResult, stopped: boolean): string | null {
  if (result.timedOut) return "the shadow agent ran out of time";
  if (stopped) return "the shadow agent was stopped";
  if (result.mayStillRun) return "the shadow agent may still be running";
  if (result.exitCode !== 0) return "the shadow agent did not finish cleanly";
  const problem = noToolsProblem(result.init);
  if (problem !== null) return problem;
  if (result.isError) return "the shadow agent reported an error";
  // As with a review: a run that is not completely in the log does not count.
  if (result.eventsLost > 0) return "the shadow agent's run could not be logged completely";
  return null;
}

// Evidence for the log when an agent did not prove its limits. Never throws.
function logSandboxProblem(db: Database, taskId: string, init: InitInfo | null): void {
  const reason = noToolsProblem(init);
  if (reason === null) return;
  const payload = { kind: "sandbox", reason, tools: cleanDeep(init?.tools ?? null, 100) };
  try {
    saveEvent(db, { type: "error", taskId, agentId: "shadow", payload });
  } catch (err) {
    console.error(`could not save a shadow agent problem of task ${taskId}: ${clean(String(err), 200)}`);
  }
}

// Never throws or rejects for anything the agent, its folder or the database does: a task must not
// fail over advice. `command` and `extras` exist so tests can run a fake program instead of Claude.
export async function pickSkills(
  db: Database,
  input: PickInput,
  command?: string,
  extras: PickExtras = {},
): Promise<SkillPick> {
  const { task, userGoal, role, emptyDir } = input;
  const { timeoutMs = SHADOW_TIME_LIMIT_MS, onStart, ...runExtras } = extras;
  // The same skills a builder gets without a shadow agent.
  const useDefault = (reason: string, mayStillRun = false): SkillPick => ({
    skills: chooseSkills(role),
    source: "default",
    reason,
    mayStillRun,
  });

  const candidates = role?.skills ?? [];
  // All of them fit in the prompt already, so an agent would only cost usage.
  if (candidates.length <= MAX_SKILLS_PER_PROMPT) {
    return useDefault(`nothing to choose: the role has only ${candidates.length} skills`);
  }
  const badFolder = folderProblem(emptyDir);
  if (badFolder !== null) return useDefault(badFolder);
  let prompt: string;
  try {
    prompt = buildShadowPrompt({ task, userGoal, candidates: candidates.map(loadSkill) });
  } catch {
    return useDefault("the role's skills could not be read");
  }

  const run = runReader(
    db,
    "helper",
    {
      taskId: task.id,
      agentId: "shadow",
      prompt,
      cwd: emptyDir,
      model: "haiku",
      tools: [], // becomes --tools "": no tools at all
      sandboxed: true, // loads no settings files and no MCP servers
      talkOnly: true, // loads no CLAUDE.md and keeps no transcript
      timeoutMs,
      // No resumeSessionId: every pick starts fresh.
    },
    command,
    runExtras,
  );
  // Remembered here too, as in runReview: runAgent ignores a stop once the process has exited, but
  // its result may still be on the way.
  let stopRequested = false;
  onStart?.(() => {
    stopRequested = true;
    run.stop();
  });
  const result = await run.done;
  const { mayStillRun } = result;
  const stopped = stopRequested || result.stopped;

  if (result.exitCode === 0 && !stopped) logSandboxProblem(db, task.id, result.init);
  const problem = runProblem(result, stopped);
  if (problem !== null) return useDefault(problem, mayStillRun);
  const pick = parsePick(result.resultText, candidates);
  if (!pick.ok) return useDefault(pick.reason);
  return { skills: pick.skills, source: "shadow", reason: pick.reason, mayStillRun };
}

export type PickRecord = {
  skills: { id: string; version: string | null }[]; // null: the skill could not be read
  source: SkillPick["source"];
  reason: string;
};

// What belongs in the event log about a pick, so results can be compared per skill version. The
// builder's start saves it with its task_started event (run/builder-skills.ts).
export function pickRecord({ skills, source, reason }: SkillPick): PickRecord {
  const version = (id: string) => {
    try {
      return skillVersion(id);
    } catch {
      return null;
    }
  };
  return { skills: skills.map((id) => ({ id, version: version(id) })), source, reason };
}
