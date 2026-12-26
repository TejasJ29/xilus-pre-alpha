/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by this test */
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { existsSync, mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { changedFiles, uncommittedFiles } from "./changed-files.ts";
import { git, makeTempDir } from "./test-helpers.ts";

let repo: string;

beforeAll(() => {
  repo = makeTempDir("changed-");
  git(repo, "init", "-b", "main");
  for (const f of ["a.txt", "old.txt", "keep.txt"]) writeFileSync(join(repo, f), "base\n");
  git(repo, "add", ".");
  git(repo, "commit", "-m", "base");
  git(repo, "switch", "-c", "task");
  mkdirSync(join(repo, "src"));
  writeFileSync(join(repo, "src", "new.ts"), "x\n");
  writeFileSync(join(repo, "a.txt"), "changed\n");
  git(repo, "mv", "old.txt", "renamed.txt"); // rename
  git(repo, "add", ".");
  git(repo, "commit", "-m", "task work");
  // A symlink and a submodule entry, made without touching the filesystem.
  const blob = git(repo, "rev-parse", "HEAD:a.txt");
  const commit = git(repo, "rev-parse", "HEAD");
  git(repo, "update-index", "--add", "--cacheinfo", `120000,${blob},link`);
  git(repo, "update-index", "--add", "--cacheinfo", `160000,${commit},sub`);
  git(repo, "commit", "-m", "special entries");
  // Loose files on disk: not part of the branch.
  writeFileSync(join(repo, "keep.txt"), "edited\n");
  mkdirSync(join(repo, "deep", "dir"), { recursive: true });
  writeFileSync(join(repo, "deep", "dir", "untracked.txt"), "u\n");
});

afterAll(() => rmSync(repo, { recursive: true, force: true }));

test("hooks in the repository never run", () => {
  const marker = join(repo, ".git", "hook-ran").replaceAll("\\", "/");
  // git status rewrites its index when a file only looks changed, and that calls this hook.
  const hook = join(repo, ".git", "hooks", "post-index-change");
  writeFileSync(hook, `#!/bin/sh\necho ran > '${marker}'\n`, { mode: 0o755 });
  const touch = () => utimesSync(join(repo, "a.txt"), new Date(), new Date(Date.now() - 60_000 * ++minutes));
  let minutes = 0;
  touch();
  git(repo, "status"); // control: plain git does run it
  expect(existsSync(marker)).toBe(true);
  rmSync(marker);
  touch();
  uncommittedFiles(repo);
  expect(existsSync(marker)).toBe(false);
  rmSync(hook);
});

describe("changedFiles", () => {
  test("lists committed changes on the branch, both sides of a rename, and flags symlinks/submodules", () => {
    const result = changedFiles(repo, "main", "task");
    expect(result.files).toEqual(["a.txt", "link", "old.txt", "renamed.txt", "src/new.ts", "sub"]);
    expect(result.special).toEqual(["link", "sub"]);
  });

  test("uses the named branch, not HEAD", () => {
    git(repo, "switch", "--detach", "main"); // HEAD now has no changes at all
    try {
      expect(changedFiles(repo, "main", "task").files).toContain("src/new.ts");
    } finally {
      git(repo, "switch", "task");
    }
  });

  test.each(["--output=x", "-x", "a..b", "a b", "", "main;rm"])(
    "refuses base ref %j before running git",
    (ref) => {
      expect(() => changedFiles(repo, ref, "task")).toThrow("unsafe ref");
      expect(() => changedFiles(repo, "main", ref)).toThrow("unsafe ref");
    },
  );
});

describe("uncommittedFiles", () => {
  test("lists edited and untracked files (not committed ones)", () => {
    expect(uncommittedFiles(repo).sort()).toEqual(["deep/dir/untracked.txt", "keep.txt"]);
  });
});
