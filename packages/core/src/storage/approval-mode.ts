// Who accepts the finished tasks of a plan. "auto": the Lead, and it asks the user when it is unsure.
// "manual": the user, every one. Only the last step, into the main branch, is always the user's.
import type { Database } from "./db.ts";
import { saveEvent } from "./events.ts";

export const APPROVAL_MODES = ["auto", "manual"] as const;
export type ApprovalMode = (typeof APPROVAL_MODES)[number];

export function approvalMode(db: Database): ApprovalMode {
  const row = db
    .prepare(
      `SELECT json_extract(payload, '$.mode') AS mode FROM events
       WHERE type = 'approval_mode_set' ORDER BY id DESC LIMIT 1`,
    )
    .get();
  if (row === undefined) return "auto";
  return row.mode === "auto" ? "auto" : "manual"; // anything broken means: ask the user
}

export function saveApprovalMode(db: Database, mode: ApprovalMode): void {
  if (mode !== approvalMode(db)) saveEvent(db, { type: "approval_mode_set", payload: { mode } });
}
