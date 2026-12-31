// What the agent of one step did, line by line: what it said, which files it read and changed, and what became
// of its work. Facts only; the page makes the words. What it wrote into a file is not in here: the page shows
// that as the change.
import { basename, dirname, isAbsolute } from "node:path";
import type { Database } from "../storage/db.ts";
import { stepEvents, type StepEvent } from "../storage/step-log.ts";
import { bareText } from "../runner/redact.ts";
import { KIND_OF, pathInside, pathOf, type ActivityKind } from "./activity.ts";

export type StepLineKind =
  | Exclude<ActivityKind, "thinks">
  | "says"
  | "other" // a tool without a kind of its own: `text` is its name
  | "failed" // a tool that did not work
  | "started"
  | "submitted"
  | "checks-passed"
  | "checks-refused"
  | "checks-unfinished"
  | "review-passed"
  | "review-refused"
  | "review-unclear";
// `file`: from the project's folder on. Without it the agent named a place outside, or none.
export type StepLine = { id: number; at: string; kind: StepLineKind; file?: string; text?: string };
export type StepLog = { lines: StepLine[]; before: number | null }; // `before`: ask with it for older ones

const MAX_TEXT = 4000;
const MAX_WORDS = 200; // what it searched for
const HALF_CHAR = /[\ud800-\udbff]$/; // cut in the middle of an emoji
export const LINES_AT_ONCE = 200;

function textOf(value: unknown, max: number): { text?: string } {
  if (typeof value !== "string") return {};
  const text = bareText(value).trim();
  if (text === "") return {};
  return { text: text.length > max ? `${text.slice(0, max).replace(HALF_CHAR, "")}…` : text };
}

type Said = Pick<StepLine, "kind" | "file" | "text">;

// Each try of a step has a folder of its own beside the others (see folderName), and only the last one is saved.
function fileOf({ taskId, folder }: Place, path: unknown): { file?: string } {
  let file = pathInside(folder, path);
  if (file === null && folder !== null && isTryOf(taskId, basename(folder))) {
    const [name = "", ...rest] = (pathInside(dirname(folder), path) ?? "").split("/");
    if (isTryOf(taskId, name) && rest.length > 0) file = rest.join("/");
  }
  return file === null ? {} : { file };
}

const isTryOf = (taskId: string, name: string) =>
  name === taskId || (name.startsWith(`${taskId}-`) && /^\d+$/.test(name.slice(taskId.length + 1)));

// A pattern can begin with a folder of this computer.
const isPlace = (pattern: unknown) =>
  typeof pattern === "string" && (isAbsolute(pattern) || /^(?:~|[a-z]:)[\\/]/i.test(pattern));

type Place = { taskId: string; folder: string | null };

function toolLine(place: Place, { tool, input }: Record<string, unknown>): Said | null {
  if (typeof tool !== "string") return null;
  const kind = KIND_OF.get(tool.toLowerCase());
  if (kind === undefined || kind === "thinks") return { kind: "other", ...textOf(tool, MAX_WORDS) };
  const { pattern, text } = (input ?? {}) as Record<string, unknown>;
  const isWork = kind === "reads" || kind === "writes";
  const words = pattern ?? text;
  return {
    kind,
    ...fileOf(place, pathOf(input)),
    ...(isWork || isPlace(words) ? {} : textOf(words, MAX_WORDS)),
  };
}

// Checks that ran out of time or were stopped have refused nothing.
export function checksLine({ passed, filesOk, exitCode, savedAgain }: Record<string, unknown>): Said | null {
  if (savedAgain === true) return null;
  if (passed === true) return { kind: "checks-passed" };
  return { kind: filesOk === false || typeof exitCode === "number" ? "checks-refused" : "checks-unfinished" };
}

// Without a verdict it only says that the step went back to its agent.
function reviewLine(verdict: unknown): Said | null {
  if (typeof verdict !== "string") return null;
  return {
    kind: verdict === "pass" ? "review-passed" : verdict === "fail" ? "review-refused" : "review-unclear",
  };
}

function lineOf(place: Place, { type, payload }: StepEvent): Said | null {
  switch (type) {
    case "agent_message": {
      const said = textOf(payload.text, MAX_TEXT);
      return said.text === undefined ? null : { kind: "says", ...said };
    }
    case "tool_called":
      return toolLine(place, payload);
    case "file_changed":
      return { kind: "writes", ...fileOf(place, payload.path) };
    case "error":
      // Its message is left out: it can hold private paths and pieces of files.
      return payload.kind === "tool" ? { kind: "failed" } : null;
    case "task_started":
      return { kind: "started" };
    case "task_submitted":
      return { kind: "submitted" };
    case "gate_result":
      return checksLine(payload);
    case "review_result":
      return reviewLine(payload.verdict);
    default:
      return null;
  }
}

// Most tools that change a file are saved twice: as the tool, and as the change.
const isSaidAlready = (event: StepEvent, last: StepEvent | undefined) =>
  event.type === "file_changed" && last?.type === "tool_called" && last.payload.tool === event.payload.tool;

// Null: there is no such step.
export function readStepLog(
  db: Database,
  taskId: string,
  { before, limit = LINES_AT_ONCE }: { before?: number | undefined; limit?: number } = {},
): StepLog | null {
  const found = stepEvents(db, taskId, { before, limit });
  if (found === null) return null;
  const { folder, events, hasOlder } = found;
  const lines = events.flatMap((event, index): StepLine[] => {
    if (isSaidAlready(event, events[index - 1])) return [];
    const said = lineOf({ taskId, folder }, event);
    return said === null ? [] : [{ id: event.id, at: event.at, ...said }];
  });
  return { lines, before: hasOlder ? (events[0]?.id ?? null) : null };
}
