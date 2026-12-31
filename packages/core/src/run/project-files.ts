// The names of the files in a project, for the list the page opens after an "@". Only names: no file is opened.
// Git makes the list, so it holds nothing that the project ignores, and nothing from outside its folder.
import { lstatSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { readGit } from "../gate/git.ts";
import { removeHidden } from "../hidden-chars.ts";
import { isSecretFile } from "../secret-files.ts";
import { isUncPath } from "../worktree.ts";
import { projectHead } from "./project.ts";

export type ProjectFiles = {
  files: string[]; // paths from the top folder of the project, with "/", the least deep first
  // In no commit yet, so they are not in the copy of the project that the Lead reads (leadFolder in
  // plan/run-planning.ts).
  newFiles: string[];
  isCut: boolean; // there are more
};
export type FilesResult = ({ ok: true } & ProjectFiles) | { ok: false; reason: string };

export const MAX_FILES_LISTED = 5000;
const MAX_PATH_CHARS = 1000;
const KNOWN_LIMIT_MS = 20_000;
// For the new ones git looks into every folder. The list is still of use without them.
const NEW_LIMIT_MS = 5_000;

const KNOWN = ["ls-files", "-z", "--stage"];
// Nobody means a file in node_modules, and a project that forgot to ignore it has thousands of them.
// Known to git, but in no commit yet.
const ADDED = ["diff", "--cached", "--name-only", "--no-renames", "--no-ext-diff", "--diff-filter=A", "-z"];
const NEW = ["ls-files", "-z", "--others", "--exclude-standard", "--exclude=node_modules/"];

// Too many names, or too slow. What came until then is right, but for the name it broke off in.
const wasBrokenOff = (error: Error) =>
  error.name === "AbortError" ||
  (error as NodeJS.ErrnoException).code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";

async function namesFrom(dir: string, args: string[], limitMs: number) {
  const { output, error } = await readGit(dir, args, { signal: AbortSignal.timeout(limitMs) });
  if (error !== null && !wasBrokenOff(error)) throw error;
  return { names: output.toString("utf8").split("\0").slice(0, -1), isWhole: error === null };
}

// "100644 <id> 0\t<path>". Only plain files: a link (120000) could lead anywhere, and a submodule (160000)
// is another project. In a merge that is not finished one file has several lines.
function plainOnes(lines: string[]): string[] {
  const files = lines.filter((line) => line.startsWith("100"));
  return [...new Set(files.map((line) => line.slice(line.indexOf("\t") + 1)))];
}

function isPlainFile(path: string): boolean {
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a name git gave, in the project; a link is not followed
    return lstatSync(path).isFile();
  } catch {
    return false; // gone again
  }
}

// A name with a character that nobody sees, or that is no valid text, cannot be written into a message.
const canBeWritten = (path: string) =>
  path.length <= MAX_PATH_CHARS && !path.includes("\ufffd") && removeHidden(path, "") === path;
const mayBeShown = (path: string) => canBeWritten(path) && !isSecretFile(path);

// What lies at the top of a project is what people mean most often. Git sorts by name, and that stays.
function leastDeepFirst(paths: string[]): string[] {
  const byDepth = new Map<number, string[]>();
  for (const path of paths) {
    const depth = path.split("/").length;
    const same = byDepth.get(depth);
    if (same === undefined) byDepth.set(depth, [path]);
    else same.push(path);
  }
  return [...byDepth].toSorted(([a], [b]) => a - b).flatMap(([, same]) => same);
}

// Stops looking as soon as it has enough: a project can have a hundred thousand files.
function firstOf(paths: string[], count: number, isFine: (path: string) => boolean): string[] {
  const found: string[] = [];
  for (const path of paths) {
    if (found.length >= count) break;
    if (isFine(path)) found.push(path);
  }
  return found;
}

export async function listProjectFiles(dir: string, max = MAX_FILES_LISTED): Promise<ProjectFiles> {
  if (!isAbsolute(dir) || isUncPath(dir))
    throw new Error("the project folder must be an absolute local path");
  const [known, added, others] = await Promise.all([
    namesFrom(dir, KNOWN, KNOWN_LIMIT_MS),
    namesFrom(dir, ADDED, KNOWN_LIMIT_MS),
    namesFrom(dir, NEW, NEW_LIMIT_MS),
  ]);
  // One more than there is room for, to see whether there are more.
  const isAdded = new Set(added.names);
  const plain = plainOnes(known.names);
  const committed = plain.filter((path) => !isAdded.has(path));
  const files = firstOf(leastDeepFirst(committed), max + 1, mayBeShown);
  // Git writes a folder with a history of its own as "name/": another project, and no plain file.
  const isNewFile = (path: string) => mayBeShown(path) && !path.endsWith("/") && isPlainFile(join(dir, path));
  const inNoCommit = [...plain.filter((path) => isAdded.has(path)), ...others.names];
  const newFiles = firstOf(leastDeepFirst(inNoCommit), max + 1 - files.length, isNewFile);
  const isCut =
    [known, added, others].some(({ isWhole }) => !isWhole) || files.length + newFiles.length > max;
  // Without a commit the Lead gets no copy: it reads the folder itself, with all that is in there.
  if (!projectHead(dir).ok) {
    return { files: leastDeepFirst([...files, ...newFiles]).slice(0, max), newFiles: [], isCut };
  }
  return { files: files.slice(0, max), newFiles: newFiles.slice(0, max - files.length), isCut };
}

const FRESH_MS = 5_000;
const MAX_KEPT = 5; // projects

// The page asks each time somebody types an "@", and git does not have to look again for every one of them.
// The reason holds no path: the page shows it.
export function createFileLists(freshMs = FRESH_MS): (dir: string) => Promise<FilesResult> {
  const kept = new Map<string, { list: Promise<FilesResult>; until: number }>();
  async function look(dir: string): Promise<FilesResult> {
    try {
      return { ok: true, ...(await listProjectFiles(dir)) };
    } catch (err) {
      console.error(`could not list the files of a project: ${String(err)}`);
      return { ok: false, reason: "the files of this project could not be listed" };
    }
  }
  return (dir) => {
    const last = kept.get(dir);
    if (last !== undefined && Date.now() < last.until) return last.list;
    // While git is still looking, everybody waits for the same answer.
    const now = { list: look(dir), until: Infinity };
    void now.list.then(() => (now.until = Date.now() + freshMs));
    kept.delete(dir);
    kept.set(dir, now);
    for (const old of [...kept.keys()].slice(0, -MAX_KEPT)) kept.delete(old);
    return now.list;
  };
}
