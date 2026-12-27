// Runs an agent that only reads and thinks: the Lead, the reviewer, the plain chat and the picker of skills.
// The user chooses which AI does that (agents/crew.ts). Without a choice it is Claude, as each caller asks.
//
// Claude Code gets the read-only tools the caller names, and says after the run what it had. Another AI goes
// the way of a builder (runBuilder): it proves its limits first, here that it cannot change a file. For Codex
// the app itself does all the work with files.
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentAdapter, OutputReader } from "../agents/adapter.ts";
import type { Database } from "../storage/db.ts";
import type { InitInfo } from "./record.ts";
import { clean } from "./redact.ts";
import {
  runAgent,
  runBuilder,
  type AgentResult,
  type AgentRun,
  type RunAgentOptions,
  type RunExtras,
} from "./run-agent.ts";

export type Job = "lead" | "reviewer" | "chat" | "helper";
export type Thinker = {
  adapter: AgentAdapter;
  model: string;
  problem: () => string | null; // why it may not work now
  extras?: RunExtras; // only for tests
};
export type ThinkerFor = (job: Job) => Thinker | null;

export type ReaderResult = AgentResult & {
  said: string | null; // the tool's own words for what went wrong, if it was not Claude
};

// Beside the database and not in every call in between: which AI works is a choice of the user that is saved
// in there, like the switches.
const chosen = new WeakMap<Database, ThinkerFor>();
export const useThinkers = (db: Database, thinkerFor: ThinkerFor) => void chosen.set(db, thinkerFor);

// The AI of another company that does this job, or null when it is Claude.
export function otherThinker(db: Database, job: Job): Thinker | null {
  const thinker = chosen.get(db)?.(job) ?? null;
  return thinker === null || thinker.adapter.id === "claude" ? null : thinker;
}

// The model of Claude for this job, when it is Claude's.
export const modelFor = (db: Database, job: Job, usual: string) => chosen.get(db)?.(job)?.model ?? usual;

// `command`: a test's own program in place of Claude, whatever is chosen.
export function runReader(
  db: Database,
  job: Job,
  opts: RunAgentOptions,
  command?: string,
  extras: RunExtras = {},
): AgentRun<ReaderResult> {
  const other = command === undefined ? otherThinker(db, job) : null;
  if (other !== null) return runOther(db, other, opts);
  const own = command === undefined && opts.model !== undefined;
  const model = own ? modelFor(db, job, opts.model!) : opts.model;
  const run = runAgent(db, { ...opts, model }, command, extras);
  return { stop: run.stop, done: run.done.then((result) => ({ ...result, said: null })) };
}

function runOther(
  db: Database,
  { adapter, model, problem, extras }: Thinker,
  { taskId, agentId, cwd, prompt, tools, images, timeoutMs, stopGraceMs }: RunAgentOptions,
): AgentRun<ReaderResult> {
  const reader = adapter.createReader();
  let said: string | null = null;
  const listening: OutputReader = {
    read(line) {
      const events = reader.read(line);
      for (const { type, payload } of events) {
        if (type === "error" && payload.kind === "result") said = clean(String(payload.message), 300);
      }
      return events;
    },
    outcome: () => reader.outcome(),
  };
  const run = runBuilder(
    db,
    {
      ...{ taskId, agentId, cwd, timeoutMs, stopGraceMs, whyNotNow: problem },
      ownDir: join(tmpdir(), `control-room-${randomUUID()}`),
    },
    { adapter, job: { prompt, cwd, model, images, readOnly: true }, reader: listening },
    adapter.program,
    extras,
  );
  return {
    stop: run.stop,
    done: run.done.then((result) => {
      const limits = reader.limits();
      const isEnded = result.exitCode === 0 && !result.stopped;
      const refusal =
        result.refusal ??
        (isEnded && limits.kind !== "kept" ? limits.reason : null) ??
        (isEnded && !result.outputWhole ? "a part of what it said is missing" : null);
      // In the words Claude Code uses for itself, so that every caller asks the same question. The tools are
      // those of the app that match the ones the caller named.
      const init: InitInfo =
        refusal === null && limits.kind === "kept"
          ? { tools: tools ?? [], mcpServers: 0 }
          : { tools: null, mcpServers: null, ...(refusal === null ? {} : { refusal }) };
      return { ...result, init, said };
    }),
  };
}
