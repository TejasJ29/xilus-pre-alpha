// The file tools of an agent whose program gets none of its own: the program asks, the app does the work.
//
// The rules are here, so no adapter and no program can weaken them: only the agent's own copy of the project,
// never through a link, never git's own files, no files with passwords, and nothing that runs a command.
// What an agent sends is untrusted, and so is every file: an answer is only text.
import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";

// `id`: the program's own number for this call, for the log.
export type FileWork = { tool: string; input: Record<string, unknown>; id?: string | null };
export type FileAnswer = { ok: boolean; text: string };
export type DoFileWork = (work: FileWork) => Promise<FileAnswer>;

export type FileTool = { name: string; description: string; inputSchema: Record<string, unknown> };

const text = (description: string) => ({ type: "string", description });
const tool = (name: string, description: string, properties: object, required: string[]): FileTool => ({
  name,
  description,
  inputSchema: { type: "object", properties, required, additionalProperties: false },
});
const PATH = text("Path from the top folder of the project, such as src/main.ts");
const FOLDER = text("Folder from the top folder of the project; leave it out for the whole project");

// A program sends such a text on one line, up to twice packed: an odd character then takes 7 places. A line
// over the app's limit (MAX_LINE_CHARS in stream.ts) is lost, and the run with it.
const MAX_WRITE_CHARS = 120_000;
const SMALLER = `More than ${MAX_WRITE_CHARS} characters at once are refused: use smaller pieces.`;

export const FILE_TOOLS: readonly FileTool[] = [
  tool(
    "read_file",
    "Read a text file of the project. A long file comes in parts.",
    { path: PATH, start_line: { type: "integer", minimum: 1, description: "First line to read" } },
    ["path"],
  ),
  tool(
    "list_files",
    "List the files of the project, or of one folder with all folders in it.",
    { folder: FOLDER, contains: text("Only paths with this text in them") },
    [],
  ),
  tool(
    "search_text",
    "Find a text in the files of the project. Plain text, not a pattern. Answers with path, line number and line.",
    { text: text("The text to find"), folder: FOLDER, ignore_case: { type: "boolean" } },
    ["text"],
  ),
  tool(
    "write_file",
    `Create a file with this content, or replace all of an existing one. Missing folders are made. ${SMALLER} For more, begin the file and add to it with edit_file.`,
    { path: PATH, content: text("All of the new content") },
    ["path", "content"],
  ),
  tool(
    "edit_file",
    `Replace one piece of text in a file. The old text must be in the file exactly once. ${SMALLER}`,
    {
      path: PATH,
      old_text: text("The text as it is now, with enough around it to be found only once"),
      new_text: text("What comes in its place"),
      replace_all: { type: "boolean", description: "Replace it everywhere in this file" },
    },
    ["path", "old_text", "new_text"],
  ),
];

export const CHANGES_FILES: ReadonlySet<string> = new Set(["write_file", "edit_file"]);

// Far below the longest line that the app and the agent's program can pass to each other.
const MAX_ANSWER_CHARS = 100_000;
const MAX_FILE_BYTES = 5 * 1024 * 1024;
// All that one run may write, so that it cannot fill the disk.
const MAX_WRITTEN_CHARS = 50_000_000;
const MAX_SEARCHED_BYTES = 1024 * 1024;
const MAX_LISTED = 2000;
const MAX_FOUND = 200;
const MAX_SHOWN_LINE = 300;
const LOOK_LIMIT_MS = 20_000;

// The message is for the agent: our own words, without a path of this computer.
class Refused extends Error {}
const refuse = (why: string): never => {
  throw new Refused(why);
};

// Windows has other ways to write a name: "x." and "x " are "x", "x:y" is a hidden part of x, "LONGNA~1" is
// the short form of a long name, and some names are devices, also as "nul .txt" and "com¹". All are refused everywhere, so that a name can
// only mean one file.
const ODD_NAME = /[\p{C}:]|[. ]$|~\d/u;
const DEVICE = /^(?:con|prn|aux|nul|(?:com|lpt)[\d¹²³]|conin\$|conout\$) *(?:\.|$)/i;

const isGitName = (name: string) => name.toLowerCase() === ".git";

// Files that usually hold passwords. An example file is meant to be read.
function isPrivate(name: string): boolean {
  const lower = name.toLowerCase();
  return /\.env(?:\.|$)/.test(lower) && !lower.endsWith(".env.example");
}

function checkName(name: string): void {
  if (isGitName(name)) refuse("git's own files are not for you.");
  if (ODD_NAME.test(name) || DEVICE.test(name)) refuse("This name cannot be used.");
  if (isPrivate(name)) refuse("Files that usually hold passwords (.env) are not for you.");
}

/* eslint-disable security/detect-non-literal-fs-filename -- every path here comes from placeIn or from a folder below it */

// The full path of what the agent asked for, or an error. `value` "" is the top folder.
function placeIn(root: string, value: unknown): string {
  if (typeof value !== "string" || value.length > 1000) return refuse("The path is missing or not usable.");
  const path = value.replaceAll("\\", "/");
  if (path.startsWith("/") || isAbsolute(path) || /^[a-z]:/i.test(path)) {
    return refuse("Give the path from the top folder of the project, not a full path.");
  }
  const names = path.split("/").filter((name) => name !== "" && name !== ".");
  if (names.includes("..")) return refuse("You can only use files in this project: no .. in a path.");
  names.forEach(checkName);

  let there = root; // the deepest part of the path that exists
  let isOver = false;
  for (const name of names) {
    const next = join(there, name);
    const found = isOver ? undefined : lstatSync(next, { throwIfNoEntry: false });
    // On Windows a junction counts as a link too.
    if (found?.isSymbolicLink()) return refuse("This is a link, or lies behind one. Links are not for you.");
    if (found === undefined) isOver = true;
    else there = next;
  }
  // The same question to the system itself, should it know the place by another name.
  const real = relative(realpathSync.native(root), realpathSync.native(there));
  const realNames = real === "" ? [] : real.split(sep);
  if (realNames[0] === ".." || isAbsolute(real)) return refuse("You can only use files in this project.");
  realNames.forEach(checkName);
  return join(root, ...names);
}

function readBytes(path: string, maxBytes: number): Buffer {
  const found = lstatSync(path, { throwIfNoEntry: false });
  if (found === undefined) return refuse("There is no such file.");
  if (found.isDirectory()) return refuse("This is a folder. Use list_files to see what is in it.");
  if (!found.isFile()) return refuse("This is not an ordinary file.");
  if (found.size > maxBytes) return refuse("This file is too big.");
  const bytes = readFileSync(path);
  if (bytes.includes(0)) return refuse("This is not a text file.");
  return bytes;
}

type Input = Record<string, unknown>;

// Where a line begins, and how many lines there are. By hand: a file can have millions of lines, and the app
// must not stand still while it makes a text of each.
function findLine(bytes: Buffer, wanted: number): { start: number; count: number } {
  let count = 1;
  let start = wanted === 1 ? 0 : -1;
  for (let i = 0; i < bytes.length; i++) {
    // eslint-disable-next-line security/detect-object-injection -- a number below the length
    if (bytes[i] !== 10) continue;
    count++;
    if (count === wanted) start = i + 1;
  }
  return { start, count };
}

function readFile(root: string, { path, start_line: from = 1 }: Input): string {
  if (!Number.isSafeInteger(from) || (from as number) < 1)
    refuse("start_line must be a whole number from 1.");
  const bytes = readBytes(placeIn(root, path), MAX_FILE_BYTES);
  const { start, count } = findLine(bytes, from as number);
  if (start === -1) refuse(`The file has only ${count} lines.`);
  // Enough for a whole answer: no character takes more than 4 bytes.
  const last = Math.min(bytes.length, start + 4 * MAX_ANSWER_CHARS);
  const lines = bytes.subarray(start, last).toString("utf8").split(/\r?\n/);
  const shown: string[] = [];
  let size = 0;
  for (const line of lines) {
    size += line.length + 1;
    if (size > MAX_ANSWER_CHARS) break;
    shown.push(line);
  }
  if (shown.length === 0) return `${lines[0]!.slice(0, MAX_ANSWER_CHARS)}\n[This line is longer.]`;
  const end = (from as number) - 1 + shown.length;
  const more = `\n[The file has ${count} lines. Go on with start_line ${end + 1}.]`;
  return shown.join("\n") + (end < count ? more : "");
}

// Counts what one run writes.
type Written = { chars: number };

function checkSize(...texts: string[]): void {
  if (texts.reduce((sum, { length }) => sum + length, 0) > MAX_WRITE_CHARS) {
    refuse(`These are more than ${MAX_WRITE_CHARS} characters at once. Use smaller pieces.`);
  }
}

function noteWritten(written: Written, chars: number): void {
  if (written.chars + chars > MAX_WRITTEN_CHARS) {
    refuse("You have written as much as one run may. Nothing more can be written.");
  }
  written.chars += chars;
}

// The same file can have a second name in another folder, and writing to one changes both.
function checkOnlyOne(file: string): void {
  if ((lstatSync(file, { throwIfNoEntry: false })?.nlink ?? 1) > 1) {
    refuse("This file is also in another place, so it cannot be changed.");
  }
}

function writeFile(root: string, { path, content }: Input, written: Written): string {
  if (typeof content !== "string") return refuse("The content is missing.");
  checkSize(content);
  const file = placeIn(root, path);
  if (file === root) return refuse("The path is missing or not usable.");
  const found = lstatSync(file, { throwIfNoEntry: false });
  if (found !== undefined && !found.isFile()) return refuse("There is a folder with this name.");
  checkOnlyOne(file);
  noteWritten(written, content.length + file.length - root.length); // a name takes room too
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
  return found === undefined ? "The file was created." : "The file was replaced.";
}

const timesIn = (text: string, piece: string): number => {
  let times = 0;
  for (let at = text.indexOf(piece); at !== -1; at = text.indexOf(piece, at + piece.length)) times++;
  return times;
};

function editFile(root: string, input: Input, written: Written): string {
  const { old_text: old, new_text: replacement } = input;
  if (typeof old !== "string" || old === "") return refuse("old_text is missing.");
  if (typeof replacement !== "string") return refuse("new_text is missing.");
  if (old === replacement) return refuse("old_text and new_text are the same.");
  checkSize(old, replacement);
  const file = placeIn(root, input.path);
  const bytes = readBytes(file, MAX_FILE_BYTES);
  const before = bytes.toString("utf8");
  // Anything else would be damaged by writing it back.
  if (!Buffer.from(before).equals(bytes))
    return refuse("This file is not UTF-8 text, so it cannot be edited.");

  let [find, put] = [old, replacement];
  if (!before.includes(find) && before.includes("\r\n")) {
    // read_file shows a Windows line end as an ordinary one.
    [find, put] = [old, replacement].map((part) => part.replace(/\r?\n/g, "\r\n")) as [string, string];
  }
  const times = timesIn(before, find);
  if (times === 0) return refuse("old_text is not in the file. Read the file again.");
  if (times > 1 && input.replace_all !== true) {
    return refuse(
      `old_text is in the file ${times} times. Give more of the text around it, or use replace_all.`,
    );
  }
  if (before.length + times * (put.length - find.length) > MAX_FILE_BYTES)
    return refuse("The file would be too big.");
  checkOnlyOne(file);
  noteWritten(written, times * put.length);
  writeFileSync(file, before.split(find).join(put));
  return times === 1 ? "The text was replaced." : `The text was replaced ${times} times.`;
}

// Every ordinary file in a folder and below, as a path from the top folder with "/". It lets the rest of the
// app work in between, because a project can be big. Links, git's files and installed packages are left out.
async function* filesIn(root: string, folder: string): AsyncGenerator<{ path: string; full: string }> {
  const end = performance.now() + LOOK_LIMIT_MS;
  const folders = [folder];
  for (let at = folders.pop(); at !== undefined; at = folders.pop()) {
    await nextTurn();
    if (performance.now() > end) refuse("Looking took too long. Ask for one folder.");
    const entries = readdirSync(at, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
    const inside: string[] = [];
    for (const entry of entries) {
      const full = join(at, entry.name);
      if (isGitName(entry.name) || entry.name === "node_modules") continue;
      if (entry.isDirectory()) inside.push(full);
      if (entry.isFile()) yield { path: relative(root, full).split(sep).join("/"), full };
    }
    folders.push(...inside.reverse());
  }
}

function folderFor(root: string, value: unknown): string {
  const folder = placeIn(root, value ?? "");
  const found = lstatSync(folder, { throwIfNoEntry: false });
  return found?.isDirectory() ? folder : refuse("There is no such folder.");
}

async function listFiles(root: string, { folder, contains = "" }: Input): Promise<string> {
  if (typeof contains !== "string") return refuse("contains must be a text.");
  const shown: string[] = [];
  let size = 0;
  for await (const { path } of filesIn(root, folderFor(root, folder))) {
    if (!path.toLowerCase().includes(contains.toLowerCase())) continue;
    size += path.length + 1;
    if (shown.length >= MAX_LISTED || size > MAX_ANSWER_CHARS) {
      return `${shown.join("\n")}\n[There are more. Ask for one folder, or use contains.]`;
    }
    shown.push(path);
  }
  return shown.length === 0 ? "No files." : shown.join("\n");
}

async function searchText(root: string, input: Input): Promise<string> {
  const { text: wanted, ignore_case: ignoreCase } = input;
  if (typeof wanted !== "string" || wanted === "") return refuse("The text to find is missing.");
  if (/[\r\n]/.test(wanted)) return refuse("Search for one line at a time.");
  const plain = (line: string) => (ignoreCase === true ? line.toLowerCase() : line);
  const needle = plain(wanted);
  const found: string[] = [];
  for await (const { path, full } of filesIn(root, folderFor(root, input.folder))) {
    if (path.split("/").some(isPrivate)) continue;
    await nextTurn();
    const { size } = lstatSync(full);
    if (size > MAX_SEARCHED_BYTES) continue;
    const bytes = readFileSync(full);
    if (bytes.includes(0)) continue;
    const content = bytes.toString("utf8");
    if (!plain(content).includes(needle)) continue;
    for (const [i, line] of content.split(/\r?\n/).entries()) {
      const at = plain(line).indexOf(needle);
      if (at === -1) continue;
      // The part with the text in it, should the line be very long.
      const from = Math.max(0, at - MAX_SHOWN_LINE / 2);
      found.push(`${path}:${i + 1}: ${line.slice(from, from + MAX_SHOWN_LINE)}`);
      if (found.length >= MAX_FOUND) return `${found.join("\n")}\n[There may be more. Search in one folder.]`;
    }
  }
  return found.length === 0 ? "Not found." : found.join("\n");
}

type Work = (root: string, input: Input, written: Written) => string | Promise<string>;
const WORK = new Map<string, Work>([
  ["read_file", readFile],
  ["list_files", listFiles],
  ["search_text", searchText],
  ["write_file", writeFile],
  ["edit_file", editFile],
]);

// `root`: the agent's own copy of the project. Made anew for each run. The answer never throws. `readOnly`: for
// who may change nothing, whatever its program was told.
export function createFileTools(root: string, { readOnly = false } = {}): DoFileWork {
  const written: Written = { chars: 0 };
  return async ({ tool, input }) => {
    try {
      const work = WORK.get(tool);
      const isForbidden = readOnly && CHANGES_FILES.has(tool);
      if (work === undefined || isForbidden || !isAbsolute(root))
        return { ok: false, text: "There is no such tool." };
      return { ok: true, text: await work(root, input, written) };
    } catch (err) {
      // An error of the system names a folder of this computer.
      return { ok: false, text: err instanceof Refused ? err.message : "The app could not do this." };
    }
  };
}
