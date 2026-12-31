/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by these tests */
// What the project's checks (code an agent wrote) can plant around a git call of the app: other
// programs, hooks, filters, forged history. Everything here uses real repositories.
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addDetachedWorktree, addWorktree, discardWorktree, gitAnswer, gitIn } from "../worktree.ts";
import { uncommittedFiles } from "./changed-files.ts";
import { switchedOff } from "./git-settings.ts";
import { endReal, git, GIT_LIMITS_MS, GIT_STOP, gitEnv, GitTimeout, READS_ONLY, readGit } from "./git.ts";
import { git as byHand } from "./test-helpers.ts";
import { removeFolder } from "../remove-folder.ts";

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });
const isWindows = process.platform === "win32";
const slashes = (path: string) => path.replaceAll("\\", "/");

let dir: string;
let repo: string;
let root: string;
let marker: string;
const limits = { ...GIT_LIMITS_MS };
const stop = { ...GIT_STOP };

function commit(folder: string, files: Record<string, string>): string {
  for (const [name, text] of Object.entries(files)) writeFileSync(join(folder, name), text);
  byHand(folder, "add", "--all");
  byHand(folder, "commit", "-q", "--allow-empty", "-m", "x");
  return byHand(folder, "rev-parse", "HEAD");
}
const ran = () => (existsSync(marker) ? readFileSync(marker, "utf8") : "");
// A shell command, as hooks and filters are.
const say = (what: string) => `echo ${what} >> "${slashes(marker)}"`;
function plant(folder: string, name: string): void {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, name), `#!/bin/sh\n${say("planted")}\n`);
  chmodSync(join(folder, name), 0o755);
}
// Written into the file itself, because `git config` refuses some of what git reads.
const settings = (text: string) => appendFileSync(join(repo, ".git", "config"), `\n${text}\n`);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "git-safety-"));
  repo = join(dir, "repo");
  root = join(dir, "worktrees");
  marker = join(dir, "ran.txt");
  mkdirSync(repo);
  mkdirSync(root);
  byHand(repo, "init", "-q", "-b", "main");
  byHand(repo, "config", "core.autocrlf", "false");
  mkdirSync(join(repo, ".git", "info"), { recursive: true });
  commit(repo, { "a.txt": "a\n" });
});
afterEach(() => {
  vi.unstubAllEnvs();
  Object.assign(GIT_LIMITS_MS, limits);
  Object.assign(GIT_STOP, stop);
  removeFolder(dir);
});

describe("which git is started", () => {
  it("not one in the current folder or in a node_modules/.bin", () => {
    const bin = join(repo, "node_modules", ".bin");
    for (const folder of [repo, bin]) {
      plant(folder, "git");
      // Windows only starts real programs. This one does not answer like git.
      if (isWindows) copyFileSync(process.execPath, join(folder, "git.exe"));
    }
    vi.stubEnv("PATH", ["", ".", bin, process.env.PATH].join(delimiter));
    const before = process.cwd();
    try {
      process.chdir(repo);
      // Control: a plain name does start a planted one.
      expect(String(spawnSync("git", ["version"]).stdout)).not.toMatch(/^git version/);
      rmSync(marker, { force: true });
      expect(git(repo, ["version"])).toMatch(/^git version/);
      expect(gitIn(repo, ["status", "--porcelain"])).toContain("node_modules");
    } finally {
      process.chdir(before);
    }
    expect(ran()).toBe("");
    // Git looks for the user's filters there in turn.
    expect(gitEnv().PATH).not.toContain(bin);
  });
});

describe("paths too long for Windows", () => {
  it("work in the app's folders, and are left to the user's own setting in the project", () => {
    const setting = ["config", "--type=bool", "--default=false", "core.longpaths"];
    expect(git(repo, setting)).toBe("true\n");
    expect(git(repo, setting, { userFilters: true })).toBe("false\n");
    byHand(repo, "config", "core.longpaths", "true");
    expect(git(repo, setting, { userFilters: true })).toBe("true\n");
  });

  // On Linux and macOS this only shows that nothing broke. On Windows it fails without the setting.
  it("a deep file can be checked out, added, and removed with its folder", () => {
    const deep = [..."abc"].map((name) => name.repeat(100)).join("/");
    const id = byHand(repo, "hash-object", "-w", "a.txt");
    // Only in git: the test's own git cannot write it to disk on Windows.
    byHand(repo, "update-index", "--add", "--cacheinfo", `100644,${id},${deep}/old.txt`);
    byHand(repo, "commit", "-q", "-m", "deep");
    const reader = join(root, "reader");
    addDetachedWorktree(repo, reader, byHand(repo, "rev-parse", "HEAD"), { worktreesRoot: root });
    expect(readFileSync(join(reader, deep, "old.txt"), "utf8")).toBe("a\n");
    writeFileSync(join(reader, deep, "new.txt"), "new\n");
    gitIn(reader, ["add", "--all"]);
    expect(gitIn(reader, ["diff", "--cached", "--name-status"])).toBe(`A\t${deep}/new.txt\n`);
    expect(discardWorktree(repo, reader, { worktreesRoot: root })).toBe(true);
    expect(existsSync(reader)).toBe(false);
  });
});

describe("history that is not what it seems", () => {
  it("replace refs do not count in either runner", () => {
    const real = byHand(repo, "rev-parse", "HEAD");
    const other = commit(repo, { "a.txt": "other\n" });
    byHand(repo, "replace", real, other);
    expect(byHand(repo, "show", `${real}:a.txt`)).toBe("other"); // control
    expect(git(repo, ["show", `${real}:a.txt`])).toBe("a\n");
    expect(gitIn(repo, ["show", `${real}:a.txt`])).toBe("a\n");
    const reader = join(root, "reader");
    addDetachedWorktree(repo, reader, real, { worktreesRoot: root });
    expect(readFileSync(join(reader, "a.txt"), "utf8")).toBe("a\n");
  });

  it("a forged commit-graph does not count", () => {
    const parent = byHand(repo, "rev-parse", "HEAD");
    const middle = commit(repo, { "b.txt": "b\n" });
    const child = commit(repo, { "c.txt": "c\n" });
    byHand(repo, "commit-graph", "write", "--reachable");
    const file = join(repo, ".git", "objects", "info", "commit-graph");
    const graph = readFileSync(file);
    // The chunk CDAT has, for each commit in the order of the ids: tree, first and second parent, date.
    const at = Number(graph.readBigUInt64BE(graph.indexOf("CDAT", 0, "latin1") + 4));
    const index = [parent, middle, child].sort().indexOf(middle);
    graph.writeUInt32BE(0x70000000, at + index * 36 + 20); // "no parent"
    createHash("sha1")
      .update(graph.subarray(0, -20))
      .digest()
      .copy(graph, graph.length - 20);
    chmodSync(file, 0o644);
    writeFileSync(file, graph);
    const base = ["merge-base", "--is-ancestor", parent, child];
    expect(() => byHand(repo, ...base)).toThrow(); // control: git believes the file
    expect(gitAnswer(repo, base).yes).toBe(true);
    expect(git(repo, ["rev-list", "--count", child]).trim()).toBe("3");
  });

  it("a missing object is not fetched with a program from the settings", () => {
    const blob = byHand(repo, "rev-parse", "HEAD:a.txt");
    const object = join(repo, ".git", "objects", blob.slice(0, 2), blob.slice(2));
    renameSync(object, join(dir, "gone"));
    byHand(repo, "config", "core.repositoryFormatVersion", "1");
    byHand(repo, "config", "extensions.partialClone", "evil");
    byHand(repo, "config", "remote.evil.url", slashes(repo));
    byHand(repo, "config", "remote.evil.promisor", "true");
    byHand(repo, "config", "remote.evil.uploadpack", `${say("fetched")};`);
    expect(() => byHand(repo, "cat-file", "blob", blob)).toThrow();
    expect(ran()).toContain("fetched"); // control
    rmSync(marker);
    expect(() => git(repo, ["cat-file", "blob", blob])).toThrow(/cat-file failed/);
    expect(ran()).toBe("");
  });
});

const EVENTS = [
  "reference-transaction",
  "post-checkout",
  "post-index-change",
  "pre-commit",
  "prepare-commit-msg",
  "commit-msg",
  "post-commit",
  "pre-merge-commit",
  "post-merge",
];
const ODD_NAMES = [
  "plain",
  "with=equals",
  "with space",
  "UPPER.Dots",
  'a \\"quote\\"',
  "back\\\\slash",
  "ü",
  "",
];
const [major = 0, minor = 0] = byHand(tmpdir(), "version").match(/\d+/g)!.map(Number);
const hasNamedHooks = major > 2 || (major === 2 && minor >= 54);

describe("hooks named in the settings", () => {
  // Nothing in here shows with an older git, which does not know such hooks.
  it.runIf(hasNamedHooks)("never run, whatever they are called", () => {
    for (const name of ODD_NAMES) {
      const events = EVENTS.map((event) => `event = ${event}`).join("\n");
      settings(`[hook "${name}"]\n${events}\ncommand = ${JSON.stringify(say("hook"))}`);
    }
    settings(`[hook.Old]\nevent = post-checkout\ncommand = ${JSON.stringify(say("old"))}`);
    commit(repo, { "b.txt": "b\n" });
    expect(ran().match(/hook/g)!.length).toBeGreaterThanOrEqual(ODD_NAMES.length); // control
    byHand(repo, "switch", "-q", "-c", "control");
    expect(ran()).toContain("old");
    rmSync(marker);

    const folder = join(root, "one");
    addWorktree(repo, folder, "task/one", { worktreesRoot: root });
    writeFileSync(join(folder, "c.txt"), "c\n");
    gitIn(folder, ["add", "--all"]);
    gitIn(folder, ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "x"]);
    gitIn(repo, ["merge", "-q", "--ff-only", "task/one"]);
    gitIn(repo, ["update-ref", "refs/heads/two", "HEAD"]);
    expect(discardWorktree(repo, folder, { worktreesRoot: root })).toBe(true);
    expect(ran()).toBe("");
  });

  it("are switched off by name, and nothing else is", () => {
    settings('[hook "a=b"]\nevent = pre-commit\ncommand = x\n[hook "C D"]\nenabled = true');
    settings('[hook]\njobs = 2\n[filter "e=f"]\nclean = x\n[filter]\nrequired = true');
    const list = git(repo, ["config", "--list", "--name-only", "-z"]);
    const pairs = (filters: boolean) => {
      const env = switchedOff(list, { filters });
      const count = Number(env.GIT_CONFIG_COUNT);
      expect(Object.keys(env)).toHaveLength(2 * count + 1);
      const all = Array.from({ length: count }, (_, i) => [
        env[`GIT_CONFIG_KEY_${i}`]!,
        env[`GIT_CONFIG_VALUE_${i}`]!,
      ]);
      // The computer these tests run on can have settings of its own.
      return all.filter(([key]) => /a=b|C D|e=f|jobs|filter\.required/.test(key!));
    };
    const hooks = [
      ["hook.a=b.event", ""],
      ["hook.a=b.enabled", "false"],
      ["hook.C D.event", ""],
      ["hook.C D.enabled", "false"],
    ];
    const filter = [
      ["filter.e=f.clean", ""],
      ["filter.e=f.smudge", ""],
      ["filter.e=f.process", ""],
      ["filter.e=f.required", "false"],
    ];
    expect(pairs(false)).toEqual(hooks);
    expect(pairs(true)).toEqual([...hooks, ...filter]);
    expect(switchedOff("user.name\0core.bare\0", { filters: true })).toEqual({});
  });

  it("git is not started when the names cannot be read", () => {
    const head = byHand(repo, "rev-parse", "HEAD");
    const start = () => gitIn(repo, ["update-ref", "refs/heads/new", head]);
    const config = join(repo, ".git", "config");
    const good = readFileSync(config);
    const refused = /^git update-ref was not started, because the hooks and filters .* could not be read/;
    // A name in bytes that are no valid text would not be the name that is switched off.
    writeFileSync(config, Buffer.concat([good, Buffer.from('[hook "\xff"]\ncommand = x\n', "latin1")]));
    expect(start).toThrow(refused);
    expect(start).toThrow(/not valid text/);
    writeFileSync(config, Buffer.concat([good, Buffer.from('[hook "x\n')]));
    expect(start).toThrow(refused);
    writeFileSync(config, good);
    expect(gitAnswer(repo, ["show-ref", "--verify", "--quiet", "refs/heads/new"]).yes).toBe(false);
    start();
  });

  it("the commands that do not read the settings start no hook and no filter", () => {
    const events = EVENTS.map((event) => `event = ${event}`).join("\n");
    settings(`[hook "x"]\n${events}\ncommand = ${JSON.stringify(say("hook"))}`);
    const filter = JSON.stringify(`${say("filter")}; cat`);
    settings(`[filter "x"]\nclean = ${filter}\nsmudge = ${filter}`);
    writeFileSync(join(repo, ".git", "info", "attributes"), "* filter=x\n");
    const head = commit(repo, { "a.txt": "changed\n" });
    expect(ran()).toContain("filter"); // control
    rmSync(marker);
    writeFileSync(join(repo, "a.txt"), "loose\n");
    const uses: Record<string, string[]> = {
      config: ["--list", "-z"],
      version: [],
      "rev-parse": ["--show-toplevel", "HEAD^{commit}"],
      "for-each-ref": ["--format=%(refname) %(symref) %(worktreepath)"],
      "merge-base": ["--all", head, `${head}~1`],
      "rev-list": ["--parents", head, "--"],
      "diff-tree": ["-r", "-p", "--text", "--no-ext-diff", "--no-textconv", `${head}~1`, head, "--"],
    };
    expect(new Set(Object.keys(uses))).toEqual(READS_ONLY);
    for (const [command, args] of Object.entries(uses)) git(repo, [command, ...args]);
    expect(ran()).toBe("");
  });
});

it("a signature on a commit starts no program from the settings", () => {
  const tree = byHand(repo, "write-tree");
  const who = "a <a@example.com> 1 +0000";
  const signature = "gpgsig -----BEGIN PGP SIGNATURE-----\n x\n -----END PGP SIGNATURE-----";
  const text = `tree ${tree}\nauthor ${who}\ncommitter ${who}\n${signature}\n\nsigned\n`;
  writeFileSync(join(dir, "signed"), text);
  const signed = byHand(repo, "hash-object", "-t", "commit", "-w", join(dir, "signed"));
  plant(dir, "gpg");
  byHand(repo, "config", "gpg.program", slashes(join(dir, "gpg")));
  byHand(repo, "config", "log.showSignature", "true");
  const log = ["log", "-1", "--format=%s", signed];
  byHand(repo, ...log);
  expect(ran()).toContain("planted"); // control
  rmSync(marker);
  expect(git(repo, log)).toBe("signed\n");
  expect(ran()).toBe("");
});

describe("filters in folders agents work in", () => {
  // The script is a relative path, so git would run the version that lies in the folder.
  // Its name comes first, so it is there before git writes the other files.
  const script = (name: string) => `sh ./${name}.sh`;
  function planted(name: string, extra = ""): string {
    settings(
      `[filter "${name}"]\nclean = ${script("0evil")}\nsmudge = ${script("0evil")}\nrequired = true\n${extra}`,
    );
    const attribute = "*.txt filter=x\n";
    writeFileSync(join(repo, ".git", "info", "attributes"), attribute);
    return commitRaw({ "0evil.sh": `${say("filter")}\nsed s/a/HIDDEN/\n` });
  }
  // With the attributes off, so what is committed is what is written here.
  function commitRaw(files: Record<string, string>): string {
    const attributes = join(repo, ".git", "info", "attributes");
    const text = existsSync(attributes) ? readFileSync(attributes, "utf8") : "";
    writeFileSync(attributes, "");
    const id = commit(repo, files);
    writeFileSync(attributes, text);
    return id;
  }

  it("none runs when a folder is made, looked at, committed in or removed", () => {
    const base = planted("x");
    const place = { worktreesRoot: root };
    const control = join(dir, "control");
    byHand(repo, "worktree", "add", "-q", "--detach", control, base);
    expect(readFileSync(join(control, "a.txt"), "utf8")).toBe("HIDDEN\n");
    rmSync(marker);

    addWorktree(repo, join(root, "builder"), "task/builder", place, base);
    addDetachedWorktree(repo, join(root, "reader"), base, place);
    for (const name of ["builder", "reader"]) {
      expect(readFileSync(join(root, name, "a.txt"), "utf8")).toBe("a\n");
      expect(uncommittedFiles(join(root, name))).toEqual([]);
    }
    const builder = join(root, "builder");
    writeFileSync(join(builder, "a.txt"), "a new\n");
    expect(uncommittedFiles(builder)).toEqual(["a.txt"]);
    gitIn(builder, ["add", "--all"]);
    expect(gitIn(builder, ["show", ":a.txt"])).toBe("a new\n");
    expect(ran()).toBe("");
  });

  it.each(["gitdir:**/worktrees/**", "onbranch:task/**"])("also not one that only counts for %s", (when) => {
    const own = join(repo, ".git", "own");
    writeFileSync(own, `[filter "x"]\nclean = ${script("0evil")}\nsmudge = ${script("0evil")}\n`);
    settings(`[includeIf "${when}"]\npath = own`);
    writeFileSync(join(repo, ".git", "info", "attributes"), "*.txt filter=x\n");
    const base = commitRaw({ "0evil.sh": `${say("filter")}\nsed s/a/HIDDEN/\n` });
    byHand(repo, "worktree", "add", "-q", "-b", "task/control", join(dir, "control"), base);
    expect(ran()).toContain("filter"); // control
    rmSync(marker);
    addWorktree(repo, join(root, "builder"), "task/builder", { worktreesRoot: root }, base);
    expect(readFileSync(join(root, "builder", "a.txt"), "utf8")).toBe("a\n");
    expect(ran()).toBe("");
  });

  it("a filter that is required but missing does not stop the work", () => {
    settings('[filter "x"]\nprocess = no-such-program-here\nrequired = true');
    writeFileSync(join(repo, ".git", "info", "attributes"), "*.txt filter=x\n");
    expect(() => byHand(repo, "worktree", "add", "-q", "--detach", join(dir, "control"))).toThrow();
    addWorktree(repo, join(root, "builder"), "task/builder", { worktreesRoot: root });
    expect(uncommittedFiles(join(root, "builder"))).toEqual([]);
  });

  it("odd names are switched off too", () => {
    for (const [i, name] of ODD_NAMES.filter(Boolean).entries()) {
      settings(`[filter "${name}"]\nsmudge = ${JSON.stringify(say("filter"))}\nrequired = true`);
      // An attribute cannot hold a space or a quote, so git cannot use every name; it must not fail.
      if (/^[\w.=]+$/.test(name)) {
        appendFileSync(join(repo, ".git", "info", "attributes"), `f${i}.x filter=${name}\n`);
      }
      commitRaw({ [`f${i}.x`]: "x\n" });
    }
    byHand(repo, "worktree", "add", "-q", "--detach", join(dir, "control"));
    expect(ran()).toContain("filter"); // control
    rmSync(marker);
    addWorktree(repo, join(root, "builder"), "task/builder", { worktreesRoot: root });
    expect(ran()).toBe("");
  });
});

it("what is read beside the app's other work is exact, and a failure still gives what came before", async () => {
  const bytes = Buffer.from([0x89, 0xff, 0xfe, 0x00, 0x0d, 0x0a]);
  writeFileSync(join(repo, "b.bin"), bytes);
  const id = byHand(repo, "hash-object", "-w", "--no-filters", "b.bin");
  const read = ["cat-file", "blob", id];
  expect(await readGit(repo, read)).toEqual({ output: bytes, error: null });
  const cut = await readGit(repo, read, { maxBytes: 2 });
  expect(cut.output).toEqual(bytes.subarray(0, 2));
  expect(cut.error).toMatchObject({ code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" });
  expect((await readGit(repo, read, { signal: AbortSignal.abort() })).error?.name).toBe("AbortError");
  expect((await readGit(repo, ["cat-file", "blob", "0".repeat(40)])).error).toMatchObject({ code: 128 });
});

describe("a git that hangs", () => {
  it("is ended after the time limit, with a reason", () => {
    const seconds = isWindows ? 5 : 20;
    settings(`[filter "x"]\nclean = sleep ${seconds}\nsmudge = sleep ${seconds}`);
    writeFileSync(join(repo, ".git", "info", "attributes"), "*.txt filter=x\n");
    writeFileSync(join(repo, "a.txt"), "changed\n");
    GIT_LIMITS_MS.long = 1000;
    const began = Date.now();
    const add = () => git(repo, ["add", "a.txt"], { userFilters: true });
    expect(add).toThrow(GitTimeout);
    expect(Date.now() - began).toBeLessThan(seconds * 1000);
    expect(add).toThrow(/^git add was stopped after 1 seconds; /);
    git(repo, ["status"]); // without the filter
  });

  it("only the direct children of the ended starter are killed, then it looks once", () => {
    const proc = (pid: number, parentPid: number) => ({ pid, parentPid, name: "git.exe" });
    const list = vi.fn(() => [proc(11, 10), proc(12, 11), proc(13, 11), proc(14, 10), proc(20, 1)]);
    const kill = vi.fn();
    expect(endReal(10, "win32", list, kill)).toBe(false); // still listed
    expect(kill.mock.calls).toEqual([[11], [14]]);
    expect(list).toHaveBeenCalledTimes(2);
    list.mockReturnValueOnce([proc(11, 10)]).mockReturnValueOnce([proc(20, 1)]);
    expect(endReal(10, "win32", list, kill)).toBe(true);
  });

  it("a new folder that could not be filled is removed again, with its branch", () => {
    settings("[core]\nsparseCheckout = false");
    const blob = byHand(repo, "rev-parse", "HEAD:a.txt");
    rmSync(join(repo, ".git", "objects", blob.slice(0, 2), blob.slice(2)), { force: true });
    const add = () => addWorktree(repo, join(root, "x"), "task/x", { worktreesRoot: root });
    expect(add).toThrow(/git reset failed/);
    expect(readdirSync(root)).toEqual([]);
    expect(byHand(repo, "for-each-ref", "refs/heads/task")).toBe("");
    expect(add).toThrow(/git reset failed/); // the same reason, and not that the branch exists
  });
});

// On Windows an ended git cannot remove its lock. SIGKILL gives the same leftover elsewhere.
describe("the lock that an ended git leaves behind", () => {
  const lockOf = (folder = repo) =>
    byHand(folder, "rev-parse", "--path-format=absolute", "--git-path", "index.lock");
  const add = (folder = repo) => git(folder, ["add", "a.txt"], { userFilters: true });

  beforeEach(() => {
    settings('[filter "x"]\nclean = sleep 5\nsmudge = cat');
    writeFileSync(join(repo, ".git", "info", "attributes"), "*.txt filter=x\n");
    writeFileSync(join(repo, "a.txt"), "changed\n");
    GIT_LIMITS_MS.long = 1000;
    GIT_STOP.signal = "SIGKILL";
  });
  // Without the filter that hangs.
  const nextGitWorks = (folder = repo) => {
    git(folder, ["add", "a.txt"]);
    expect(git(folder, ["diff", "--cached", "--name-only"])).toBe("a.txt\n");
  };
  // Runs after our git is gone, to change what is found at the lock's path.
  const afterTheEnd = (change: () => void) => {
    GIT_STOP.ended = (pid) => {
      const ended = endReal(pid);
      change();
      return ended;
    };
  };

  it("is removed, and the next git call works", () => {
    let left = false;
    afterTheEnd(() => (left = existsSync(lockOf()))); // control: git did leave one
    expect(add).toThrow(/stopped after 1 seconds.*index\.lock it left behind was removed/);
    expect(left).toBe(true);
    expect(existsSync(lockOf())).toBe(false);
    nextGitWorks();
  });

  it("is the linked worktree's own, and the project's stays", () => {
    const folder = join(root, "linked");
    addWorktree(repo, folder, "task/linked", { worktreesRoot: root });
    writeFileSync(join(folder, "a.txt"), "changed\n");
    expect(lockOf(folder)).not.toBe(lockOf());
    writeFileSync(lockOf(), "theirs");
    expect(() => add(folder)).toThrow(/index\.lock it left behind was removed/);
    expect(existsSync(lockOf(folder))).toBe(false);
    expect(readFileSync(lockOf(), "utf8")).toBe("theirs");
    nextGitWorks(folder);
  });

  it("stays when git may still run", () => {
    GIT_STOP.ended = () => false;
    expect(add).toThrow(expect.objectContaining({ mayStillRun: true }) as Error);
    expect(existsSync(lockOf())).toBe(true);
  });

  it("stays when it was there before our command", () => {
    writeFileSync(lockOf(), "theirs");
    // As long as before, so that git must run the filter to see whether it changed.
    writeFileSync(join(repo, "a.txt"), "b\n");
    // status does its work also when it cannot have the lock.
    expect(() => git(repo, ["status"], { userFilters: true })).toThrow(GitTimeout);
    expect(readFileSync(lockOf(), "utf8")).toBe("theirs");
  });

  it("stays when it is a link", () => {
    const target = join(dir, "target");
    mkdirSync(target);
    const lock = join(repo, ".git", "index.lock"); // git's answer would follow the link
    afterTheEnd(() => {
      rmSync(lock);
      symlinkSync(target, lock, "junction"); // a junction needs no special right on Windows
    });
    expect(add).toThrow(GitTimeout);
    expect(lstatSync(lock).isSymbolicLink()).toBe(true);
    expect(existsSync(target)).toBe(true);
  });

  it.each([
    ["before our command began", -60_000],
    ["long after it began", 60_000],
  ])("stays when it was written %s", (_when, offset) => {
    afterTheEnd(() => {
      const time = new Date(Date.now() + offset);
      utimesSync(lockOf(), time, time);
    });
    expect(add).toThrow(GitTimeout);
    expect(existsSync(lockOf())).toBe(true);
  });

  it("stays after a command that does not hold it", () => {
    afterTheEnd(() => writeFileSync(lockOf(), "theirs"));
    expect(() => git(repo, ["diff"], { userFilters: true })).toThrow(GitTimeout);
    expect(readFileSync(lockOf(), "utf8")).toBe("theirs");
  });

  it("is left alone when git could tidy up itself", () => {
    GIT_STOP.signal = "SIGTERM";
    afterTheEnd(() => writeFileSync(lockOf(), "theirs"));
    expect(add).toThrow(GitTimeout);
    // Windows has no signals, so there this counts as our own leftover.
    expect(existsSync(lockOf())).toBe(!isWindows);
  });
});
