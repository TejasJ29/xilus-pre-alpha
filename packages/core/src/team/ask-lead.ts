// One read-only run of the Lead (or of a stand-in for a teammate) for a running plan: it decides on a
// finished task, or answers an agent's question. It gets the reviewer's limits: it can only read the
// copy of the project it is given.
import { sandboxProblem, type ReviewExtras } from "../review/run-review.ts";
import { clean } from "../runner/redact.ts";
import { runReader } from "../runner/run-reader.ts";
import type { Database } from "../storage/db.ts";
import { saveEvent } from "../storage/events.ts";

export const LEAD_MODEL = "sonnet";
export const LEAD_TIME_LIMIT_MS = 10 * 60_000;

// How the Lead is started. All of it is only for tests: a fake program instead of Claude.
export type LeadConfig = { command?: string; extras?: Omit<ReviewExtras, "onStart"> };

export type LeadRun = {
  text: string | null; // null when nothing it said can be used
  mayStillRun: boolean; // it, or something it started, may still be alive in the folder
};

export async function askLead(
  db: Database,
  { taskId, agentId, prompt, folder }: { taskId: string; agentId: string; prompt: string; folder: string },
  { command, extras = {} }: LeadConfig,
  onStart: (stop: () => void) => void,
): Promise<LeadRun> {
  const { timeoutMs = LEAD_TIME_LIMIT_MS, ...startExtras } = extras;
  const run = runReader(
    db,
    "lead",
    {
      ...{ taskId, agentId, prompt, timeoutMs },
      cwd: folder,
      model: LEAD_MODEL,
      tools: ["Read", "Grep", "Glob"], // read-only
      sandboxed: true,
    },
    command,
    startExtras,
  );
  let stopped = false; // runAgent ignores a stop that comes just after the end
  onStart(() => {
    stopped = true;
    run.stop();
  });
  const result = await run.done;
  const { mayStillRun } = result;
  const isClean = result.exitCode === 0 && !result.isError && !stopped && !result.stopped && !mayStillRun;
  const problem = sandboxProblem(result.init);
  if ((isClean || result.init?.refusal !== undefined) && !stopped && problem !== null) {
    try {
      saveEvent(db, { type: "error", taskId, agentId, payload: { kind: "sandbox", reason: problem } });
    } catch (err) {
      console.error(`could not save a problem of the Lead: ${clean(String(err), 200)}`);
    }
  }
  return { text: isClean && problem === null ? result.resultText : null, mayStillRun };
}
