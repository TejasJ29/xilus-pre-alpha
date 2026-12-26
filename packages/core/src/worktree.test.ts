import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { replaceGitFile } from "./gate/test-helpers.ts";
import { resolveExecutable } from "./exec-path.ts";
import {
  addDetachedWorktree,
  addWorktree,
  discardWorktree,
  findNestedGit,
  gitIn,
  gitLinkProblem,
  isInsideDir,
  isUncPath,
  listWorktrees,
  readGitLink,
  removeWorktree,
} from "./worktree.ts";
import { removeFolder } from "./remove-folder.ts";

let dir: string;
let repo: string;
let root: string;
let hooks: string;
let marker: string;

// Runs git directly, as a person would (hooks on), for setting up the test repository.
function gitHere(args: string[]) {
  const result = spawnSync(resolveExecutable("git"), args, { encoding: "utf8", windowsHide: true });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "worktree-"));
  repo = join(dir, "repo");
  root = join(dir, "worktrees");
  hooks = join(dir, "no-hooks");
  marker = join(dir, "hook-ran.txt");
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- temp paths made by this test
  for (const folder of [repo, root]) mkdirSync(folder);
  gitHere(["-C", repo, "init", "-q"]);
  gitHere([
    "-C",
    repo,
    "-c",
    "user.name=test",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "init",
  ]);
  // A hook planted in the repository: it must never run when the app calls git.
  const hook = join(repo, ".git", "hooks", "post-checkout");
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- temp path made by this test
  writeFileSync(hook, `#!/bin/sh\necho ran >> "${marker.replaceAll("\\", "/")}"\n`, { mode: 0o755 });
});
afterEach(() => {
  removeFolder(dir);
});

const config = () => ({ worktreesRoot: root, emptyHooksDir: hooks });

describe("addWorktree and removeWorktree", () => {
  it("create and remove a worktree without running the repository's hooks", () => {
    // Control: the planted hook really runs when git is called normally.
    gitHere([
      "-C",
      repo,
      "-c",
      `core.hooksPath=${join(repo, ".git", "hooks")}`,
      "checkout",
      "-q",
      "-b",
      "control",
    ]);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- temp path made by this test
    expect(existsSync(marker)).toBe(true);
    rmSync(marker);

    const path = join(root, "task-1");
    addWorktree(repo, path, "task/add-login-1", config());
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- temp path made by this test
    expect(existsSync(join(path, ".git"))).toBe(true);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- temp path made by this test
    expect(existsSync(marker)).toBe(false);
    expect(listWorktrees(repo, hooks)).toContain("task/add-login-1");

    removeWorktree(repo, path, "task/add-login-1", config());
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- temp path made by this test
    expect(existsSync(path)).toBe(false);
    expect(listWorktrees(repo, hooks)).not.toContain("task/add-login-1");
  });

  it("refuses branch names that are not task/<slug>", () => {
    const path = join(root, "x");
    for (const branch of [
      "main",
      "task/",
      "task/Upper",
      "task/a b",
      "-b",
      "task/../main",
      `task/${"a".repeat(61)}`,
    ]) {
      expect(() => addWorktree(repo, path, branch, config()), branch).toThrow(/branch must look like/);
    }
  });

  it("refuses a path outside the worktrees folder, a relative path and a network path", () => {
    const branch = "task/x";
    expect(() => addWorktree(repo, join(dir, "elsewhere"), branch, config())).toThrow(/inside the worktrees/);
    expect(() => addWorktree(repo, join(root, "..", "escape"), branch, config())).toThrow(
      /inside the worktrees/,
    );
    expect(() => addWorktree(repo, root, branch, config())).toThrow(/inside the worktrees/);
    expect(() => addWorktree(repo, "relative/path", branch, config())).toThrow(/absolute local path/);
    expect(() => addWorktree(repo, "\\\\server\\share\\wt", branch, config())).toThrow(/absolute local path/);
  });

  it("refuses to use a 'no hooks' folder that has something in it", () => {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- temp path made by this test
    mkdirSync(hooks);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- temp path made by this test
    writeFileSync(join(hooks, "post-checkout"), "#!/bin/sh\n");
    expect(() => addWorktree(repo, join(root, "t"), "task/t", config())).toThrow(/not empty/);
  });
});

describe("path helpers", () => {
  it("isUncPath spots network paths", () => {
    expect(isUncPath("\\\\server\\share")).toBe(true);
    expect(isUncPath("//server/share")).toBe(true);
    expect(isUncPath("\\\\?\\C:\\x")).toBe(true);
    expect(isUncPath("C:\\x")).toBe(false);
    // Mixed slashes are network paths on Windows too.
    expect(isUncPath("/\\server\\share")).toBe(true);
    expect(isUncPath("\\/server/share")).toBe(true);
    expect(isUncPath("/x")).toBe(false);
  });

  it("isInsideDir is strict", () => {
    expect(isInsideDir(root, join(root, "a"))).toBe(true);
    expect(isInsideDir(root, join(root, "a", "b"))).toBe(true);
    expect(isInsideDir(root, root)).toBe(false);
    expect(isInsideDir(root, join(root, "..", "a"))).toBe(false);
    expect(isInsideDir(root, `${root}-sibling`)).toBe(false);
  });
});

describe("a worktree an agent worked in", () => {
  /* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by this test */
  let path: string;
  let link: string;
  beforeEach(() => {
    path = join(root, "t");
    addWorktree(repo, path, "task/t", config());
    link = readGitLink(path)!;
  });

  it("gitLinkProblem accepts only the untouched regular file", () => {
    const file = join(path, ".git");
    expect(link).toMatch(/^gitdir: /);
    expect(gitLinkProblem(path, link)).toBeNull();
    replaceGitFile(path, `${link}\n`);
    expect(gitLinkProblem(path, link)).toMatch(/was changed/);
    rmSync(file);
    expect(gitLinkProblem(path, link)).toMatch(/removed or replaced/);
    mkdirSync(file);
    expect(gitLinkProblem(path, link)).toMatch(/removed or replaced/);
  });

  // Making a link needs extra rights on Windows.
  it.skipIf(process.platform === "win32")("gitLinkProblem refuses a link, even to the same content", () => {
    renameSync(join(path, ".git"), join(dir, "copy"));
    symlinkSync(join(dir, "copy"), join(path, ".git"));
    expect(gitLinkProblem(path, link)).toMatch(/removed or replaced/);
  });

  it("findNestedGit finds a .git at any depth, in the spellings Windows accepts", () => {
    mkdirSync(join(path, "a", "b"), { recursive: true });
    writeFileSync(join(path, "a", ".gitignore"), "");
    expect(findNestedGit(path)).toBeNull();
    for (const name of [".git", ".GIT", "git~1"]) {
      writeFileSync(join(path, "a", "b", name), "gitdir: x");
      expect(findNestedGit(path), name).toBe(join("a", "b", name));
      rmSync(join(path, "a", "b", name));
    }
  });

  it("starts the branch at the given commit and refuses anything that is not a commit id", () => {
    const first = gitIn(repo, ["rev-parse", "HEAD"], hooks).trim();
    const identity = [
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.invalid",
      "-c",
      "commit.gpgsign=false",
    ];
    gitHere(["-C", repo, ...identity, "commit", "-q", "--allow-empty", "-m", "second"]);
    addWorktree(repo, join(root, "old"), "task/old", config(), first);
    expect(gitIn(join(root, "old"), ["rev-parse", "HEAD"], hooks).trim()).toBe(first);
    for (const base of ["HEAD", "--force", ""]) {
      expect(() => addWorktree(repo, join(root, "x"), "task/x", config(), base), base).toThrow(/commit id/);
    }
  });
  /* eslint-enable security/detect-non-literal-fs-filename */
});

describe("discardWorktree", () => {
  /* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by this test */
  it("removes the folder and keeps the branch, also when it is already gone", () => {
    const path = join(root, "one");
    addWorktree(repo, path, "task/one", config());
    writeFileSync(join(path, "new.txt"), "x");
    expect(discardWorktree(repo, path, config())).toBe(true);
    expect(existsSync(path)).toBe(false);
    expect(listWorktrees(repo, hooks)).not.toContain("task/one");
    expect(gitIn(repo, ["branch", "--list", "task/one"], hooks)).toContain("task/one");
    expect(discardWorktree(repo, path, config())).toBe(true);
    expect(existsSync(marker)).toBe(false);
  });

  it("leaves the user's own worktrees alone, even one whose folder is away", () => {
    const own = join(dir, "own");
    gitHere(["-C", repo, "worktree", "add", "-q", "-b", "own", own]);
    writeFileSync(join(own, "staged.txt"), "x");
    gitHere(["-C", own, "add", "staged.txt"]);
    renameSync(own, join(dir, "unplugged"));

    const path = join(root, "one");
    addWorktree(repo, path, "task/one", config());
    replaceGitFile(path, "gitdir: nowhere\n"); // git refuses: the fallback is used
    expect(discardWorktree(repo, path, config())).toBe(true);
    expect(listWorktrees(repo, hooks)).not.toContain("task/one");
    expect(discardWorktree(repo, join(root, "never-made"), config())).toBe(true);

    renameSync(join(dir, "unplugged"), own);
    expect(gitIn(own, ["status", "--porcelain"], hooks)).toContain("A  staged.txt");
  });

  it("never deletes anything that is not a folder directly in the worktrees folder", () => {
    const outside = join(dir, "outside");
    const nested = join(root, "one", "two");
    for (const folder of [outside, nested]) mkdirSync(folder, { recursive: true });
    for (const path of [outside, root, dir, nested, join(root, ".."), join(root, "..", "outside")]) {
      expect(() => discardWorktree(repo, path, config()), path).toThrow(/directly in the worktrees folder/);
    }
    expect(existsSync(outside)).toBe(true);
    expect(existsSync(nested)).toBe(true);
  });
  /* eslint-enable security/detect-non-literal-fs-filename */
});

describe("addDetachedWorktree", () => {
  it("holds exactly that commit, without a branch, and discardWorktree removes it again", () => {
    const commit = gitIn(repo, ["rev-parse", "HEAD"], hooks).trim();
    const path = join(root, "reader");
    addDetachedWorktree(repo, path, commit, config());
    expect(gitIn(path, ["rev-parse", "HEAD"], hooks).trim()).toBe(commit);
    expect(gitIn(path, ["branch", "--show-current"], hooks).trim()).toBe("");
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- temp path made by this test
    expect(existsSync(marker)).toBe(false); // the repository's hooks did not run
    expect(discardWorktree(repo, path, config())).toBe(true);
    expect(listWorktrees(repo, hooks)).not.toContain("reader");
  });

  it("refuses other places and anything but a full commit id", () => {
    const commit = "a".repeat(40);
    for (const path of [join(dir, "elsewhere"), root, join(root, "deep", "er")]) {
      expect(() => addDetachedWorktree(repo, path, commit, config())).toThrow(/directly in the worktrees/);
    }
    for (const bad of ["HEAD", "main", "--force", "abc123"]) {
      expect(() => addDetachedWorktree(repo, join(root, "x"), bad, config())).toThrow(/full commit id/);
    }
  });
});
