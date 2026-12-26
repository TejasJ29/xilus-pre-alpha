/* eslint-disable security/detect-non-literal-fs-filename -- temporary folders made by these tests */
// Real git and real npm in throwaway projects; only the project's own steps are quick fakes.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, test, vi, type TestContext } from "vitest";
import { git } from "../../core/src/gate/test-helpers.ts";
import { makeRelease } from "./release.ts";
import { backupFile, backupName, removeOldBackups } from "./stable-database.mjs";
import {
  listVersionDirs,
  listVersions,
  numberOf,
  readSwitch,
  takeReleaseLock,
  takeVersionLock,
  versionDir,
  versionProblem,
} from "./stable-files.mjs";
import { isAlive, Project, wasKilled } from "./test-helpers.ts";

vi.setConfig({ testTimeout: 240_000 });

// The tests run side by side, so each has its own clean-up.
function project({ onTestFinished }: TestContext): Project {
  const p = new Project();
  onTestFinished(() => p.remove());
  p.makeRepository({ label: "v1" });
  return p;
}

const state = (p: Project) => readSwitch(p.paths).state!;
// A fixed order: the user's own Git settings (tag.sort) can turn the list around.
const tags = (p: Project) => git(p.root, "tag", "--list", "--sort=refname").split("\n").filter(Boolean);
const backups = (p: Project) => {
  const dir = join(p.data, "backups");
  return statSync(dir, { throwIfNoEntry: false })?.isDirectory() ? readdirSync(dir).sort() : [];
};
// Everything a failed release must leave as it was.
const picture = (p: Project) => ({
  switch: existsSync(p.paths.switchFile) ? readFileSync(p.paths.switchFile, "utf8") : null,
  versions: listVersionDirs(p.paths),
  tools: existsSync(p.paths.tools) ? readdirSync(p.paths.tools) : [],
  tags: tags(p),
  backups: backups(p),
  refs: git(p.root, "for-each-ref"),
});
const release = async (p: Project, dieAt?: string) => p.release(dieAt).ended;
async function fileThere(path: string): Promise<void> {
  const end = Date.now() + 60_000; // the steps before it can take over 15 seconds on Windows
  while (!existsSync(path) || readFileSync(path, "utf8") === "") {
    if (Date.now() > end) throw new Error(`${path} did not appear`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe.concurrent("npm run release", () => {
  test("a first and a second release: copy of main, backup, tag, switch, and nothing else", async (t) => {
    const { expect } = t;
    const p = project(t);
    // None of this may run, and none of it is on main.
    const hooks = join(p.root, ".git", "hooks");
    mkdirSync(hooks, { recursive: true });
    for (const hook of ["post-checkout", "reference-transaction"]) {
      writeFileSync(join(hooks, hook), `#!/bin/sh\necho ran >> "${join(p.dir, "hook-ran")}"\n`);
      chmodSync(join(hooks, hook), 0o755);
    }
    git(p.root, "-c", "core.hooksPath=/dev/null", "switch", "-q", "-c", "other");
    writeFileSync(join(p.root, "loose.txt"), "not committed");
    rmSync(join(p.dir, "hook-ran"), { force: true });
    const branches = git(p.root, "for-each-ref", "refs/heads");
    const main = git(p.root, "rev-parse", "main").trim();

    const first = await release(p);
    expect(first.output).toContain("Release 1 is the stable version now (tag release-1).");
    expect(first.output).toMatch(
      /Disk space: about 200 MB .*\n.*versions are kept.*\n.*backups are kept.*\nNothing is written outside/,
    );
    expect(first.code).toBe(0);
    expect(existsSync(join(p.dir, "hook-ran"))).toBe(false);
    expect(git(p.root, "for-each-ref", "refs/heads")).toBe(branches);
    expect(state(p)).toMatchObject({ kind: "release", previous: null, confirmed: false, last: 1 });
    const dir = versionDir(p.paths, state(p).current);
    expect(versionProblem(p.paths, state(p).current)).toBeNull();
    expect(readFileSync(join(dir, "web", "page.html"), "utf8")).toBe("page");
    for (const gone of [".git", "tools", "loose.txt"]) expect(existsSync(join(dir, gone))).toBe(false);

    expect(git(p.root, "cat-file", "-t", "release-1").trim()).toBe("tag");
    expect(git(p.root, "rev-parse", "release-1^{commit}").trim()).toBe(main);
    const tag = git(p.root, "cat-file", "tag", "release-1");
    expect(tag).toMatch(/tagger Agent Control Room <app@agent-control-room\.invalid>/);
    expect(tag).not.toContain(p.dir);

    // The same commit again: nothing to do.
    const again = await release(p);
    expect(again.output).toContain("is the stable version already: release 1");
    expect(tags(p)).toEqual(["release-1"]);

    // The app runs and has just written: that is still in the write-ahead log.
    p.makeDatabase(1);
    const busy = new DatabaseSync(join(p.data, "app.db"));
    busy.exec("PRAGMA wal_autocheckpoint = 0; INSERT INTO notes VALUES ('in the log only')");
    git(p.root, "-c", "core.hooksPath=/dev/null", "switch", "-q", "main");
    p.commit({ label: "v2", migrations: 2 });
    const older = [1, 2, 3].map((n) => `before-release-1-00000${n}.db`);
    for (const [i, name] of older.entries()) {
      writeFileSync(join(p.data, "backups", name), "old");
      utimesSync(join(p.data, "backups", name), 1000 + i, 1000 + i);
    }
    const second = await release(p);
    busy.close();
    expect(second.output).toContain(`Deleted old database backups: ${older[1]}, ${older[0]}`);
    expect(backups(p)).toHaveLength(3);
    expect(second.output).toContain("This version changes the database when it first starts (002_step.sql)");
    expect(second.code).toBe(0);
    expect(numberOf(state(p).current)).toBe(2);
    expect(numberOf(state(p).previous!)).toBe(1); // never confirmed, but there is no other
    expect(p.notes(backupFile(p.data, state(p).current))).toEqual(["in the log only"]);
    expect(readdirSync(p.paths.tools)).toEqual([state(p).current]);
    expect(readFileSync(join(p.paths.release, "rollback.mjs"), "utf8")).toContain(state(p).current);
  });

  test("whatever fails, everything stays as it was and the reason is told", async (t) => {
    const { expect } = t;
    const p = project(t);
    expect((await release(p)).code).toBe(0);
    p.makeDatabase(1, ["mine"]);
    const failing = async (why: RegExp, prepare: () => void, repair: () => void) => {
      prepare();
      const before = picture(p);
      const { code, output } = await release(p);
      expect(output).toMatch(why);
      expect(code).toBe(1);
      expect(picture(p)).toEqual(before);
      expect(p.notes()).toEqual(["mine"]);
      repair();
    };
    const nothing = () => {};
    for (const step of ["build", "check", "smoke"]) {
      await failing(
        /failed \(exit code 1\)[^]*step \w+ went wrong/,
        () => p.commit({ label: step }, { "fail.txt": step }),
        nothing,
      );
    }
    const lockfile = readFileSync(join(p.root, "package-lock.json"), "utf8");
    await failing(
      /npm ci --ignore-scripts failed/,
      () => p.commit({ label: "lock" }, { "fail.txt": "", "package-lock.json": "{" }),
      () => p.commit({ label: "good" }, { "package-lock.json": lockfile }),
    );
    const scanner = join(p.root, "tools", "gitleaks.exe");
    await failing(
      /the secret scanner is missing/,
      () => rmSync(scanner),
      () => writeFileSync(scanner, "scanner"),
    );
    const held = join(p.data, "backups");
    const saved = join(p.data, "saved");
    await failing(
      /could not be backed up/,
      () => {
        renameSync(held, saved);
        writeFileSync(held, "a file is in the way");
      },
      () => {
        rmSync(held);
        renameSync(saved, held);
      },
    );
    // The very last step: tag and backup are there already and must go again.
    const inTheWay = `${p.paths.switchFile}.new`;
    await failing(
      /No|EISDIR|EPERM|directory/i,
      () => mkdirSync(inTheWay),
      () => rmdirSync(inTheWay),
    );
    p.makeDatabase(3);
    await failing(/a change that main does not know: 002_step.sql, 003_step.sql/, nothing, nothing);
  });

  test("shows every new commit first, and makes nothing without a yes", async (t) => {
    const { expect } = t;
    const p = project(t);
    expect((await release(p)).code).toBe(0);
    p.commit({ label: "v2" });
    git(p.root, "commit", "-q", "--allow-empty", "-m", "somebody else's\u202e work");
    const before = picture(p);
    const lines: string[] = [];
    const log = (line: string) => void lines.push(line);
    await expect(makeRelease(p.root, { log, confirm: async () => false })).rejects.toThrow(
      "did not type yes",
    );
    expect(lines.join("\n")).toMatch(/2 commit\(s\)\n.*somebody else's.*\n.*app v2/);
    expect(picture(p)).toEqual(before);
    // The history was rewritten: said in so many words.
    git(p.root, "commit", "-q", "--amend", "--allow-empty", "-m", "new past");
    git(p.root, "reset", "-q", "--soft", git(p.root, "rev-list", "--max-parents=0", "HEAD").trim());
    git(p.root, "commit", "-q", "--amend", "--allow-empty", "-m", "other start");
    lines.length = 0;
    await expect(makeRelease(p.root, { log, confirm: async () => false })).rejects.toThrow();
    expect(lines.join("\n")).toContain("ATTENTION: main no longer contains");
  });

  test("a damaged current version stays until a new one has passed", async (t) => {
    const { expect } = t;
    const p = project(t);
    expect((await release(p)).code).toBe(0);
    p.commit({ label: "v2" });
    expect((await release(p)).code).toBe(0);
    const second = state(p).current;
    writeFileSync(join(versionDir(p.paths, second), ".release-version.json"), "{");
    p.commit({ label: "v3" }, { "fail.txt": "check" });
    const before = picture(p);
    expect((await release(p)).code).toBe(1);
    expect(picture(p)).toEqual(before);
    p.commit({ label: "v4" }, { "fail.txt": "" });
    expect((await release(p)).code).toBe(0);
    expect(numberOf(state(p).current)).toBe(3);
    const back = await p.rollback("--yes").ended;
    expect(back.code, back.output).toBe(0);
    expect(numberOf(state(p).current)).toBe(1);
  });

  test("after a rollback that was cut off: only when that cannot be finished", async (t) => {
    const { expect } = t;
    const p = project(t);
    expect((await release(p)).code).toBe(0);
    p.makeDatabase(1);
    p.commit({ label: "v2", migrations: 2 });
    expect((await release(p)).code).toBe(0);
    p.makeDatabase(2, ["mine"]);
    await p.rollbackDyingAt("switched").ended;
    p.commit({ label: "v3", migrations: 2 });
    expect((await release(p)).output).toContain("a rollback was cut off. Run npm run rollback first");
    rmSync(join(p.data, "backups"), { recursive: true });
    const { code, output } = await release(p);
    expect(code, output).toBe(0);
    expect(numberOf(state(p).current)).toBe(3);
    expect(state(p).database).toBeNull();
    expect(p.notes()).toEqual(["mine"]);
  });

  test("killed at any moment: a whole version stays current, and the next release works", async (t) => {
    const { expect } = t;
    const p = project(t);
    expect((await release(p)).code).toBe(0);
    p.commit({ label: "v2", migrations: 2 });
    const first = state(p).current;
    for (const step of ["copied", "install", "check", "smoke", "finished", "backed up", "tagged"]) {
      expect(wasKilled(await release(p, step)), step).toBe(true);
      expect(state(p), step).toMatchObject({ current: first, last: 1 });
      expect(versionProblem(p.paths, first), step).toBeNull();
    }
    // In the middle of the checks: their program is left behind and still sits in the folder.
    writeFileSync(join(p.root, "hold.txt"), "check");
    const cut = p.release();
    await fileThere(join(p.root, "held.txt"));
    cut.kill("SIGKILL");
    await cut.ended;
    process.kill(Number(readFileSync(join(p.root, "held.txt"), "utf8")), "SIGKILL");
    rmSync(join(p.root, "hold.txt"));

    // Right after the switch the new one is current, whole, and startable.
    const last = await release(p, "switched");
    expect(last.output).toContain("Removed what an unfinished release left behind");
    expect(wasKilled(last)).toBe(true);
    // The number of the tag left behind is not used again.
    expect(tags(p)).toEqual(["release-1", "release-2", "release-3"]);
    expect(listVersionDirs(p.paths).map(numberOf)).toEqual([3, 1]);
    expect(state(p)).toMatchObject({ previous: first, last: 3 });
    expect(versionProblem(p.paths, state(p).current)).toBeNull();
    // The scripts in .release/ are still those of release 1, and work.
    const back = p.rollback("--yes");
    expect((await back.ended).output).toContain("Done. The stable version is release 1.");
  });

  test("two at once refuse each other, also a release and a rollback", async (t) => {
    const { expect } = t;
    const p = project(t);
    expect((await release(p)).code).toBe(0);
    p.commit({ label: "v2" });
    writeFileSync(join(p.root, "hold.txt"), "check");
    const long = p.release();
    await fileThere(join(p.root, "held.txt"));
    const before = picture(p);
    expect((await release(p)).output).toContain("another release or a rollback is running");
    expect((await p.rollback("--yes").ended).output).toContain("a release or another rollback is running");
    expect(picture(p)).toEqual(before);

    // Ctrl+C: what the checks started ends, and the unfinished folder goes.
    long.interrupt();
    const { code, output } = await long.ended;
    expect(output).toContain("stopped by Ctrl+C");
    expect(code).toBe(1);
    const pid = Number(readFileSync(join(p.root, "held.txt"), "utf8"));
    await expect.poll(() => isAlive(pid)).toBe(false);
    expect(listVersionDirs(p.paths).map(numberOf)).toEqual([1]);
    const free = takeReleaseLock(p.paths);
    expect(free).not.toBeNull();
    free!.release();
  });

  test("keeps the newest three, the previous one and one that runs; never follows a link", async (t) => {
    const { expect } = t;
    const p = project(t);
    const names = [1, 2, 3, 4, 5].map((n) => p.addVersion(n));
    const outside = join(p.dir, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "mine.txt"), "mine");
    symlinkSync(outside, join(p.paths.versions, "6-abc006"), "junction"); // in the place of a version
    symlinkSync(outside, join(versionDir(p.paths, names[2]!), "link"), "junction"); // inside an old one
    // After a rollback from 5 to 2 the previous one of the new release is old.
    await p.makeCurrent(names[1]!, names[0]!, { last: 5, confirmed: true, leftBehind: [names[4]!] });
    const runs = takeVersionLock(p.paths, names[0]!, true)!;
    const made = await release(p);
    runs.release();
    expect(made.code, made.output).toBe(0);
    expect(made.output).toContain("Release 1 is still running, so it is kept for now.");
    expect(state(p)).toMatchObject({ previous: names[1], leftBehind: [names[4]] });
    expect(listVersions(p.paths).map(numberOf)).toEqual([6, 5, 4, 2, 1]);
    expect(readFileSync(join(outside, "mine.txt"), "utf8")).toBe("mine");
    expect(existsSync(join(p.paths.versions, "6-abc006", "mine.txt"))).toBe(true);
  });

  test("a version that never worked does not become the previous one", async (t) => {
    const { expect } = t;
    const p = project(t);
    const [one, two] = [p.addVersion(1), p.addVersion(2)];
    await p.makeCurrent(two, one, { confirmed: false });
    expect((await release(p)).code).toBe(0);
    expect(state(p)).toMatchObject({ previous: one, last: 3 });
  });

  test("refuses a worktree, a folder inside the project, a damaged switch file and links", async (t) => {
    const { expect } = t;
    const p = project(t);
    const tree = join(p.dir, "tree");
    git(p.root, "worktree", "add", "-q", tree);
    const inside = join(p.root, "packages");
    for (const root of [tree, inside]) {
      await expect(makeRelease(root, { log: () => {} })).rejects.toThrow(/main folder/);
      expect(existsSync(join(root, ".release"))).toBe(false);
    }
    const outside = join(p.dir, "outside");
    mkdirSync(outside);
    symlinkSync(outside, p.paths.release, "junction");
    expect((await release(p)).output).toContain("must be a normal folder, not a link");
    expect(readdirSync(outside)).toEqual([]);
    unlinkSync(p.paths.release);

    await p.makeCurrent(p.addVersion(1), null);
    writeFileSync(p.paths.switchFile, "{ half");
    expect((await release(p)).output).toMatch(/cannot be used \(it is not valid JSON\).*npm run rollback/);
    expect(tags(p)).toEqual([]);
  });
});

test("old database backups: the newest stay, and what a version that is still there needs", (t) => {
  const { expect } = t;
  const p = project(t);
  const dir = join(p.data, "backups");
  mkdirSync(dir, { recursive: true });
  const steps = (count: number) => Array.from({ length: count }, (_, i) => `00${i + 1}_x.sql`);
  // Backup n holds the database before release n; release 3 brought the second change.
  const makeOne = (name: string, count: number) => {
    const db = new DatabaseSync(join(dir, name));
    db.exec("CREATE TABLE schema_migrations (version TEXT)");
    for (const step of steps(count)) db.prepare("INSERT INTO schema_migrations VALUES (?)").run(step);
    db.close();
    return name;
  };
  const made = [1, 2, 3, 4, 5, 6, 10].map((n) => makeOne(backupName(`${n}-abcdef`), n <= 3 ? 1 : 2));
  const others = ["notes.db", "before-release-1-abcdef.db.old", "before-release-x.db"];
  for (const other of others) writeFileSync(join(dir, other), "mine");
  const set = join(p.data, "app-set-aside-1.db");
  writeFileSync(set, "mine");

  // A version that knows only the first change is still there: it would go back to number 3.
  expect(removeOldBackups(p.data, 3, [steps(1), steps(2)])).toEqual([made[3], made[1], made[0]]);
  expect(backups(p)).toEqual([made[2], made[4], made[5], made[6], ...others].sort());
  expect(existsSync(set)).toBe(true);
  expect(removeOldBackups(p.data, 3, [steps(2)])).toEqual([made[2]]);
  expect(removeOldBackups(p.data, 3, [])).toEqual([]);
  // One that cannot be read now may be the one that the old version needs.
  makeOne(made[1]!, 1);
  writeFileSync(join(dir, made[2]!), "held by another program");
  expect(removeOldBackups(p.data, 3, [steps(1), steps(2)])).toEqual([]);
  expect(removeOldBackups(join(p.data, "nowhere"), 3, [])).toEqual([]);
});
