// The files of one commit that a preview may show, read straight from git. Nothing is checked out and
// nothing of the project is run, so files that are in no commit (such as .env) can never show up, and
// neither can a later change.
import { isAbsolute } from "node:path";
import { readGit } from "../gate/git.ts";
import { namesSecret } from "../secret-files.ts";
import { gitIn, isUncPath } from "../worktree.ts";

const COMMIT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const READ_LIMIT_MS = 20_000;
export const MAX_FILE_BYTES = 25 * 1024 * 1024;

const UTF8 = "; charset=utf-8";
const CODE_TYPES = new Map([
  ["html", `text/html${UTF8}`],
  ["htm", `text/html${UTF8}`],
  ["js", `text/javascript${UTF8}`],
  ["mjs", `text/javascript${UTF8}`],
  ["css", `text/css${UTF8}`],
  ["wasm", "application/wasm"],
  ["svg", "image/svg+xml"],
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["gif", "image/gif"],
  ["webp", "image/webp"],
  ["avif", "image/avif"],
  ["ico", "image/x-icon"],
  ["woff", "font/woff"],
  ["woff2", "font/woff2"],
  ["ttf", "font/ttf"],
  ["otf", "font/otf"],
  ["mp3", "audio/mpeg"],
  ["wav", "audio/wav"],
  ["ogg", "audio/ogg"],
  ["mp4", "video/mp4"],
  ["webm", "video/webm"],
]);
// Files that hold data. Only here a name such as "credentials.json" counts as secret: a password.js is
// normally the code of a form, and the page would break without it.
const DATA_TYPES = new Map([
  ["json", `application/json${UTF8}`],
  ["webmanifest", `application/manifest+json${UTF8}`],
  ["txt", `text/plain${UTF8}`],
  ["csv", `text/csv${UTF8}`],
  ["xml", `application/xml${UTF8}`],
  ["md", `text/plain${UTF8}`],
]);

export type CommitFile = { oid: string; size: number; contentType: string };
// A Map, not an object, so "__proto__" is just a missing name. The names are exactly git's own.
export type CommitFiles = Map<string, CommitFile>;
export type CommitListing = {
  files: CommitFiles; // what may be served
  names: string[]; // every plain file, also what is never served: only to tell what kind of project it is
};

// Null for everything that must not or cannot be shown. A list of what is allowed, not of what is not.
function contentTypeOf(path: string): string | null {
  const parts = path.split("/");
  if (parts.some((part) => part.startsWith("."))) return null; // .git, .env, .npmrc and the like
  const name = parts.at(-1)!;
  const dot = name.lastIndexOf(".");
  const extension = name.slice(dot + 1).toLowerCase();
  if (dot <= 0) return null;
  const code = CODE_TYPES.get(extension);
  if (code !== undefined) return code;
  return namesSecret(name.slice(0, dot)) ? null : (DATA_TYPES.get(extension) ?? null);
}

// Throws if git cannot read the commit.
export function listCommit(projectDir: string, commit: string, hooksDir?: string): CommitListing {
  if (!isAbsolute(projectDir) || isUncPath(projectDir)) {
    throw new Error("the project folder must be an absolute local path");
  }
  if (!COMMIT_ID.test(commit)) throw new Error("the commit must be a full commit id");
  gitIn(projectDir, ["rev-parse", "--verify", `${commit}^{commit}`], hooksDir); // no id of something else
  const output = gitIn(projectDir, ["ls-tree", "-r", "-l", "-z", "--full-tree", commit], hooksDir);
  const files: CommitFiles = new Map();
  const names: string[] = [];
  for (const entry of output.split("\0")) {
    // Only plain files. A link (120000) could lead anywhere, and a submodule (160000) is another project.
    const [, oid, size, path] = /^100(?:644|755) blob ([0-9a-f]+) +(\d+)\t(.+)$/s.exec(entry) ?? [];
    if (oid === undefined || size === undefined || path === undefined) continue;
    names.push(path);
    const contentType = contentTypeOf(path);
    if (contentType !== null) files.set(path, { oid, size: Number(size), contentType });
  }
  return { files, names };
}

// The exact bytes of one file. `cat-file blob` gives what git stores and never starts a filter.
export async function readFileOf(
  projectDir: string,
  { oid, size }: CommitFile,
  { hooksDir, signal }: { hooksDir?: string; signal?: AbortSignal } = {},
): Promise<Buffer> {
  if (size > MAX_FILE_BYTES) throw new Error("the file is too large to show");
  const timeUp = AbortSignal.timeout(READ_LIMIT_MS);
  const { output, error } = await readGit(projectDir, ["cat-file", "blob", oid], {
    ...{ hooksDir, maxBytes: MAX_FILE_BYTES },
    signal: signal ? AbortSignal.any([signal, timeUp]) : timeUp,
  });
  if (error !== null) throw error;
  return output;
}
