// What the secret scan found in a task's work, and the user's word that it is not secret, as the event
// log knows them. The values themselves are never saved, only marks of them that cannot be read back.
import { randomBytes, scryptSync } from "node:crypto";
import type { Database } from "./db.ts";
import { latestTaskEvent, listEvents, saveEvent } from "./events.ts";
import type { FolderWork } from "./pauses.ts";
import type { Task } from "./tasks.ts";

export type SecretPlace = { file: string; line: number };

// Slow to make on purpose: a short password could be guessed from a quick one.
type Marks = { salt: string; marks: string[] };
const markOf = (value: string, salt: string) =>
  scryptSync(value, Buffer.from(salt, "hex"), 32).toString("hex");

// With more values than this it is no false alarm in one line, and the marks would hold up the app.
const MAX_VALUES = 10;
const MAX_PLACES = 20;

// Part of the task_blocked event. `places` must be cleaned already.
export function secretsPayload(
  places: SecretPlace[],
  values: string[],
  goOnWith: FolderWork,
): Record<string, unknown> {
  const salt = randomBytes(16).toString("hex");
  const all = [...new Set(values)];
  const marks = all.length > MAX_VALUES ? [] : all.map((value) => markOf(value, salt));
  const shown = places.slice(0, MAX_PLACES);
  return { secrets: { places: shown, more: places.length - shown.length, salt, marks }, goOnWith };
}

export type BlockedSecrets = {
  id: number; // of this finding: the user's word is about exactly this one
  places: SecretPlace[];
  more: number; // places that are not listed
  canAllow: boolean; // false: too many values
};

// `payload`: for the case that it cannot go on after all (secretsPayload).
export type AllowedWork = { goOnWith: FolderWork; payload: Record<string, unknown> };
type Found = { view: BlockedSecrets; marks: Marks; work: AllowedWork };

function found(db: Database, { id, status }: Pick<Task, "id" | "status">): Found | null {
  const event = status === "blocked" ? latestTaskEvent(db, id, "task_blocked") : null;
  const secrets = event?.payload.secrets as (Marks & Pick<BlockedSecrets, "places" | "more">) | undefined;
  if (event === null || secrets === undefined) return null;
  const { places, more, salt, marks } = secrets;
  const goOnWith = event.payload.goOnWith as FolderWork;
  return {
    view: { id: event.id, places, more, canAllow: marks.length > 0 },
    marks: { salt, marks },
    work: { goOnWith, payload: { secrets, goOnWith } },
  };
}

// Null for a task that is not blocked because of a key or password.
export const blockedSecrets = (db: Database, task: Pick<Task, "id" | "status">): BlockedSecrets | null =>
  found(db, task)?.view ?? null;

// The user says that what was found is not secret. Counts for these values in this task, in any try.
// Returns with what the task goes on.
export function allowSecrets(db: Database, task: Pick<Task, "id" | "status">): AllowedWork {
  const what = found(db, task);
  if (what === null || !what.view.canAllow) throw new Error("there is nothing to allow");
  const { id: finding, places, more } = what.view;
  saveEvent(db, {
    type: "secrets_allowed",
    taskId: task.id,
    payload: { finding, places, more, ...what.marks },
  });
  return what.work;
}

const allowedEvents = (db: Database, taskId: string) =>
  latestTaskEvent(db, taskId, "secrets_allowed") === null
    ? []
    : listEvents(db, { taskId, type: "secrets_allowed" });

// Says of a value if the user allowed it in this task.
export function allowedIn(db: Database, taskId: string): (value: string) => boolean {
  const allowed = allowedEvents(db, taskId).map(({ payload }) => payload as unknown as Marks);
  return (value) => allowed.some(({ salt, marks }) => marks.includes(markOf(value, salt)));
}

// The same over all tasks: what goes to GitHub is the work of many of them.
export function allowedAnywhere(db: Database): (value: string) => boolean {
  const allowed = listEvents(db, { type: "secrets_allowed", limit: 10_000 }).map(
    ({ payload }) => payload as unknown as Marks,
  );
  return (value) => allowed.some(({ salt, marks }) => marks.includes(markOf(value, salt)));
}

// Where it was, for the reviewer, who would otherwise refuse the work for the same reason. Agents choose
// the names of files, so this is data.
export function allowedPlaces(db: Database, taskId: string): string[] {
  const places = allowedEvents(db, taskId).flatMap(({ payload }) => {
    const { places: listed, more = 0 } = payload as unknown as { places: SecretPlace[]; more?: number };
    const names = listed.map(({ file, line }) => `${file} line ${line}`);
    return more > 0 ? [...names, `the same text in ${more} more places`] : names;
  });
  return [...new Set(places)];
}
