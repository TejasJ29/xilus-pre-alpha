/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by tests */
// Shared by the gate tests.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const fixture = join(import.meta.dirname, "..", "..", "fixtures", "gate", "check-fixture.mjs");
export const tmpRoot = join(import.meta.dirname, "..", "..", "..", "..", ".tmp");

// Ends what the fixture's "leftover" mode started. On Linux the gate has usually done that already.
export function endLeftover(pidFile: string): void {
  if (!existsSync(pidFile)) return;
  try {
    process.kill(Number(readFileSync(pidFile, "utf8")), "SIGKILL");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ESRCH") throw err;
  }
}

// Runs git with a throwaway identity and no signing, inside a temp repo. Returns stdout.
export function git(cwd: string, ...args: string[]): string {
  const r = spawnSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args],
    { cwd, encoding: "utf8", windowsHide: true },
  );
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

// As an agent could do it. Git for Windows hides a worktree's .git file, and Windows refuses to write over
// a hidden file, so the old one goes first.
export function replaceGitFile(folder: string, text: string): void {
  rmSync(join(folder, ".git"));
  writeFileSync(join(folder, ".git"), text);
}

export function makeTempDir(prefix: string): string {
  mkdirSync(tmpRoot, { recursive: true }); // .tmp is git-ignored, so a fresh checkout lacks it
  return mkdtempSync(join(tmpRoot, prefix));
}

// A repo on branch `task` with one allowed commit (src/ok.ts) on top of main (base.txt).
export function makeTaskRepo(): string {
  const repo = makeTempDir("repo-");
  git(repo, "init", "-b", "main");
  writeFileSync(join(repo, "base.txt"), "base\n");
  writeFileSync(join(repo, ".gitignore"), "node_modules/\n");
  git(repo, "add", ".");
  git(repo, "commit", "-m", "base");
  git(repo, "switch", "-c", "task");
  mkdirSync(join(repo, "src"));
  writeFileSync(join(repo, "src", "ok.ts"), "x\n");
  git(repo, "add", ".");
  git(repo, "commit", "-m", "work");
  return repo;
}
