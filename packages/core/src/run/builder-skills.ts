// Which skills a builder gets (SPEC 3a-1). The shadow agent picks for every try; the fix rounds of
// that try keep its pick. A skill is advice, so nothing here ever fails a task.
import { mkdirSync, mkdtempSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { pickSkills, type PickExtras, type SkillPick } from "../shadow/pick-skills.ts";
import type { Database } from "../storage/db.ts";
import { latestTaskEvent } from "../storage/events.ts";
import { getPlan } from "../storage/plans.ts";
import type { Task } from "../storage/tasks.ts";
import { chooseSkills, findBuildRole } from "../templates/roles.ts";
import { loadSkill, MAX_SKILLS_PER_PROMPT } from "../templates/skills.ts";
import type { Role } from "../templates/templates.ts";

// Only for tests: a fake program instead of Claude. The shadow agent is Claude whichever agent builds.
export type ShadowConfig = { command: string; extras: Omit<PickExtras, "onStart"> };

const planOf = (db: Database, task: Task) => (task.planId === null ? null : getPlan(db, task.planId));

// Null for a task without a role or template: it simply gets no advice.
export function roleOf(db: Database, task: Task): Role | null {
  const plan = planOf(db, task);
  return findBuildRole(plan?.template ?? null, task.role, plan?.team ?? null);
}

// Leaves out what cannot be loaded: a damaged skill file must not block a task over advice.
function readable(skills: string[]): string[] {
  return skills.filter((id) => {
    try {
      loadSkill(id);
      return true;
    } catch (err) {
      console.error(`skill left out: ${err instanceof Error ? err.message : "it cannot be read"}`);
      return false;
    }
  });
}

type PickJob = {
  db: Database;
  task: Task;
  role: Role | null;
  shadowDir: string; // in the app's own data; each pick gets a new empty folder in it
  shadow?: ShadowConfig;
  switchedOff?: boolean; // the user does not want this agent to run
  onStart: (stop: () => void) => void;
};

export async function pickForTry(job: PickJob): Promise<SkillPick> {
  const pick = await askShadow(job);
  return { ...pick, skills: readable(pick.skills) };
}

async function askShadow(job: PickJob): Promise<SkillPick> {
  const { db, task, role, shadowDir, shadow, onStart } = job;
  const useDefault = (reason: string): SkillPick => ({
    skills: chooseSkills(role),
    source: "default",
    reason,
    mayStillRun: false,
  });
  if (role === null || role.skills.length <= MAX_SKILLS_PER_PROMPT) return useDefault("nothing to choose");
  if (job.switchedOff) return useDefault("the shadow agent is switched off");

  let folder: string | null = null;
  let inUse = false;
  try {
    /* eslint-disable security/detect-non-literal-fs-filename -- our own data folder */
    mkdirSync(shadowDir, { recursive: true });
    folder = mkdtempSync(join(shadowDir, "run-"));
    /* eslint-enable security/detect-non-literal-fs-filename */
    const userGoal = planOf(db, task)?.goal ?? "";
    const input = { task, userGoal, role, emptyDir: folder };
    const pick = await pickSkills(db, input, shadow?.command, { ...shadow?.extras, onStart });
    inUse = pick.mayStillRun;
    return pick;
  } catch {
    return useDefault("the shadow agent could not be run");
  } finally {
    if (folder !== null) removeFolder(folder, inUse);
  }
}

function removeFolder(folder: string, inUse: boolean): void {
  if (inUse) return console.error(`kept ${folder}: the shadow agent may still use it`);
  try {
    // Only removes an empty folder, so it can never delete anything of value.
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a folder we just made
    rmdirSync(folder);
  } catch {
    console.error(`could not remove the shadow agent's folder ${folder}`);
  }
}

// What the current try started with, for its fix rounds. The log is checked like any input: only
// skills of this role can come out of here, and anything else gives the default.
export function recordedSkills(db: Database, taskId: string, role: Role | null): string[] {
  const skills: unknown = latestTaskEvent(db, taskId, "task_started")?.payload.skills;
  const usable =
    role !== null &&
    Array.isArray(skills) &&
    skills.length >= 1 &&
    skills.length <= MAX_SKILLS_PER_PROMPT &&
    new Set(skills).size === skills.length &&
    skills.every((id) => role.skills.includes(id as string));
  return readable(usable ? (skills as string[]) : chooseSkills(role));
}
