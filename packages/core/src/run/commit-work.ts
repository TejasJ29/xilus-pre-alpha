// Turns what a builder left in its worktree into one commit, or explains why it must not.
// The app commits, never the agent, and it treats the folder as untrusted.
import { checkAllowedFiles } from "../gate/allowed-files.ts";
import { parseRawDiff, untouchedFiles } from "../gate/changed-files.ts";
import { filterNames } from "../gate/git-settings.ts";
import { capFiles } from "../gate/hard-gate.ts";
import { findSecrets, SCAN_FLAGS, secretsText, type FoundSecret } from "../gate/secret-scan.ts";
import type { Task } from "../storage/tasks.ts";
import { findNestedGit, gitIn, gitLinkProblem } from "../worktree.ts";
import { plainText } from "./findings.ts";
import { goalForCommit } from "./fix-plan.ts";

const APP_NAME = "Agent Control Room";
const APP_EMAIL = "app@agent-control-room.invalid"; // .invalid can never be a real address

// A fixed author, no signing and no background clean-up, whatever the user's own git settings say.
// author.* and committer.* are set as well because they win over user.*.
export const COMMIT_CONFIG = [
  ...["user", "author", "committer"].flatMap((who) => [
    "-c",
    `${who}.name=${APP_NAME}`,
    "-c",
    `${who}.email=${APP_EMAIL}`,
  ]),
  ...["commit.gpgsign=false", "gc.auto=0", "maintenance.auto=false"].flatMap((setting) => ["-c", setting]),
];

export type CommitInput = {
  task: Pick<Task, "id" | "goal" | "allowedFiles">;
  worktreePath: string;
  gitLink: string; // the .git file's content from before the agent ran
  baseCommit: string;
  previousCommit?: string; // in a fix round: the commit that did not pass
  allowedSecret?: (value: string) => boolean; // the user said that it is not secret
  emptyHooksDir?: string; // only tests change this
};

export const NOTHING_CHANGED = "the fix round changed nothing";

export type CommitResult =
  { ok: true; commit: string; files: string[] } | { ok: false; reason: string; secrets?: FoundSecret[] };

// Files that decide what the checks do, or that give programs and agents orders of their own. In any
// folder, because the tools look in every folder, and in any case, because Windows ignores it.
const MAIN_CHECK_FILE = /(?:^|\/)(?:package\.json|\.npmrc)$/i;
const CHECK_FILES = [
  // What gets installed.
  /(?:^|\/)(?:(?:package-lock|npm-shrinkwrap)\.json|deno\.jsonc?|bunfig\.toml)$/i,
  /(?:^|\/)(?:yarn|bun|deno|cargo|poetry|uv|composer|gemfile)\.lock$/i,
  /(?:^|\/)(?:pnpm-lock\.yaml|pnpm-workspace\.yaml|bun\.lockb|\.pnpmfile\.c?js|\.pnp\.[\w.]+)$/i,
  /(?:^|\/)node_modules\//i,
  // What git does with files, and what the secret scan skips.
  /(?:^|\/)(?:\.gitattributes|\.gitmodules|\.lfsconfig|\.gitleaks\.toml|\.gitleaksignore)$/i,
  // Orders for agents and editors, and scripts that run by themselves.
  /(?:^|\/)(?:claude|claude\.local|agents|agents\.override|gemini)\.md$/i,
  /(?:^|\/)(?:\.mcp\.json|opencode\.jsonc?|\.cursorrules)$/i,
  /(?:^|\/)\.(?:claude|codex|cursor|gemini|opencode|vscode|github|husky|yarn)\//i,
  // Settings of the type checker, test runners, linters and build tools.
  /(?:^|[/.])[tj]sconfig[^/]*\.json$/i, // also web.tsconfig.json
  /[^/]\.(?:conf|config|workspace)\.[^/]+$/i, // vitest.config.ts, karma.conf.js, playwright.config.e2e.ts
  /(?:^|\/)\.[\w-]+rc$/i, // .prettierrc
  /(?:^|\/)\.[\w-]+rc\.\w+$/i, // .eslintrc.json
  /(?:^|\/)\.(?:eslintignore|prettierignore|editorconfig)$/i,
  /(?:^|\/)(?:biome\.jsonc?|(?:turbo|nx|lerna)\.json)$/i,
  /(?:^|\/)(?:(?:gnu)?makefile|pytest\.ini|tox\.ini|setup\.cfg|pyproject\.toml|conftest\.py)$/i,
  // What test settings usually load before the tests: vitest.setup.ts, setupTests.js, test/setup.ts.
  /(?:^|\/)(?:vitest|jest|tests?|global)[.-]?(?:setup|teardown)\.[cm]?[jt]sx?$/i,
  /(?:^|\/)setup-?(?:vitest|jest|tests?)\.[cm]?[jt]sx?$/i,
  /(?:^|\/)(?:tests?|__tests__)\/(?:setup|teardown)\.[cm]?[jt]sx?$/i,
];
const isCheckFile = (file: string) =>
  MAIN_CHECK_FILE.test(file) || CHECK_FILES.some((pattern) => pattern.test(file));
const MAX_CHECK_FILES = 20;

// The changed files that could weaken the task's own checks, made fit to store and show. `named`: those of
// them that the project's check command runs itself (check-scripts.ts).
export function checkFilesIn(files: string[], named: ReadonlySet<string> = new Set()): string[] {
  const depth = (file: string) => file.split("/").length;
  // package.json, .npmrc and the check's own scripts first, then the top folder: those matter most, so the
  // limit must not push them out, however many other files an agent adds.
  const rank = (file: string) => (MAIN_CHECK_FILE.test(file) || named.has(file) ? 0 : 1);
  const found = files
    .filter((file) => isCheckFile(file) || named.has(file))
    .sort((a, b) => rank(a) - rank(b) || depth(a) - depth(b));
  // A folder name can hold line breaks or invisible characters.
  const plain = found.map((file) => plainText(file, 1000).replace(/[\n\t]/g, "?"));
  const listed = capFiles(plain).outsideFiles.slice(0, MAX_CHECK_FILES);
  const more = found.length - listed.length;
  return more > 0 ? [...listed, `(and ${more} more)`] : listed;
}

export function shortList(files: string[]): string {
  const more = files.length > 3 ? ` and ${files.length - 3} more` : "";
  return files.slice(0, 3).join(", ") + more;
}

const LFS_POINTER = /^version https:\/\/git-lfs\.github\.com\/spec\/[^\n]{1,20}\n[^]{0,1000}$/;

// Files that the project keeps with a filter program (Git LFS, git-crypt). Those programs are off in the
// builder's folder, so its content would be stored as it is: a big file in the history for ever, or a
// text that should have been encrypted. A pointer of Git LFS is what git would store anyway.
function filteredFiles(git: (args: string[]) => string, baseCommit: string): string[] {
  const names = filterNames(git(["config", "--list", "--name-only", "-z"]));
  if (names.size === 0) return [];
  const changed = ["diff", "--cached", "--name-only", "--no-renames", "--diff-filter=d", "-z", baseCommit];
  const files = git([...changed, "--"])
    .split("\0")
    .filter(Boolean);
  const found: string[] = [];
  // In groups, because Windows limits how long a command may be.
  for (let i = 0; i < files.length; i += 50) {
    const answer = git(["check-attr", "--cached", "-z", "filter", "--", ...files.slice(i, i + 50)]).split(
      "\0",
    );
    // Three parts for each file: its name, "filter", the name of the filter.
    for (let at = 0; at + 2 < answer.length; at += 3) {
      const file = answer.at(at) ?? "";
      if (!names.has(answer.at(at + 2) ?? "")) continue;
      const size = Number(git(["cat-file", "-s", `:0:${file}`]));
      if (size > 1024 || !LFS_POINTER.test(git(["cat-file", "blob", `:0:${file}`]))) found.push(file);
    }
  }
  return found;
}

export function commitWork(input: CommitInput): CommitResult {
  const { task, worktreePath, baseCommit, emptyHooksDir } = input;
  const refuse = (reason: string): CommitResult => ({ ok: false, reason });

  // Both must come before the first git command: git would read a config the agent wrote.
  const linkProblem = gitLinkProblem(worktreePath, input.gitLink);
  if (linkProblem !== null) return refuse(linkProblem);
  const nested = findNestedGit(worktreePath);
  if (nested !== null) return refuse(`the builder made a git repository inside the worktree: ${nested}`);

  const git = (args: string[]) => gitIn(worktreePath, args, emptyHooksDir);
  // Stage first, then check the staged list: that is exactly what the commit will hold.
  git(["add", "--all"]);
  // Not work of the builder, and usually outside its allowed files.
  const untouched = untouchedFiles(worktreePath, { hooksDir: emptyHooksDir });
  // In groups, because Windows limits how long a command may be.
  for (let i = 0; i < untouched.length; i += 50) {
    git(["--literal-pathspecs", "reset", "--quiet", "HEAD", "--", ...untouched.slice(i, i + 50)]);
  }
  // --ignore-submodules=none: a .gitmodules file the agent wrote could otherwise hide an entry.
  const listing = ["--raw", "--no-renames", "--ignore-submodules=none", "-z"];
  const staged = parseRawDiff(git(["diff", "--cached", ...listing, baseCommit, "--"]));
  if (staged.files.length === 0) return refuse("the builder made no changes");
  if (staged.special.length > 0) {
    return refuse(`the builder made a link, which is not allowed: ${shortList(staged.special)}`);
  }
  const allowed = checkAllowedFiles(staged.files, task.allowedFiles);
  if (!allowed.ok) {
    return refuse(`the builder changed files outside its allowed files: ${shortList(allowed.outsideFiles)}`);
  }

  const filtered = filteredFiles(git, baseCommit);
  if (filtered.length > 0) {
    return refuse(
      `the builder changed files that this project keeps with a filter program such as Git LFS, which agents cannot do: ${shortList(filtered)}; change those by hand and leave them out of the task`,
    );
  }

  // Before the commit, because what is in the history stays there.
  const secrets = findSecrets(
    git(["-c", "core.quotePath=false", "diff", "--cached", ...SCAN_FLAGS, baseCommit, "--"]),
    input.allowedSecret,
  );
  if (secrets.length > 0) {
    const reason = `nothing was committed, because ${secretsText(secrets)}. If it is secret, press Try again`;
    return { ok: false, reason, secrets };
  }

  if (input.previousCommit !== undefined) {
    if (git(["rev-parse", "HEAD"]).trim() !== input.previousCommit) {
      return refuse("the task's branch was changed by something else");
    }
    const since = parseRawDiff(git(["diff", "--cached", ...listing, input.previousCommit, "--"]));
    if (since.files.length === 0) return refuse(NOTHING_CHANGED);
  }

  const message = `Task ${task.id}\n\n${goalForCommit(task.goal)}`;
  git([...COMMIT_CONFIG, "commit", "--quiet", "--no-verify", "--no-gpg-sign", "-m", message]);
  return { ok: true, commit: git(["rev-parse", "HEAD"]).trim(), files: staged.files };
}
