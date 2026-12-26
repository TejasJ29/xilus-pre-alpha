// Checks that the project can hold task worktrees, and reads the commit new tasks start from.
import { isAbsolute } from "node:path";
import { gitIn, isUncPath } from "../worktree.ts";

export type ProjectHead = { ok: true; commit: string } | { ok: false; reason: string };

// Only reads: the project's own files and branch are never changed.
export function projectHead(projectDir: string, emptyHooksDir?: string): ProjectHead {
  if (!isAbsolute(projectDir) || isUncPath(projectDir)) {
    return { ok: false, reason: "the project folder must be an absolute local path" };
  }
  const notARepo: ProjectHead = { ok: false, reason: "the project folder is not a git repository" };
  let prefix: string;
  try {
    prefix = gitIn(projectDir, ["rev-parse", "--show-prefix"], emptyHooksDir).trim();
  } catch {
    return notARepo;
  }
  // Not empty: the repository starts in a folder above. Its worktrees would hold that whole
  // repository (for the default test project: this app itself), which is not what was asked for.
  if (prefix !== "") return notARepo;
  try {
    const commit = gitIn(projectDir, ["rev-parse", "--verify", "HEAD^{commit}"], emptyHooksDir).trim();
    return { ok: true, commit };
  } catch {
    return { ok: false, reason: "the project has no commit yet; make a first commit, then start again" };
  }
}
