/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by these tests */
// Bringing main forward while the user has it checked out: when that is refused, which programs may
// run, and what is left when it fails halfway. In real throwaway repositories.
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { git } from "../gate/test-helpers.ts";
import { commitAll, World, write, type Files } from "./plan-test-helpers.ts";
import { putBack, updateProject } from "./update-project.ts";
import { fileChanges, projectProblem, whereIs } from "./way-clear.ts";

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });
const isWindows = process.platform === "win32"; // no Unix signals, file modes or free links there
const inShell = (path: string) => path.replaceAll("\\", "/"); // git runs filters and hooks with sh
let w: World;
beforeEach(() => {
  w = new World();
});
afterEach(() => w.close());

// A newer version of main, made in another worktree, so the project folder still has the old one.
function newer(files: Files, gone: string[] = [], change: (folder: string) => void = () => {}) {
  const from = w.main();
  const folder = w.at("newer");
  w.git("worktree", "add", "-q", "--detach", folder, from);
  for (const file of gone) rmSync(join(folder, file), { recursive: true });
  change(folder);
  const to = commitAll(folder, files);
  w.git("worktree", "remove", "--force", folder);
  return { branch: "main", from, to, changes: fileChanges(w.planRepo, from, to) };
}
const problem = (update: ReturnType<typeof newer>) => projectProblem(w.planRepo, update.changes);
const failure = (update: ReturnType<typeof newer>) => {
  const result = updateProject(w.planRepo, update);
  return result.moved ? "it moved" : result.reason;
};
const read = (file: string) => readFileSync(join(w.repo, file), "utf8");

describe("the user's files are out of the way or it is refused", () => {
  it.each<[string, Files, Files, string]>([
    ["untracked", { "new.txt": "n\n" }, { "new.txt": "mine\n" }, "new.txt"],
    ["ignored", { "new.log": "n\n" }, { "new.log": "mine\n" }, "new.log"],
    ["the same content", { "new.txt": "n\n" }, { "new.txt": "n\n" }, "new.txt"],
    ["a name in another case", { "new.txt": "n\n" }, { "New.TXT": "mine\n" }, "New.TXT"],
    ["a folder in another case", { "docs/a.txt": "n\n" }, { "Docs/A.txt": "mine\n" }, "Docs/A.txt"],
    ["a file where a folder must come", { "docs/a.txt": "n\n" }, { docs: "mine\n" }, "docs"],
    ["an ignored file where a folder must come", { "a.log/b.txt": "n\n" }, { "a.log": "mine\n" }, "a.log"],
    ["a folder where a file must come", { docs: "n\n" }, { "docs/mine.log": "mine\n" }, "docs/mine.log"],
  ])("%s", (_name, files, mine, named) => {
    const update = newer({ x: "x" }, [], (folder) => {
      write(folder, files);
      git(folder, "add", "--force", "--all");
    });
    write(w.repo, mine);
    const before = w.project();
    expect(problem(update)).toMatch(/in the way of new ones/);
    expect(problem(update)).toContain(named);
    expect(w.project()).toEqual(before);
  });

  it.skipIf(isWindows)("a link to a folder where a folder must come", () => {
    const update = newer({ "docs/a.txt": "n\n" });
    mkdirSync(w.at("outside"));
    symlinkSync(w.at("outside"), join(w.repo, "docs"));
    expect(problem(update)).toMatch(/in the way of new ones from the plan: docs;/);
  });

  it("other files of the user, empty folders, and files the update removes itself are no problem", () => {
    const update = newer({ "src/old.txt/inner.txt": "n\n", "ignored/new.txt.x": "n\n", "Readme.md": "r\n" }, [
      "src/old.txt",
      "readme.txt",
    ]);
    write(w.repo, { "src/mine.txt": "mine\n", "ignored/mine": "mine\n" });
    mkdirSync(join(w.repo, "Readme.md"));
    expect(problem(update)).toBeNull();
    expect(updateProject(w.planRepo, update)).toEqual({ moved: true, leftover: [] });
    expect([read("src/old.txt/inner.txt"), read("src/mine.txt"), read("ignored/mine")]).toEqual([
      "n\n",
      "mine\n",
      "mine\n",
    ]);
    expect(w.git("status", "--porcelain")).toBe("?? src/mine.txt");
  });

  it.each(["--assume-unchanged", "--skip-worktree"])(
    "a changed file that git was told to ignore (%s)",
    (flag) => {
      const update = newer({ "readme.txt": "new\n" });
      w.git("update-index", flag, "readme.txt");
      write(w.repo, { "readme.txt": "mine\n" });
      expect(problem(update)).toMatch(/told not to look at .*readme\.txt/);
      expect(problem(newer({ "src/other.txt": "x\n" }))).toBeNull();
    },
  );

  it.each([
    ["CHERRY_PICK_HEAD", /a cherry-pick/],
    ["REVERT_HEAD", /a revert/],
    ["BISECT_LOG", /a bisect/],
    ["rebase-apply", /a rebase/],
  ])("%s", (name, reason) => {
    writeFileSync(join(w.repo, ".git", name), "");
    expect(problem(newer({ x: "x\n" }))).toMatch(reason);
  });

  it("looking writes nothing, not even file times in the index", () => {
    const update = newer({ "readme.txt": "new\n" });
    write(w.repo, { "readme.txt": "hello\n" }); // the same text again: only the time is new
    const before = w.project();
    expect(problem(update)).toBeNull();
    expect(w.project()).toEqual(before);
  });
});

describe("where main is", () => {
  it("in the project, nowhere, or in another worktree", () => {
    expect(whereIs(w.planRepo, "main")).toEqual({ ok: true, inProject: true });
    w.git("switch", "-q", "--detach");
    expect(whereIs(w.planRepo, "main")).toEqual({ ok: true, inProject: false });
    w.git("worktree", "add", "-q", w.at("own"), "main");
    expect(whereIs(w.planRepo, "main")).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/another worktree/),
    });
    // Also when its folder is away: git still counts it.
    rmSync(w.at("own"), { recursive: true });
    expect(whereIs(w.planRepo, "main").ok).toBe(false);
  });

  it("a rebase of main hides that it is in use, here and in another worktree", () => {
    commitAll(w.repo, { "a.txt": "1\n" });
    w.git("switch", "-q", "-c", "other", "main~1");
    commitAll(w.repo, { "a.txt": "2\n" });
    w.git("switch", "-q", "main");
    expect(() => w.git("rebase", "-q", "other")).toThrow(/conflict/i);
    expect(whereIs(w.planRepo, "main")).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/rebase or bisect of main/),
    });
    w.git("rebase", "--abort");
    w.git("switch", "-q", "--detach");
    const own = w.at("own");
    w.git("worktree", "add", "-q", own, "main");
    expect(() => git(own, "rebase", "-q", "other")).toThrow(/conflict/i);
    expect(whereIs(w.planRepo, "main")).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/rebase or bisect of main/),
    });
  });
});

describe("what runs", () => {
  it("no hook, monitor, signing or stash, whatever the settings say; the user's filters do run", () => {
    const update = newer({
      "readme.txt": "new\n",
      "big.bin": "stored\n",
      ".gitattributes": "*.bin filter=mine\n",
    });
    const marker = (name: string) => `touch ${inShell(w.at(name))}`;
    const hooks = w.at("hooks");
    mkdirSync(hooks);
    for (const name of [
      "post-merge",
      "post-checkout",
      "reference-transaction",
      "post-index-change",
      "pre-merge-commit",
    ]) {
      for (const folder of [hooks, join(w.repo, ".git/hooks")]) {
        mkdirSync(folder, { recursive: true });
        writeFileSync(join(folder, name), `#!/bin/sh\n${marker("ran-hook")}\n`);
        chmodSync(join(folder, name), 0o755);
      }
    }
    const settings = {
      "core.hooksPath": hooks,
      "core.fsmonitor": marker("ran-monitor"),
      "gpg.program": marker("ran-gpg"),
      "merge.verifySignatures": "true",
      "merge.autoStash": "true",
      "merge.ff": "false",
      "branch.main.mergeOptions": "--no-ff --squash",
      "submodule.recurse": "true",
      "filter.mine.smudge": `sed s/stored/checked-out/; ${marker("ran-filter")}`,
      "filter.mine.clean": "sed s/checked-out/stored/",
    };
    for (const [name, value] of Object.entries(settings)) w.git("config", name, value);
    const config = read(".git/config");
    expect(problem(update)).toBeNull();
    expect(updateProject(w.planRepo, update)).toEqual({ moved: true, leftover: [] });
    expect(w.main()).toBe(update.to);
    expect(read("big.bin")).toBe("checked-out\n");
    expect(existsSync(w.at("ran-filter"))).toBe(true);
    for (const name of ["ran-hook", "ran-monitor", "ran-gpg"])
      expect(existsSync(w.at(name)), name).toBe(false);
    expect(read(".git/config")).toBe(config);
    w.git("config", "--unset", "core.fsmonitor");
    expect(w.git("status", "--porcelain")).toBe("");
  });

  it("keeps the user's line endings", () => {
    w.git("config", "core.autocrlf", "true");
    const update = newer({ "readme.txt": "one\ntwo\n" });
    expect(updateProject(w.planRepo, update)).toEqual({ moved: true, leftover: [] });
    expect(read("readme.txt")).toBe("one\r\ntwo\r\n");
    expect(w.git("status", "--porcelain")).toBe("");
  });
});

describe("a failure halfway leaves the old version", () => {
  const files = { "a.txt": "new a\n", "deep/b.txt": "new b\n", "readme.txt": "new\n", "z.bad": "boom\n" };
  // The user's own filter fails for the last file, so the others are written by then.
  function failing(command: string) {
    const update = newer({ ...files, ".gitattributes": "*.bad filter=mine\n" }, ["src/old.txt"], (folder) =>
      git(folder, "update-index", "--chmod=+x", "check.mjs"),
    );
    w.git("config", "filter.mine.smudge", command);
    w.git("config", "filter.mine.clean", "cat");
    w.git("config", "filter.mine.required", "true");
    return update;
  }

  it("a filter that fails", () => {
    const update = failing(`cp a.txt ${inShell(w.at("proof"))} && false`);
    const before = w.project();
    const why = failure(update);
    expect(why).toMatch(/filter.*nothing was changed$/);
    expect(existsSync(w.at("proof"))).toBe(true); // it really was halfway
    expect(w.project()).toEqual(before);
    expect(existsSync(join(w.repo, "deep"))).toBe(false);
    expect(w.git("status", "--porcelain")).toBe("");
  });

  it.skipIf(isWindows)("git killed in the middle: its lock is reported, the files are the old ones", () => {
    const update = failing("kill -9 $PPID");
    const before = w.project();
    const why = failure(update);
    expect(why).toMatch(/delete the file index\.lock/);
    rmSync(join(w.repo, ".git/index.lock"));
    expect(w.main()).toBe(update.from);
    expect(w.project()).toEqual(before);
  });

  it.each(["new ", "new\r", "new\r\ntwo\r\n", ""])("a file cut off while written with \\r\\n: %j", (text) => {
    w.git("config", "core.autocrlf", "true");
    rmSync(join(w.repo, "readme.txt"));
    w.git("checkout", "--", "readme.txt"); // as after a clone with this setting
    const update = newer({ "readme.txt": "new\ntwo\nthree\n" });
    write(w.repo, { "readme.txt": text });
    const mine = text === "new "; // not how the new version begins
    if (mine) expect(putBack(w.planRepo, update, "later")).toMatch(/could not be put back: readme\.txt/);
    else expect(putBack(w.planRepo, update, "later")).toBeNull();
    expect(read("readme.txt")).toBe(mine ? "new " : "hello\r\n");
  });

  it("the name main cannot be moved after all files were written", () => {
    const update = newer(files, ["src/old.txt"]);
    const before = w.project();
    writeFileSync(join(w.repo, ".git/refs/heads/main.lock"), "");
    expect(failure(update)).toMatch(/main\.lock.*nothing was changed$/);
    rmSync(join(w.repo, ".git/refs/heads/main.lock"));
    const after = w.project();
    // The index holds file times, so only what it says is compared.
    for (const map of [before, after]) map.delete(join(".git", "index"));
    expect(after).toEqual(before);
    expect(w.git("status", "--porcelain")).toBe("");
  });

  it("a file the user changed in that moment is kept and named", () => {
    const update = newer({ ...files, "src/old.txt": "newer\n" });
    write(w.repo, {
      "a.txt": "new a\n",
      "readme.txt": "my own words\n",
      "deep/b.txt": "mine\n",
      "src/old.txt": "newer\n",
    });
    const left = putBack(w.planRepo, update, "later");
    expect(left).toMatch(
      /main is still the old version, but these files could not be put back: readme\.txt, deep\/b\.txt;/,
    );
    expect(left).toMatch(/git restore/);
    expect([read("readme.txt"), read("deep/b.txt"), read("src/old.txt")]).toEqual([
      "my own words\n",
      "mine\n",
      "old\n",
    ]);
    expect(existsSync(join(w.repo, "a.txt"))).toBe(false);
  });

  it.skipIf(isWindows)("file modes and a file that became a folder go back too", () => {
    const update = newer({ "src/old.txt/inner.txt": "n\n" }, ["src/old.txt"], (folder) =>
      chmodSync(join(folder, "check.mjs"), 0o755),
    );
    rmSync(join(w.repo, "src/old.txt"));
    write(w.repo, { "src/old.txt/inner.txt": "n\n" });
    chmodSync(join(w.repo, "check.mjs"), 0o755);
    expect(putBack(w.planRepo, update, "later")).toBeNull();
    expect(read("src/old.txt")).toBe("old\n");
    expect(statSync(join(w.repo, "check.mjs")).mode & 0o111).toBe(0);
    expect(w.git("status", "--porcelain")).toBe("");
  });

  it("a folder that became a file goes back too, and nothing is reported", () => {
    commitAll(w.repo, { "docs/a.txt": "a\n" });
    const update = newer({ docs: "now a file\n" }, ["docs"]);
    rmSync(join(w.repo, "docs"), { recursive: true });
    write(w.repo, { docs: "now a file\n" });
    expect(putBack(w.planRepo, update, "later")).toBeNull();
    expect(read("docs/a.txt")).toBe("a\n");
    // Also when git failed before it wrote anything.
    writeFileSync(join(w.repo, ".git/refs/heads/main.lock"), "");
    expect(failure(update)).toMatch(/nothing was changed$/);
    expect(read("docs/a.txt")).toBe("a\n");
  });

  it("the user's own file where an old folder was is kept", () => {
    commitAll(w.repo, { "docs/a.txt": "a\n" });
    const update = newer({ docs: "now a file\n" }, ["docs"]);
    rmSync(join(w.repo, "docs"), { recursive: true });
    write(w.repo, { docs: "my own words\n" });
    const left = putBack(w.planRepo, update, "later");
    expect(left).toMatch(/could not be put back: docs\/a\.txt, docs;/);
    expect(read("docs")).toBe("my own words\n");
  });

  it.skipIf(isWindows)("nothing is removed or written through a link to another folder", () => {
    commitAll(w.repo, { "docs/a.txt": "a\n" });
    const update = newer({ "docs/a.txt": "new\n", "docs/new.txt": "n\n" });
    // The user moved the folder away after the crash and left a link.
    write(w.at("outside"), { "a.txt": "new\n", "new.txt": "n\n" });
    rmSync(join(w.repo, "docs"), { recursive: true });
    symlinkSync(w.at("outside"), join(w.repo, "docs"));
    expect(putBack(w.planRepo, update, "later")).toMatch(/could not be put back: docs\/a\.txt;/);
    expect(read("docs/new.txt")).toBe("n\n");
    expect(read("docs/a.txt")).toBe("new\n");
    expect(lstatSync(join(w.repo, "docs")).isSymbolicLink()).toBe(true);
  });

  it("one file that cannot go back does not keep the others", () => {
    const update = newer({ "a.txt": "a\n", "b.txt": "b\n", "readme.txt": "new\n", "src/old.txt": "new\n" });
    write(w.repo, { "a.txt": "a\n", "b.txt": "b\n", "readme.txt": "new\n" });
    rmSync(join(w.repo, "src/old.txt"));
    mkdirSync(join(w.repo, "src/old.txt")); // git makes no file here while the user's file is in it
    write(w.repo, { "src/old.txt/mine": "mine\n" });
    expect(putBack(w.planRepo, update, "later")).toMatch(/could not be put back: src\/old\.txt;/);
    expect(read("readme.txt")).toBe("hello\n");
    expect(existsSync(join(w.repo, "a.txt")) || existsSync(join(w.repo, "b.txt"))).toBe(false);
    expect(read("src/old.txt/mine")).toBe("mine\n");
  });

  it("one file that git cannot write does not keep the others either", () => {
    commitAll(w.repo, { ".gitattributes": "*.bad filter=mine\n", "a.bad": "a\n" });
    const update = newer({ "a.bad": "new\n", "readme.txt": "new\n" });
    write(w.repo, { "a.bad": "new\n", "readme.txt": "new\n" });
    w.git("config", "filter.mine.smudge", "false");
    w.git("config", "filter.mine.clean", "cat");
    w.git("config", "filter.mine.required", "true");
    expect(putBack(w.planRepo, update, "later")).toMatch(/could not be put back: a\.bad;/);
    expect(read("readme.txt")).toBe("hello\n");
  });

  it("what a sparse checkout leaves out stays out", () => {
    const update = newer({ "readme.txt": "new\n", "src/old.txt": "new\n" });
    w.git("update-index", "--skip-worktree", "src/old.txt");
    rmSync(join(w.repo, "src/old.txt"));
    write(w.repo, { "readme.txt": "new\n" });
    expect(putBack(w.planRepo, update, "later")).toBeNull();
    expect(read("readme.txt")).toBe("hello\n");
    expect(existsSync(join(w.repo, "src/old.txt"))).toBe(false);
  });

  it("later, staged files may be the user's: nothing is touched, and the advice works", () => {
    const update = newer({ "readme.txt": "new\n" });
    w.git("checkout", update.to, "--", "readme.txt");
    const before = w.project();
    const left = putBack(w.planRepo, update, "later");
    expect(left).toMatch(/could not be put back: readme\.txt;/);
    expect(w.project()).toEqual(before);
    const [advice] = /git (restore [^ ]+ [^ ]+ [^ ]+)/.exec(left!)!.slice(1);
    w.git(...advice!.split(" "), "readme.txt");
    expect(w.git("status", "--porcelain")).toBe("");
  });

  it("a deleted file that is still there afterwards is named", () => {
    const update = newer({ "x.bin": "x\n", ".gitattributes": "*.bin filter=mine\n" }, ["src/old.txt"]);
    // Git deletes first. The filter brings the file back, as if it could not be deleted.
    w.git("config", "filter.mine.smudge", "mkdir -p src && echo back > src/old.txt && cat");
    w.git("config", "filter.mine.clean", "cat");
    expect(updateProject(w.planRepo, update)).toEqual({ moved: true, leftover: ["src/old.txt"] });
  });

  it("an ignored file that appears after we looked is not overwritten", () => {
    const update = newer({ x: "x\n" }, [], (folder) => {
      write(folder, { "late.log": "from the plan\n" });
      git(folder, "add", "--force", "late.log");
    });
    expect(problem(update)).toBeNull();
    write(w.repo, { "late.log": "mine\n" });
    expect(failure(update)).toMatch(/late\.log/);
    expect(read("late.log")).toBe("mine\n");
    expect(w.main()).toBe(update.from);
  });

  it("another branch that was checked out meanwhile does not move", () => {
    const update = newer(files);
    w.git("switch", "-q", "-c", "other");
    const before = w.project();
    expect(failure(update)).toMatch(/not checked out in the project any more/);
    expect(w.project()).toEqual(before);
  });
});
