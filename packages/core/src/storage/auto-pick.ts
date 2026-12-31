// "Pick the AI for each step automatically": on until the user switches it off.
import type { Database } from "./db.ts";
import { saveEvent } from "./events.ts";

export function autoPick(db: Database): boolean {
  const row = db
    .prepare(
      `SELECT json_extract(payload, '$.on') AS "on" FROM events WHERE type = 'auto_pick_set' ORDER BY id DESC LIMIT 1`,
    )
    .get();
  return row === undefined || row.on === 1;
}

export function saveAutoPick(db: Database, on: boolean): void {
  if (on !== autoPick(db)) saveEvent(db, { type: "auto_pick_set", payload: { on } });
}
