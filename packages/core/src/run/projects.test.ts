/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by this test */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { git } from "../gate/test-helpers.ts";
import { openDatabase, type Database } from "../storage/db.ts";
import { listEvents } from "../storage/events.ts";
import { createPlan } from "../storage/plans.ts";
import { createProjects, type Projects, type ProjectsOptions } from "./projects.ts";

// Plays gh: lists two repositories, and "clones" by making a folder with a git repository in it.
const FAKE_GH = `
import { mkdirSync } from "node:fs";
const [what, , url, target] = process.argv.slice(2);
if (what === "api") console.log("me/shop false\\nme/Tools true\\nme/bad;name false\\nme/broken false");
else if (url.endsWith("/broken.git")) { mkdirSync(target); process.exit(1); }
else mkdirSync(target + "/.git", { recursive: true });
`;

let home: string;
let db: Database;
let made: Projects[];
const makeRepo = (path: string, script?: string) => {
  const dir = join(home, path);
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: script ? { check: script } : {} }));
  git(dir, "add", "--all");
  git(dir, "commit", "-q", "-m", "start");
  return dir;
};
const open = (change: Partial<ProjectsOptions> = {}) => {
  const gh = { program: process.execPath, prefixArgs: [join(home, "gh.mjs")] };
  const projects = createProjects(db, {
    ...{ startDir: join(home, "app/sandbox/hello"), appDir: join(home, "app"), home, gh },
    ...change,
  });
  made.push(projects);
  return projects;
};
const names = (projects: Projects) => projects.view().repos.map(({ name }) => name);
const idOf = (projects: Projects, name: string) => projects.view().repos.find((r) => r.name === name)!.id;

beforeEach(() => {
  home = realpathSync.native(mkdtempSync(join(tmpdir(), "projects-")));
  db = openDatabase(":memory:");
  made = [];
  writeFileSync(join(home, "gh.mjs"), FAKE_GH);
  makeRepo("app/sandbox/hello", "node check.js");
  makeRepo("Projects/tools", "node check.js");
  makeRepo("Projects/work/site");
  makeRepo(".hidden/secret");
  mkdirSync(join(home, "Projects/plain"));
});
afterEach(async () => {
  await Promise.all(made.map((projects) => projects.stopRunning()));
  db.close();
  rmSync(home, { recursive: true, force: true });
});

test("lists the repositories under the usual folders, without hidden ones and plain folders", () => {
  const projects = open();
  expect(names(projects)).toEqual(["hello", "site", "tools"]);
  expect(projects.current().name).toBe("hello");
  expect(projects.view().repos.map(({ place }) => place)).toEqual([
    "~/app/sandbox",
    "~/Projects/work",
    "~/Projects",
  ]);
});

test("a choice counts at once and after a restart, and its path is not in the log", () => {
  const projects = open();
  expect(projects.choose(idOf(projects, "tools"))).toEqual({ ok: true });
  expect(projects.current().dir).toBe(join(home, "Projects/tools"));
  expect(open().current().name).toBe("tools");
  // Unless the user names a project for that start.
  expect(open({ isFixed: true }).current().name).toBe("hello");
  expect(JSON.stringify(listEvents(db, { limit: 10 }))).not.toContain(home);
});

test("only what was found can be chosen, and never the running app", () => {
  makeRepo("app");
  const projects = open({ startDir: join(home, "app/sandbox/hello") });
  expect(projects.view().repos.find(({ name }) => name === "app")?.isLocked).toBe(true);
  expect(projects.choose(idOf(projects, "app")).ok).toBe(false);
  expect(projects.choose("0000000000000000").ok).toBe(false);
  expect(projects.current().name).toBe("hello");
});

test("says when a project cannot be built in", () => {
  const projects = open();
  expect(projects.view().problem).toBeNull();
  projects.choose(idOf(projects, "site"));
  // Without a check the app adds one when work starts, so that is no problem.
  expect(projects.view().problem).toBeNull();
  writeFileSync(join(home, "Projects/work/site/package.json"), "{ broken");
  git(join(home, "Projects/work/site"), "commit", "-q", "-a", "-m", "broken");
  expect(projects.view().problem).toMatch(/cannot be read as JSON/);
});

test("a project it has worked on before stays in the list, wherever it is", () => {
  const dir = makeRepo("elsewhere/deep/down/old");
  createPlan(db, { goal: "g", projectDir: dir, model: "opus" });
  expect(names(open())).toContain("old");
});

test("GitHub: leaves out what is on this computer, and downloads another one beside the others", async () => {
  git(join(home, "Projects/tools"), "remote", "add", "origin", "https://key@github.com/me/tools.git");
  const projects = open();
  expect(projects.download("me/shop").ok).toBe(false); // not shown yet
  expect(await projects.github()).toEqual({
    state: "ready",
    repos: [
      { name: "me/shop", isPrivate: false },
      { name: "me/broken", isPrivate: false },
    ],
  });
  expect(projects.download("me/other").ok).toBe(false);
  expect(projects.download("me/shop")).toEqual({ ok: true });
  expect(projects.view().downloading).toBe("me/shop");
  expect(projects.download("me/broken").ok).toBe(false); // one at a time
  await expect.poll(() => projects.view().downloading).toBeNull();
  expect(projects.current().dir).toBe(join(home, "Projects/shop"));

  expect(projects.download("me/broken")).toEqual({ ok: true });
  await expect.poll(() => projects.view().downloadProblem).toMatch(/could not be downloaded/);
  await expect.poll(() => projects.view().downloading).toBeNull();
  expect(readdirSync(join(home, "Projects")).toSorted()).toEqual(["plain", "shop", "tools", "work"]);
  expect(projects.current().name).toBe("shop");
});

test("a download never goes over a folder that is there", async () => {
  mkdirSync(join(home, "Projects/shop"));
  const projects = open();
  await projects.github();
  expect(projects.download("me/shop")).toMatchObject({ ok: false, reason: /already a folder/ });
  expect(existsSync(join(home, "Projects/shop"))).toBe(true);
});

test("says when gh is missing or nobody is signed in", async () => {
  expect((await open({ gh: { program: "no-such-program-gh" } }).github()).state).toBe("no_tool");
  writeFileSync(join(home, "gh.mjs"), "process.exit(4)");
  expect((await open().github()).state).toBe("signed_out");
});
