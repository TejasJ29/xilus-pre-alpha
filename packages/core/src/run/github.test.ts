/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by this test */
// The project on GitHub, with a pretend gh and bare repositories on this computer in place of github.com.
// Nothing here talks to the real GitHub.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { git } from "../gate/test-helpers.ts";
import { listEvents } from "../storage/events.ts";
import { createGithub, problemOf, type Github } from "./github.ts";
import { commitAll, World } from "./plan-test-helpers.ts";

const FAKE_GH = `
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2);
const home = import.meta.dirname;
const at = (name) => home + "/" + name;
const mode = existsSync(at("mode")) ? readFileSync(at("mode"), "utf8") : "";
appendFileSync(at("gh.log"), args.join(" ") + "\\n");
if (mode === "signed_out") { console.error("To get started, run: gh auth login"); process.exit(4); }
if (mode === "offline") { console.error("error connecting to api.github.com"); process.exit(1); }
const post = args[1] === "-X";
const path = post ? args[3] : args[1];
const field = (name) => args.find((a) => a.startsWith(name + "="))?.slice(name.length + 1);
if (path === "user") console.log("me");
else if (path === "user/repos") {
  if (existsSync(at("remotes/me/" + field("name") + ".git"))) { console.error("name already exists on this account (HTTP 422)"); process.exit(1); }
  execFileSync("git", ["init", "--bare", "-q", "-b", "main", at("remotes/me/" + field("name") + ".git")]);
  writeFileSync(at("private-" + field("name")), field("private"));
  console.log("me/" + field("name"));
} else if (/pulls$/.test(path)) {
  if (existsSync(at("pr"))) { console.error("A pull request already exists (HTTP 422)"); process.exit(1); }
  writeFileSync(at("pr"), args.join("\\n"));
  console.log("https://github.com/me/shop/pull/7");
} else if (/pulls\\?/.test(path)) console.log("https://github.com/me/shop/pull/7");
else {
  const name = path.split("/")[2];
  if (!existsSync(at("remotes/me/" + name + ".git"))) { console.error("HTTP 404: Not Found"); process.exit(1); }
  const isPrivate = existsSync(at("private-" + name)) ? readFileSync(at("private-" + name), "utf8") : "true";
  console.log(isPrivate + " " + (mode === "read_only" ? "false" : "true"));
}
`;

const KEY = "ghp_" + "a1B2".repeat(9);
let world: World;
let home: string;
let github: Github;
const remote = (name = "shop") => join(home, "remotes", "me", `${name}.git`);
const there = (ref = "main", name = "shop") => git(remote(name), "rev-parse", `refs/heads/${ref}`);
const project = () => ({ id: "p", name: "repo", dir: world.repo });
const commit = (file: string, text: string) => commitAll(world.repo, { [file]: text }, `add ${file}`);

// The project is on the pretend GitHub, with all that is in it now.
function putThere(): void {
  git(home, "init", "--bare", "-q", "-b", "main", remote());
  git(world.repo, "push", "-q", remote(), "main");
  git(world.repo, "remote", "add", "origin", "https://github.com/me/shop.git");
}
// Somebody else's commit, straight on GitHub.
function newerThere(file = "theirs.txt"): string {
  const other = join(home, "other");
  git(home, "clone", "-q", remote(), other);
  const tip = commitAll(other, { [file]: "theirs\n" }, "from elsewhere");
  git(other, "push", "-q", "origin", "main");
  return tip;
}

beforeEach(() => {
  world = new World();
  home = realpathSync.native(mkdtempSync(join(tmpdir(), "github-")));
  mkdirSync(join(home, "remotes", "me"), { recursive: true });
  writeFileSync(join(home, "gh.mjs"), FAKE_GH);
  github = createGithub(world.db, {
    currentProject: project,
    dataDir: join(home, "data"),
    emptyHooksDir: world.planRepo.emptyHooksDir,
    gh: { program: process.execPath, prefixArgs: [join(home, "gh.mjs")] },
    remote: { base: `${join(home, "remotes")}/`, protocol: "file" },
  });
});
afterEach(async () => {
  await github.stopRunning();
  await world.close();
  rmSync(home, { recursive: true, force: true });
});

describe("the state of the project", () => {
  it("says when gh is missing, signed out or offline", async () => {
    const without = createGithub(world.db, {
      currentProject: project,
      dataDir: join(home, "data"),
      gh: { program: "no-such-program-gh" },
    });
    expect(await without.state()).toMatchObject({ state: "no_tool", repo: null });
    writeFileSync(join(home, "mode"), "signed_out");
    expect(await github.account()).toEqual({ state: "signed_out", login: null });
    writeFileSync(join(home, "mode"), "offline");
    expect(await github.account()).toEqual({ state: "offline", login: null });
  });

  it("says that the project is not there, and leaves another origin alone", async () => {
    expect(await github.state()).toMatchObject({
      state: "ready",
      login: "me",
      repo: null,
      otherRemote: false,
      branch: "main",
    });
    git(world.repo, "remote", "add", "origin", "https://example.org/x.git");
    expect(await github.state()).toMatchObject({ repo: null, otherRemote: true });
    expect(await github.publish("new", true, world.main())).toMatchObject({
      ok: false,
      reason: /leaves it alone/,
    });
  });

  it("counts what is not sent, and what only GitHub has", async () => {
    putThere();
    expect(await github.state()).toMatchObject({
      relation: "same",
      unsent: 0,
      repo: { name: "me/shop", isPrivate: true },
    });
    commit("one.txt", "1\n");
    commit("two.txt", "2\n");
    expect(await github.state()).toMatchObject({ relation: "ahead", unsent: 2, newer: 0 });
    newerThere();
    expect(await github.state()).toMatchObject({ relation: "diverged", unsent: 2, newer: 1 });
  });
});

describe("putting a project on GitHub", () => {
  it("makes a private repository, sends the whole history and notes the origin", async () => {
    const tip = world.main();
    expect(await github.publish("shop", true, tip)).toEqual({ ok: true, url: "https://github.com/me/shop" });
    expect(there()).toBe(tip);
    expect(readFileSync(join(home, "private-shop"), "utf8")).toBe("true");
    expect(git(world.repo, "config", "remote.origin.url")).toBe("https://github.com/me/shop.git");
    expect(await github.state()).toMatchObject({ relation: "same" });
  });

  it("refuses when the history holds a key, before anything is made there", async () => {
    commit("config.txt", `token = ${KEY}\n`);
    commit("config.txt", "gone\n"); // still in the history
    const result = await github.publish("shop", true, world.main());
    expect(result).toMatchObject({ ok: false, reason: /not sent: there seems to be a real key/ });
    expect(JSON.stringify(result)).not.toContain(KEY);
    expect(existsSync(remote())).toBe(false);
  });

  it("refuses a name that is no name, and a commit the user did not see", async () => {
    expect(await github.publish("../x", true, world.main())).toMatchObject({ ok: false });
    const seen = world.main();
    commit("new.txt", "x\n");
    expect(await github.publish("shop", true, seen)).toMatchObject({ ok: false, reason: /look again/ });
  });
});

describe("sending to GitHub", () => {
  it("sends only what the user was shown", async () => {
    putThere();
    const tip = commit("one.txt", "1\n");
    expect(await github.send("me/other", true, tip)).toMatchObject({ ok: false, reason: /look again/ });
    expect(await github.send("me/shop", false, tip)).toMatchObject({ ok: false, reason: /look again/ });
    expect(await github.send("me/shop", true, tip)).toEqual({ ok: true, url: "https://github.com/me/shop" });
    expect(there()).toBe(tip);
    expect(listEvents(world.db, { type: "github_sent" })).toHaveLength(1);
  });

  it("never forces: with newer work there it says so and changes nothing", async () => {
    putThere();
    const mine = commit("one.txt", "1\n");
    const theirs = newerThere();
    expect(await github.send("me/shop", true, mine)).toMatchObject({ ok: false, reason: /newer work/ });
    expect(there()).toBe(theirs);
  });

  it("sends nothing that holds a key, in a file or in a commit message", async () => {
    putThere();
    const before = there();
    const inFile = commit("a.txt", `${KEY}\n`);
    expect(await github.send("me/shop", true, inFile)).toMatchObject({ ok: false, reason: /a\.txt line 1/ });
    git(world.repo, "reset", "-q", "--hard", before);
    const inMessage = commitAll(world.repo, { "b.txt": "b\n" }, `use ${KEY}`);
    expect(await github.send("me/shop", true, inMessage)).toMatchObject({
      ok: false,
      reason: /commit message/,
    });
    expect(there()).toBe(before);
  });

  it("goes where the page said, whatever the project's own settings say", async () => {
    putThere();
    const trap = join(home, "trap.git");
    git(home, "init", "--bare", "-q", trap);
    git(world.repo, "config", `url.${trap}.insteadOf`, remote());
    git(world.repo, "config", "remote.origin.pushurl", trap);
    const tip = commit("one.txt", "1\n");
    expect(await github.send("me/shop", true, tip)).toMatchObject({ ok: true });
    expect(there()).toBe(tip);
    expect(git(trap, "for-each-ref")).toBe("");
  });
});

describe("getting newer work", () => {
  it("moves main forward, with the files", async () => {
    putThere();
    const mine = world.main();
    const theirs = newerThere();
    expect(await github.getNewer("me/shop", mine)).toMatchObject({ ok: true });
    expect(world.main()).toBe(theirs);
    expect(readFileSync(join(world.repo, "theirs.txt"), "utf8")).toBe("theirs\n");
    expect(git(world.repo, "status", "--porcelain")).toBe("");
  });

  it("explains instead when both sides have work, or files are not committed", async () => {
    putThere();
    const mine = commit("one.txt", "1\n");
    newerThere();
    expect(await github.getNewer("me/shop", mine)).toMatchObject({ ok: false, reason: /git pull/ });
    git(world.repo, "reset", "-q", "--hard", "HEAD~1");
    writeFileSync(join(world.repo, "readme.txt"), "not committed\n");
    expect(await github.getNewer("me/shop", world.main())).toMatchObject({
      ok: false,
      reason: /not committed/,
    });
    expect(world.main()).not.toBe(there());
  });
});

describe("a pull request for a finished plan", () => {
  it("says what will go, sends the plan's branch and gives the link", async () => {
    putThere();
    const planId = world.finished();
    const found = await github.preview(planId);
    expect(found).toMatchObject({
      ok: true,
      preview: {
        base: "main",
        branch: `plan/${planId}`,
        title: "make it nice",
        url: null,
        repo: { isPrivate: true },
      },
    });
    const { commit: tip } = (found as Extract<typeof found, { ok: true }>).preview;
    const url = "https://github.com/me/shop/pull/7";
    expect(await github.openPullRequest(planId, "me/shop", true, tip)).toEqual({ ok: true, url });
    expect(there(`plan/${planId}`)).toBe(tip);
    expect(there()).toBe(world.main()); // main was not touched
    expect(readFileSync(join(home, "pr"), "utf8")).toContain("- alpha");
    expect(await github.preview(planId)).toMatchObject({ preview: { url } });
  });

  it("is not offered for a plan that is not finished", async () => {
    putThere();
    const planId = world.plan();
    world.task(planId, "alpha");
    expect(await github.preview(planId)).toMatchObject({ ok: false, reason: /not finished/ });
  });

  it("finds the one that is open already", async () => {
    putThere();
    writeFileSync(join(home, "pr"), "");
    const planId = world.finished();
    const tip = world.tip(planId);
    expect(await github.openPullRequest(planId, "me/shop", true, tip)).toMatchObject({
      ok: true,
      url: /pull\/7$/,
    });
  });
});

it("puts what went wrong in words of its own", () => {
  expect(problemOf("fatal: could not read Username for 'https://github.com'")).toMatch(/not signed in/);
  expect(problemOf("fatal: unable to access: Could not resolve host: github.com")).toMatch(/internet/);
  expect(problemOf("remote: Permission to me/x.git denied. HTTP 403")).toMatch(/may not/);
  expect(problemOf(" ! [rejected] main -> main (non-fast-forward)")).toMatch(/newer work/);
});
