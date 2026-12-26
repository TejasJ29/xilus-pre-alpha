/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by these tests */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { git } from "../gate/test-helpers.ts";
import { changeTaskStatus } from "../storage/tasks.ts";
import { computerStart, removeOldFolders } from "./clean-up.ts";
import { commitAll, World, write } from "./plan-test-helpers.ts";

vi.setConfig({ testTimeout: 30_000 });
const later = () => new Date(Date.now() + 60_000); // the computer was started after everything here
const earlier = () => new Date(Date.now() - 60_000);

let w: World;
let places: { scratchDir: string; worktreesRoot: string; emptyHooksDir: string };
beforeEach(() => {
  w = new World();
  places = { scratchDir: w.scratch, worktreesRoot: w.root, emptyHooksDir: w.planRepo.emptyHooksDir };
  mkdirSync(w.scratch, { recursive: true });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await w.close();
});

const clean = (startedAt: Date, extras = {}) => removeOldFolders(w.db, places, { startedAt, ...extras });

function copy(name: string): string {
  w.git("worktree", "add", "-q", "--detach", join(w.scratch, name));
  return name;
}

describe("folders with the settings of an agent's run", () => {
  it("one that a killed app left is removed after a restart of the computer, and nothing else", async () => {
    const root = join(w.root, "..", "agent-settings");
    const [id, second] = [randomUUID(), `${randomUUID()}-2`];
    write(w.at("mine"), { "keep.txt": "mine" });
    write(root, { [`${id}/sessions.db`]: "a conversation", [`${second}/x`]: "x", "mine/x": "x" });
    symlinkSync(w.at("mine"), join(root, id, "link"), "junction");
    symlinkSync(w.at("mine"), join(root, randomUUID()), "junction");
    expect(await clean(earlier())).toBe(0);
    expect(readdirSync(root)).toHaveLength(4);
    expect(await clean(later())).toBe(2);
    expect(readdirSync(root)).toHaveLength(2);
    expect(existsSync(join(root, "mine"))).toBe(true);
    expect(readFileSync(w.at("mine/keep.txt"), "utf8")).toBe("mine");
  });
});

describe("folders of checks and reviews", () => {
  it("those from before the computer started are removed, also from git, and nothing outside them", async () => {
    w.plan();
    const gate = copy(randomUUID());
    const review = copy(`review-${randomUUID()}`);
    write(w.at("mine"), { "keep.txt": "mine" });
    symlinkSync(w.at("mine"), join(w.scratch, gate, "link"), "junction");
    const lead = copy(`lead-${randomUUID()}`);
    const others = [copy("mine"), copy(`x${randomUUID()}`)];
    write(w.scratch, { [randomUUID()]: "a file" });

    expect(await clean(later())).toBe(3);
    expect(readdirSync(w.scratch)).toHaveLength(others.length + 1);
    const list = w.git("worktree", "list");
    for (const name of [gate, review, lead]) expect(list).not.toContain(name);
    for (const name of others) expect(list).toContain(name);
    expect(readFileSync(w.at("mine/keep.txt"), "utf8")).toBe("mine");
    expect(await clean(later())).toBe(0);
  });

  it("newer ones stay: something may still use them", async () => {
    w.plan();
    const name = copy(randomUUID());
    expect(await clean(earlier())).toBe(0);
    expect(await removeOldFolders(w.db, places)).toBe(0);
    expect(computerStart().getTime()).toBeLessThan(Date.now() - 23 * 60 * 60_000);
    expect(existsSync(join(w.scratch, name, "readme.txt"))).toBe(true);
  });

  it("finds the project a folder belongs to, also when another one is gone", async () => {
    w.plan();
    w.db.prepare("UPDATE plans SET project_dir = ?").run(w.at("gone"));
    const second = w.plan();
    mkdirSync(w.at("other"));
    git(w.at("other"), "init", "-q");
    w.db.prepare("UPDATE plans SET project_dir = ? WHERE id = ?").run(w.at("other"), second);
    w.plan();
    const name = copy(randomUUID());
    write(join(w.scratch, name), { "new.txt": "left by the checks" });
    expect(await clean(later())).toBe(1);
    expect(w.git("worktree", "list")).not.toContain(name);
  });

  it("never throws: the app must start", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(
      await removeOldFolders(w.db, { ...places, scratchDir: w.at("none") }, { startedAt: later() }),
    ).toBe(0);
    expect(said).not.toHaveBeenCalled();
    w.plan();
    copy(randomUUID());
    w.db.exec("ALTER TABLE tasks RENAME TO away");
    expect(await clean(later())).toBe(1);
    copy(randomUUID());
    w.db.exec("ALTER TABLE plans RENAME TO away_too");
    expect(await clean(later())).toBe(0);
    expect(said).toHaveBeenCalledTimes(3);
  });

  it("stops when the app closes and after the time limit; the next start goes on", async () => {
    w.plan();
    for (let i = 0; i < 3; i++) copy(randomUUID());
    let looks = 0;
    expect(await clean(later(), { isStopped: () => ++looks > 1 })).toBe(1);
    expect(await clean(later(), { timeLimitMs: 0 })).toBe(0);
    expect(await clean(later())).toBe(2);
  });

  it("without an answer from an existing project, a folder of unknown origin stays", async () => {
    w.plan();
    w.db.prepare("UPDATE plans SET project_dir = ?").run(w.at("broken"));
    mkdirSync(w.at("broken"));
    w.plan();
    const mine = copy(randomUUID());
    const unknown = randomUUID();
    mkdirSync(join(w.scratch, unknown));
    expect(await clean(later())).toBe(1);
    expect(readdirSync(w.scratch)).toEqual([unknown]);
    expect(w.git("worktree", "list")).not.toContain(mine);
  });
});

describe("folders of tasks that are over", () => {
  it("are removed, and those of all other tasks stay with their work", async () => {
    const planId = w.plan();
    const folder = (goal: string) => {
      const id = w.task(planId, goal);
      const path = join(w.root, id);
      git(w.repo, "worktree", "add", "-q", "-b", `task/${id}`, path);
      return { id, path };
    };
    const alpha = folder("alpha");
    const bravo = folder("bravo");
    const work = commitAll(alpha.path, { "src/alpha.txt": "alpha\n" });
    changeTaskStatus(w.db, alpha.id, "cancelled");

    expect(await clean(earlier())).toBe(0);
    expect(existsSync(alpha.path)).toBe(true);
    expect(await clean(later())).toBe(1);
    expect(existsSync(alpha.path)).toBe(false);
    expect(existsSync(bravo.path)).toBe(true);
    expect(w.git("rev-parse", `task/${alpha.id}`)).toBe(work); // the branch stays
  });
});
