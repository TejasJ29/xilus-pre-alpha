/* eslint-disable security/detect-non-literal-fs-filename -- only paths inside the reviewer's own copy, which the app has just made */
// Prepares and watches the reviewer's own copy of the work, a folder that is thrown away after it.
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readlinkSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { plainText } from "../run/findings.ts";
import { removeFolder } from "../remove-folder.ts";

// Claude Code reads these as instructions, from any folder it looks into. On Windows and macOS upper
// and lower case are the same, and Windows ignores dots and spaces at the end of a name.
const INSTRUCTIONS = new Set(["claude.md", "claude.local.md", ".claude"]);
const isInstructions = (name: string) => INSTRUCTIONS.has(name.toLowerCase().replace(/[. ]+$/, ""));
const isGit = (name: string) => name.toLowerCase() === ".git";

const MAX_NAMED = 50;

// Removes them and returns their paths, as text that is fit for a prompt. A link is removed or left
// alone, never followed. Throws if one cannot be removed.
export function removeInstructions(folder: string): string[] {
  const removed: string[] = [];
  const look = (inside: string) => {
    for (const entry of readdirSync(join(folder, inside), { withFileTypes: true })) {
      const path = inside === "" ? entry.name : `${inside}/${entry.name}`;
      if (isInstructions(entry.name)) {
        removeFolder(join(folder, path), 5);
        removed.push(plainText(path, 300).replace(/[\n\t]/g, "?") || "?");
      } else if (entry.isDirectory() && !isGit(entry.name)) look(path);
    }
  };
  look("");
  const more = removed.length - MAX_NAMED;
  return more > 0 ? [...removed.slice(0, MAX_NAMED), `and ${more} more`] : removed;
}

// A mark of everything in the folder: names, kinds and contents. Two different marks mean that
// something changed the copy meanwhile, so the reviewer did not judge what is really committed.
export async function folderMark(folder: string): Promise<string> {
  const hash = createHash("sha256");
  const look = async (inside: string): Promise<void> => {
    for (const name of readdirSync(join(folder, inside)).sort()) {
      const path = join(inside, name);
      const found = lstatSync(join(folder, path));
      hash.update(`${path}\0${found.mode}\0`);
      if (found.isDirectory()) await look(path);
      else if (found.isSymbolicLink()) hash.update(readlinkSync(join(folder, path)));
      // Of its own copy git made nothing but files, folders and links. Reading a pipe would never end.
      else if (found.isFile()) hash.update(await readFile(join(folder, path)));
      hash.update("\0");
    }
  };
  await look("");
  return hash.digest("hex");
}
