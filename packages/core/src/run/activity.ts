// What an agent at work does now, in the few facts a page may show: the kind of work and the name of a file.
// Never what it searches for, writes or says: that can hold anything.
import { relative, resolve } from "node:path";
import { removeHidden } from "../hidden-chars.ts";
import { lastSteps, type LastStep } from "../storage/activity.ts";
import type { Database } from "../storage/db.ts";
import { isInsideDir } from "../worktree.ts";

export type ActivityKind = "writes" | "reads" | "searches" | "looks" | "thinks";
// Without `file` when the kind has none, or when it is not one of the project's own files.
export type Activity = { taskId: string; kind: ActivityKind; file?: string; at: string };

// The tools of all builders, in small letters.
export const KIND_OF = new Map<string, ActivityKind>([
  // Claude Code and OpenCode
  ["read", "reads"],
  ["write", "writes"],
  ["edit", "writes"],
  ["multiedit", "writes"],
  ["notebookedit", "writes"],
  ["grep", "searches"],
  ["glob", "looks"],
  // The app's own ones, for Codex (file-tools.ts)
  ["read_file", "reads"],
  ["write_file", "writes"],
  ["edit_file", "writes"],
  ["search_text", "searches"],
  ["list_files", "looks"],
]);

const MAX_NAME = 24; // more would not fit above a head
const MAX_PATH = 4096;

// The end stays, because it says what kind of file it is.
function shortened(name: string): string {
  const letters = [...name];
  return letters.length <= MAX_NAME
    ? name
    : `${letters.slice(0, 13).join("")}…${letters.slice(-(MAX_NAME - 14)).join("")}`;
}

// The path from the agent's own folder on, with "/". Null for any other path: that tells about the computer.
export function pathInside(folder: string | null, path: unknown): string | null {
  if (folder === null || typeof path !== "string" || path.length > MAX_PATH || path.includes("\0"))
    return null;
  const full = resolve(folder, path);
  if (!isInsideDir(folder, full)) return null;
  return removeHidden(relative(folder, full).split(/[\\/]/).join("/"), "").trim();
}

// Only the name of the file.
function fileIn(folder: string | null, path: unknown): { file?: string } {
  const name = pathInside(folder, path)?.split("/").at(-1)?.trim() ?? "";
  return name === "" ? {} : { file: shortened(name) };
}

export function pathOf(input: unknown): unknown {
  const { file_path, notebook_path, filePath, path } = (input ?? {}) as Record<string, unknown>;
  return file_path ?? notebook_path ?? filePath ?? path;
}

// Null: nobody knows what it does now.
export function activityOf({ taskId, folder, type, payload, at }: LastStep): Activity | null {
  if (type === "agent_message") return { taskId, kind: "thinks", at };
  if (type === "file_changed") return { taskId, kind: "writes", ...fileIn(folder, payload.path), at };
  if (type !== "tool_called" || typeof payload.tool !== "string") return null;
  const kind = KIND_OF.get(payload.tool.toLowerCase());
  if (kind === undefined) return null;
  const hasFile = kind === "reads" || kind === "writes";
  return { taskId, kind, ...(hasFile ? fileIn(folder, pathOf(payload.input)) : {}), at };
}

export const listActivity = (db: Database): Activity[] =>
  lastSteps(db).flatMap((step) => activityOf(step) ?? []);
