import type { Database } from "./db.ts";

// A number that changes only when another connection wrote to the database, never by this app's own
// writes. Nothing in the app opens a second one while it runs, and the backup of `npm run release` only
// reads. So a change between two calls means that something else wrote, such as the code of a check.
export function dataVersion(db: Database): number {
  return Number(db.prepare("PRAGMA data_version").get()?.data_version);
}
