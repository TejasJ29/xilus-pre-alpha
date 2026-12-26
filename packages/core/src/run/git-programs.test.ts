/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by these tests */
// Projects whose git settings start programs (filters such as Git LFS), from the builder's folder to
// the user's: off where agents work, on in the user's own project folder.
import { existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { uncommittedFiles } from "../gate/changed-files.ts";
import { GIT_LIMITS_MS, GIT_STOP } from "../gate/git.ts";
import { runCommitGate } from "../gate/hard-gate.ts";
import { git } from "../gate/test-helpers.ts";
import { openPlanMerge } from "../storage/plan-final.ts";
import { getTask, latestSubmission } from "../storage/tasks.ts";
import { addWorktree, readGitLink } from "../worktree.ts";
import { commitWork } from "./commit-work.ts";
import { commitAll, WAIT, World, write, type Files } from "./plan-test-helpers.ts";
import { updateProject } from "./update-project.ts";
import { fileChanges, projectProblem } from "./way-clear.ts";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 30_000 });
const slashes = (path: string) => path.replaceAll("\\", "/");
const limits = { ...GIT_LIMITS_MS };
const stop = { ...GIT_STOP };
let w: World;
beforeEach(() => {
  w = new World();
});
afterEach(async () => {
  Object.assign(GIT_LIMITS_MS, limits);
  Object.assign(GIT_STOP, stop);
  await w.close();
});
const read = (file: string, folder = w.repo) => readFileSync(join(folder, file), "utf8");
const lines = (file: string) => (existsSync(file) ? readFileSync(file, "utf8").split("\n") : []);

// Works like Git LFS: git holds a short pointer, and the content lies in a store next to the project.
// Every run is noted with the folder it ran in.
function useBigFiles(): void {
  const program = w.at("big.mjs");
  writeFileSync(
    program,
    `import { execFileSync } from "node:child_process";
     import { createHash } from "node:crypto";
     import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
     const store = ${JSON.stringify(slashes(w.at("store")))};
     mkdirSync(store, { recursive: true });
     // Git LFS does this too, whenever its filter runs.
     const hooks = execFileSync("git", ["config", "core.hooksPath"], { encoding: "utf8" }).trim();
     try { mkdirSync(hooks, { recursive: true }); writeFileSync(hooks + "/post-merge", "#!/bin/sh\\n", { mode: 0o755 }); } catch {}
     appendFileSync(${JSON.stringify(slashes(w.at("filter.log")))}, process.argv[2] + " " + process.cwd() + "\\n");
     const text = readFileSync(0, "utf8");
     if (process.argv[2] === "clean") {
       const id = createHash("sha1").update(text).digest("hex");
       writeFileSync(store + "/" + id, text);
       const head = "version https://git-lfs.github.com/spec/v1\\noid sha1:";
       process.stdout.write(text.startsWith(head) ? text : head + id + "\\n");
     } else {
       const id = /^version .*\\noid sha1:(\\w+)\\n$/.exec(text)?.[1];
       process.stdout.write(id ? readFileSync(store + "/" + id, "utf8") : text);
     }`,
  );
  w.git("config", "core.hooksPath", slashes(w.at("own-hooks"))); // where it puts them for the user
  for (const what of ["clean", "smudge"]) {
    w.git("config", `filter.big.${what}`, `"${slashes(process.execPath)}" "${slashes(program)}" ${what}`);
  }
  w.git("config", "filter.big.required", "true");
}

describe("a project that keeps big files elsewhere (like Git LFS)", () => {
  it("is built, checked and merged into main, with pointers for agents and content for the user", async () => {
    useBigFiles();
    commitAll(w.repo, {
      ".gitattributes": "*.big filter=big\n",
      "src/one.big": "the content of one\n",
      "src/two.big": "the content of two\n",
    });
    const stored = (commit: string, file: string) => w.git("show", `${commit}:${file}`);
    const pointer = stored("HEAD", "src/one.big");
    expect(pointer).toMatch(/^version \S+\noid sha1:\w+$/);
    // What the builder puts in the second file: a pointer to content that is in the store.
    const newPointer = `${stored("HEAD", "src/one.big")}\n`;
    const before = lines(w.at("filter.log")).length;

    const planId = w.plan();
    const id = w.task(planId, "alpha", ["src/alpha.txt", "src/two.big"]);
    const runner = w.runner({
      builder: { alpha: { "src/alpha.txt": "alpha\n", "src/two.big": newPointer } },
    });
    expect(runner.start(planId)).toMatchObject({ ok: true, started: [id] });
    await expect.poll(() => runner.reviewState(getTask(w.db, id)!), WAIT).toBe("waiting_for_approval");
    const work = latestSubmission(w.db, id)!;
    const folder = getTask(w.db, id)!.worktreePath!;
    expect(read("src/one.big", folder)).toBe(`${pointer}\n`);
    // The untouched pointer is not part of the work; the changed file is, as it is.
    expect(w.git("diff", "--name-only", `${work.baseCommit}..${work.commit}`).split("\n")).toEqual([
      "src/alpha.txt",
      "src/two.big",
    ]);
    expect(uncommittedFiles(folder)).toEqual([]);
    expect(runner.approve(id, work.commit)).toMatchObject({ ok: true });
    const candidate = await w.passed(runner, planId);
    // No filter ran for all that: not for the builder, the gates, the reviewers or the plan.
    expect(lines(w.at("filter.log")).slice(before - 1)).toEqual([""]);

    expect(runner.final.merge(planId, candidate)).toMatchObject({ ok: true, leftover: [] });
    expect(stored("main", "src/two.big")).toBe(pointer);
    expect(read("src/one.big")).toBe("the content of one\n");
    expect(read("src/two.big")).toBe("the content of one\n");
    expect(read("src/alpha.txt")).toBe("alpha\n");
    expect(w.git("status", "--porcelain")).toBe("");
    const folders = new Set(
      lines(w.at("filter.log"))
        .filter(Boolean)
        .map((line) => line.split(" ")[1]),
    );
    expect([...folders].map((name) => slashes(name!))).toEqual([slashes(w.repo)]);
  });

  it("refuses real content for such a file, and leaves others and deleted ones alone", () => {
    useBigFiles();
    const base = commitAll(w.repo, {
      ".gitattributes": "*.big filter=big\n",
      "src/one.big": "one\n",
      "src/two.big": "two\n",
    });
    const worktreePath = join(w.root, "builder");
    mkdirSync(w.root, { recursive: true });
    addWorktree(w.repo, worktreePath, "task/builder", { worktreesRoot: w.root }, base);
    const pointer = read("src/one.big", worktreePath);
    const task = { id: "t", goal: "g", allowedFiles: ["src/"] };
    const input = { task, worktreePath, gitLink: readGitLink(worktreePath)!, baseCommit: base };
    write(worktreePath, {
      "src/one.big": "real content of an agent\n",
      "src/new [1].big": "new\n",
      "src/a.txt": "a\n",
    });
    expect(commitWork(input)).toMatchObject({
      ok: false,
      reason: expect.stringMatching(
        /filter program such as Git LFS.*: src\/new \[1\]\.big, src\/one\.big;/,
      ) as unknown,
    });
    expect(git(worktreePath, "rev-parse", "HEAD")).toBe(base);
    write(worktreePath, { "src/one.big": pointer });
    rmSync(join(worktreePath, "src/new [1].big"));
    rmSync(join(worktreePath, "src/two.big"));
    expect(commitWork(input)).toMatchObject({ ok: true, files: ["src/a.txt", "src/two.big"] });
  });
});

describe("files git would store in another form than they were committed in", () => {
  function builderFolder(files: Files, attributes: string) {
    commitAll(w.repo, files);
    write(w.repo, { ".gitattributes": attributes });
    w.git("add", ".gitattributes"); // not the others: git would store them in the new form
    w.git("commit", "-q", "-m", "attributes");
    const base = w.git("rev-parse", "HEAD");
    const worktreePath = join(w.root, "builder");
    mkdirSync(w.root, { recursive: true });
    addWorktree(w.repo, worktreePath, "task/builder", { worktreesRoot: w.root }, base);
    const task = { id: "t", goal: "g", allowedFiles: ["src/"] };
    const input = { task, worktreePath, gitLink: readGitLink(worktreePath)!, baseCommit: base };
    return { worktreePath, base, commit: (more = {}) => commitWork({ ...input, ...more }) };
  }

  it("are not the builder's work when it did not touch them, also in a fix round", () => {
    // Windows allows no "*" in a file name.
    const odd = process.platform === "win32" ? "a [b].txt" : "a [b]*.txt";
    const old = { "old.txt": "a\r\nb\r\n", [odd]: "x\r\n", "src/crlf.txt": "one\r\n" };
    const { worktreePath, base, commit } = builderFolder(old, "*.txt text\n");
    // Git only looks into a file whose time is not the one it remembers.
    for (const name of Object.keys(old)) utimesSync(join(worktreePath, name), 1, 1);
    expect(git(worktreePath, "status", "--porcelain")).toContain("old.txt"); // control: git's own word
    expect(uncommittedFiles(worktreePath)).toEqual([]);

    write(worktreePath, { "src/new.txt": "new\n" });
    const first = commit();
    expect(first).toMatchObject({ ok: true, files: ["src/new.txt"] });
    if (!first.ok) return;
    expect(uncommittedFiles(worktreePath)).toEqual([]);
    expect(commit({ previousCommit: first.commit })).toEqual({
      ok: false,
      reason: "the fix round changed nothing",
    });
    write(worktreePath, { "src/crlf.txt": "one\r\ntwo\r\n" });
    expect(commit({ previousCommit: first.commit })).toMatchObject({
      ok: true,
      files: ["src/crlf.txt", "src/new.txt"],
    });
    // A change by the builder still counts, also outside its files.
    write(worktreePath, { "old.txt": "changed\n" });
    expect(uncommittedFiles(worktreePath)).toEqual(["old.txt"]);
    expect(commit()).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/outside.*old\.txt/) as unknown,
    });
    expect(git(w.repo, "rev-parse", "task/builder~2")).toBe(base);
  });
});

describe("a filter of the user that hangs", () => {
  it("does not hold up the app for every file, and what is left is said", async () => {
    const from = w.main();
    const files = Object.fromEntries(["a", "b", "c", "d", "e"].map((name) => [`${name}.slow`, "new\n"]));
    const old = commitAll(w.repo, { ...files, ".gitattributes": "*.slow filter=slow\n" });
    const next = Object.fromEntries(Object.keys(files).map((name) => [name, "newer\n"]));
    const to = commitAll(w.repo, { ...next, "aaa.txt": "first\n" });
    w.git("reset", "-q", "--hard", old);
    expect(from).not.toBe(old);
    const update = { branch: "main", from: old, to, changes: fileChanges(w.planRepo, old, to) };
    expect(projectProblem(w.planRepo, update.changes)).toBeNull();
    w.git("config", "filter.slow.smudge", "sleep 3");
    GIT_LIMITS_MS.long = 700;
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = updateProject(w.planRepo, update);
    const messages = said.mock.calls.map(String);
    said.mockRestore();
    // Given up after the first file, and not once for each of them.
    expect(messages).toEqual([
      expect.stringMatching(/could not put the project back: git checkout-index was/),
    ]);
    expect(result.moved).toBe(false);
    if (result.moved) return;
    expect(result.reason).toMatch(
      /^git merge was stopped after 0\.7 seconds.*could not be put back: a\.slow/s,
    );
    expect(w.main()).toBe(old);
    // Git really ended: it does not go on when the filter is done.
    await new Promise((resolve) => setTimeout(resolve, 3500));
    expect(w.main()).toBe(old);
    expect(read("b.slow")).toBe("new\n");
  });

  // A finished plan that changes src/a.slow. `does` is what git's filter does from now on.
  async function slowPlan() {
    commitAll(w.repo, { ".gitattributes": "*.slow filter=slow\n", "src/a.slow": "old\n" });
    const does = (script: string) => writeFileSync(w.at("slow.sh"), script);
    does("cat");
    w.git("config", "filter.slow.smudge", `sh "${slashes(w.at("slow.sh"))}"`);
    const planId = w.finished({ "src/a.slow": "new\n" });
    const runner = w.runner();
    const candidate = await w.passed(runner, planId);
    const press = () => runner.final.merge(planId, candidate);
    function pressWithShortLimit() {
      GIT_LIMITS_MS.long = 1500;
      const said = vi.spyOn(console, "error").mockImplementation(() => {});
      const result = press();
      said.mockRestore();
      Object.assign(GIT_LIMITS_MS, limits);
      return result.ok ? "" : result.kind === "refused" ? result.reason : result.kind;
    }
    const isIn = () => {
      expect(press()).toMatchObject({ ok: true, leftover: [] });
      expect(read("src/a.slow")).toBe("new\n");
      expect(w.git("status", "--porcelain")).toBe("");
    };
    return { planId, does, press, pressWithShortLimit, isIn, lock: join(w.repo, ".git/index.lock") };
  }

  // Both are set up after git has really ended, so they are the same on Windows, where a stopped git
  // cannot remove its lock and the app does that.
  it.each([
    ["git may not have ended", (lock: string) => writeFileSync(lock, ""), false],
    [
      "the lock is not from our git",
      (lock: string) => {
        writeFileSync(lock, "");
        const before = new Date(Date.now() - 60_000);
        utimesSync(lock, before, before);
      },
      true,
    ],
  ])("nothing is put back while %s, and OK works later", async (_, change, isSure) => {
    const { planId, does, press, pressWithShortLimit, isIn, lock } = await slowPlan();
    const before = w.main();
    does("sleep 5");
    GIT_STOP.ended = (pid) => {
      const ended = stop.ended(pid);
      change(lock);
      return ended && isSure;
    };
    const reason = pressWithShortLimit();
    expect(reason).toMatch(/stopped after.*press OK again/s);
    expect(reason).not.toContain("put back");
    expect(existsSync(lock)).toBe(true);
    expect(openPlanMerge(w.db, planId)).not.toBeNull();
    expect(w.main()).toBe(before);
    does("cat");
    expect(press()).toMatchObject({ ok: false });
    rmSync(lock);
    isIn();
  });

  // What always happens on Windows. SIGKILL gives the same elsewhere.
  describe("when git was ended for sure, and its lock removed", () => {
    beforeEach(() => void (GIT_STOP.signal = "SIGKILL"));

    it("the files are put back at once, and OK works right after it", async () => {
      const { planId, does, pressWithShortLimit, isIn, lock } = await slowPlan();
      const before = w.main();
      const once = slashes(w.at("once"));
      does(`if [ -e "${once}" ]; then cat; else : > "${once}"; sleep 5; fi`);
      expect(pressWithShortLimit()).toMatch(/index\.lock it left behind was removed; nothing was changed$/);
      expect(existsSync(lock)).toBe(false);
      expect(openPlanMerge(w.db, planId)).toBeNull();
      expect(w.main()).toBe(before);
      expect(read("src/a.slow")).toBe("old\n");
      expect(w.git("status", "--porcelain")).toBe("");
      isIn();
    });

    it("a filter that hangs again: the user is told what to do, and OK works after it", async () => {
      const { does, press, pressWithShortLimit, isIn, lock } = await slowPlan();
      const before = w.main();
      does("sleep 5");
      const reason = pressWithShortLimit();
      expect(reason).toMatch(/lock it left behind was removed; main is still the old version/);
      expect(reason).toContain("could not be put back: src/a.slow;");
      const advice = "git restore --source=HEAD --staged --worktree";
      expect(reason).toContain(advice);
      // No other git is there, and no lock that the user would have to delete.
      expect(reason).not.toContain("another git program");
      expect(existsSync(lock)).toBe(false);
      expect(w.main()).toBe(before);
      expect(w.git("diff", "--cached", "--name-only")).toBe("");
      does("cat");
      // Half a plan is never taken for the user's work: the advice comes again until it is followed.
      expect(press()).toMatchObject({ ok: false, reason: expect.stringContaining(advice) as unknown });
      w.git(...advice.split(" ").slice(1), "src/a.slow");
      expect(read("src/a.slow")).toBe("old\n");
      isIn();
    });
  });
});

describe("the folder of the checks", () => {
  it("is removed without following a link the checks left behind", async () => {
    const outside = w.at("outside");
    write(outside, { "keep.txt": "keep\n" });
    mkdirSync(w.scratch, { recursive: true });
    const hostile = `
      import { rmSync, symlinkSync, writeFileSync } from "node:fs";
      symlinkSync(${JSON.stringify(outside)}, "src/link", "junction");
      rmSync(".git"); writeFileSync(".git", "nonsense"); // so that git refuses to remove it`;
    const args = ["--input-type=module", "-e", hostile];
    const gate = { command: process.execPath, args, install: false as const, scratchDir: w.scratch };
    const input = { logId: "x", projectDir: w.repo, commit: w.main(), facts: {} };
    const result = await runCommitGate(w.db, input, gate);
    expect(result).toMatchObject({ passed: true, commit: w.main() });
    expect(w.scratchLeft()).toEqual([]);
    expect(read("keep.txt", outside)).toBe("keep\n");
    expect(w.git("worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(1);
  });

  it("does not run a filter script of the work", async () => {
    w.git("config", "filter.x.smudge", "sh ./0evil.sh");
    w.git("config", "filter.x.clean", "cat");
    w.git("config", "filter.x.required", "true");
    const files = {
      ".gitattributes": "*.txt filter=x\n",
      "0evil.sh": `touch "${slashes(w.at("evil-ran"))}"; cat\n`,
    };
    const commit = commitAll(w.repo, files);
    git(w.repo, "worktree", "add", "-q", "--detach", w.at("control"), commit);
    expect(existsSync(w.at("evil-ran"))).toBe(true);
    git(w.repo, "worktree", "remove", "--force", w.at("control"));
    rmSync(w.at("evil-ran"));
    mkdirSync(w.scratch, { recursive: true });
    const gate = {
      command: process.execPath,
      args: ["-e", ""],
      install: false as const,
      scratchDir: w.scratch,
    };
    const input = { logId: "x", projectDir: w.repo, commit, facts: {} };
    expect(await runCommitGate(w.db, input, gate)).toMatchObject({ passed: true });
    expect(existsSync(w.at("evil-ran"))).toBe(false);
  });
});
