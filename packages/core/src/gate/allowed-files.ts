// Hard gate 3 (SPEC section 8): the task changed only files it was allowed to.
import { matchesGlob } from "./glob.ts";

export type AllowedFilesResult = { ok: boolean; outsideFiles: string[]; reason?: string };

// Paths come from git, but we still refuse anything that could point outside the worktree.
export function isSafeRelativePath(path: string): boolean {
  if (path.length === 0) return false;
  if (/[\0\r\n\\]/.test(path)) return false;
  if (path.startsWith("/") || /^[a-zA-Z]:/.test(path)) return false;
  return !path.split("/").includes("..");
}

export function checkAllowedFiles(
  changed: string[],
  allowedFiles: string[],
  caseInsensitive = process.platform === "win32",
): AllowedFilesResult {
  if (changed.length === 0) return { ok: false, outsideFiles: [], reason: "no changes" };
  const outsideFiles = changed.filter(
    (file) =>
      !isSafeRelativePath(file) || !allowedFiles.some((entry) => matchesGlob(entry, file, caseInsensitive)),
  );
  return { ok: outsideFiles.length === 0, outsideFiles };
}
