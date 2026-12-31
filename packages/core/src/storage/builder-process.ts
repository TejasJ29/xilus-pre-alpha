// Which program works on a task, so that it can be found again after a crash of the app
// (old-program.ts). One event for each run of a builder.
import type { BuilderMark, ProgramMark } from "../old-program.ts";
import type { Database } from "./db.ts";
import { payloadOrEmpty, saveEvent } from "./events.ts";

// Saved just before a builder is started. If the app dies before the new one is noted, the one of an
// earlier run must not be taken for it.
export function saveBuilderStarting(db: Database, taskId: string): void {
  saveEvent(db, { type: "builder_starting", taskId, payload: {} });
}

export function saveBuilderProcess(db: Database, taskId: string, mark: BuilderMark): void {
  saveEvent(db, { type: "builder_process", taskId, payload: mark });
}

// The newest one of the current try. Null: none was noted, or it is damaged, so nobody can tell.
export function builderProcess(db: Database, taskId: string): BuilderMark | null {
  const row = db
    .prepare(
      `SELECT type, payload FROM events WHERE task_id = ? AND type IN ('task_started', 'builder_starting', 'builder_process')
       ORDER BY id DESC LIMIT 1`,
    )
    .get(taskId);
  if (row?.type !== "builder_process") return null; // nothing was noted since the try began
  const payload = payloadOrEmpty(row.payload);
  const mark = readMark(payload);
  if (mark === null) return null;
  const app = readMark(payload.app);
  return app === null ? mark : { ...mark, app };
}

function readMark(value: unknown): ProgramMark | null {
  const { pid, from, to, linux } = (value ?? {}) as Record<string, unknown>;
  if (!Number.isInteger(pid) || Number(pid) <= 1 || !Number.isFinite(from) || !Number.isFinite(to))
    return null;
  const mark = { pid: Number(pid), from: Number(from), to: Number(to) };
  return typeof linux === "string" ? { ...mark, linux } : mark;
}
