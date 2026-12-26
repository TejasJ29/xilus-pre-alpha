/* eslint-disable security/detect-object-injection -- index is a loop counter bounded by the array length */
// Reads what a task changed. The gate looks at the committed branch only, never at
// loose files on disk, so what is checked is exactly what would be merged.
import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { git, type GitOptions } from "./git.ts";

// Letters, digits and . _ / - only; never starts with "-" so git cannot read it as an option.
const SAFE_REF = /^[A-Za-z0-9._/][A-Za-z0-9._/-]{0,99}$/;

export function assertSafeRef(ref: string): void {
  if (typeof ref !== "string" || !SAFE_REF.test(ref) || ref.includes("..")) {
    throw new Error("unsafe ref");
  }
}

// Anything in `git status` (edited, staged or untracked) means the worktree is not clean.
export function uncommittedFiles(worktreePath: string): string[] {
  const parts = git(worktreePath, ["status", "--porcelain=v1", "-z", "--untracked-files=all"])
    .split("\0")
    .filter((p) => p !== "");
  const files: string[] = [];
  // Changed on disk only, so the commit and the index still agree about them.
  const onDisk = parts.some((entry) => entry.startsWith(" M "));
  const untouched = new Set(onDisk ? untouchedFiles(worktreePath) : []);
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i]!;
    const file = entry.slice(3);
    if (!(entry.startsWith(" M ") && untouched.has(file))) files.push(file);
    if (/[RC]/.test(entry.slice(0, 2))) i++; // rename/copy entries carry the old path next
  }
  return files;
}

function holdsBlob(file: string, id: string): boolean {
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a tracked file of the worktree, only compared
    if (!lstatSync(file).isFile()) return false; // a link is not followed
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- same file
    const content = readFileSync(file);
    const hash = createHash(id.length === 64 ? "sha256" : "sha1");
    return hash.update(`blob ${content.length}\0`).update(content).digest("hex") === id;
  } catch {
    return false; // then git's word counts: the file is changed
  }
}

// Files git calls changed although they are, byte for byte, what the last commit holds. That happens
// when git would store them in another form than they were committed in, for example a file that was
// committed with \r\n before .gitattributes said "text". Nobody changed those.
export function untouchedFiles(worktreePath: string, options?: GitOptions): string[] {
  const list = ["diff-index", "--raw", "--no-abbrev", "--no-renames", "--ignore-submodules=none", "-z"];
  const parts = git(worktreePath, [...list, "HEAD", "--"], options).split("\0");
  const files: string[] = [];
  // Pairs: ":oldmode newmode oldid newid status", then the path.
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [oldMode, newMode, oldId = "", , status] = parts[i]!.slice(1).split(" ");
    const file = parts[i + 1]!;
    if (status !== "M" || oldMode !== newMode) continue;
    if (holdsBlob(join(worktreePath, file), oldId)) files.push(file);
  }
  return files;
}

export type ChangedFiles = {
  files: string[];
  // Added or changed symlinks (120000) and submodules (160000): they can point outside the folder.
  special: string[];
};

export function changedFiles(worktreePath: string, baseRef: string, branch: string): ChangedFiles {
  assertSafeRef(baseRef);
  assertSafeRef(branch);
  // --no-renames: a rename shows as old path deleted + new path added, so both are listed.
  // The trailing "--" ends the arguments, so nothing after it can be read as an option.
  const output = git(worktreePath, ["diff", "--raw", "--no-renames", "-z", `${baseRef}...${branch}`, "--"]);
  return parseRawDiff(output);
}

// Reads the output of `git diff --raw --no-renames -z`.
export function parseRawDiff(output: string): ChangedFiles {
  const parts = output.split("\0").filter((p) => p !== "");
  const files: string[] = [];
  const special: string[] = [];
  // Entries come in pairs: ":oldmode newmode oldsha newsha status" then the path.
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const newMode = parts[i]!.split(" ")[1];
    const path = parts[i + 1]!;
    files.push(path);
    if (newMode === "120000" || newMode === "160000") special.push(path);
  }
  return { files: [...new Set(files)].sort(), special };
}
