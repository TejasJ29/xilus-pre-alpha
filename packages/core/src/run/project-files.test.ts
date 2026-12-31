/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by this test */
import { chmodSync, existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, test, vi } from "vitest";
import { git, makeTempDir } from "../gate/test-helpers.ts";
import { removeFolder } from "../remove-folder.ts";
import { createFileLists, listProjectFiles } from "./project-files.ts";

const isWindows = process.platform === "win32";

let dir: string;
const write = (path: string, text = "x\n") => {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
};
const commit = (...paths: string[]) => {
  for (const path of paths) write(path);
  git(dir, "add", "--all", "--force");
  git(dir, "commit", "-q", "-m", "x");
};

beforeEach(() => {
  dir = makeTempDir("files-");
  git(dir, "init", "-q", "-b", "main");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  removeFolder(dir);
});

test("what git knows and what is new, without what is ignored, the least deep first", async () => {
  write(".gitignore", "dist/\n*.log\n");
  commit("src/pages/home.ts", "src/app.ts", "README.md");
  for (const path of ["notes.txt", "src/new.ts", "dist/app.js", "x.log"]) write(path);
  write("node_modules/left-pad/index.js"); // forgotten in .gitignore
  expect(await listProjectFiles(dir)).toEqual({
    files: [".gitignore", "README.md", "src/app.ts", "src/pages/home.ts"],
    newFiles: ["notes.txt", "src/new.ts"],
    isCut: false,
  });
});

test("a file that is added but in no commit yet counts as new: the Lead cannot read it", async () => {
  commit("old.txt");
  write("src/added.ts");
  git(dir, "add", "src/added.ts");
  expect(await listProjectFiles(dir)).toMatchObject({ files: ["old.txt"], newFiles: ["src/added.ts"] });
  commit();
  expect(await listProjectFiles(dir)).toMatchObject({ files: ["old.txt", "src/added.ts"], newFiles: [] });
});

test("odd names stay whole, and none of them is read as an option", async () => {
  const known = ["--help", "-dash.txt", "a b  c.txt", "it's.txt", "größe/日本 語.md", "smile 😀.png"];
  const others = ["-x", "@home/page.ts", "#1.txt"];
  if (!isWindows) {
    known.push('quo"te.txt', "back\\slash.txt", "star*?.txt");
    others.push('"', "a|b;$(c).txt");
  }
  commit(...known);
  for (const path of others) write(path);
  const { files, newFiles } = await listProjectFiles(dir);
  expect(files.toSorted()).toEqual(known.toSorted());
  expect(newFiles.toSorted()).toEqual(others.toSorted());
});

it.skipIf(isWindows)(
  "leaves out a name that cannot be written into a message, and only that one",
  async () => {
    commit("fine.txt", "new\nline.txt", "tab\there.txt", "turned\u202etxt.exe");
    write("also\nnew.txt");
    // Bytes that are no valid text.
    writeFileSync(Buffer.concat([Buffer.from(join(dir, "bad-")), Buffer.from([0xff, 0xfe])]), "x");
    expect(await listProjectFiles(dir)).toEqual({ files: ["fine.txt"], newFiles: [], isCut: false });
  },
);

test("no links, no other projects, and nothing that usually holds passwords", async () => {
  commit("page.html", ".env", "deploy.pem", "config/credentials.json", "src/password.js", ".env.example");
  const id = git(dir, "rev-parse", "HEAD:page.html");
  git(dir, "update-index", "--add", "--cacheinfo", `120000,${id},link.html`);
  git(dir, "update-index", "--add", "--cacheinfo", `160000,${git(dir, "rev-parse", "HEAD")},module`);
  for (const path of [".env.local", "id_rsa", "inner/other.txt"]) write(path);
  git(join(dir, "inner"), "init", "-q");
  if (!isWindows) {
    symlinkSync(dirname(dir), join(dir, "outside"));
    symlinkSync(join(dir, "page.html"), join(dir, "new-link.html"));
  }
  expect(await listProjectFiles(dir)).toEqual({
    files: [".env.example", "page.html", "src/password.js"],
    newFiles: [],
    isCut: false,
  });
});

test("a file with a conflict is there once", async () => {
  commit("a.txt");
  git(dir, "switch", "-q", "-c", "other");
  const change = (text: string) => {
    write("a.txt", text);
    git(dir, "commit", "-q", "-a", "-m", text);
  };
  change("theirs");
  git(dir, "switch", "-q", "main");
  change("ours");
  expect(() => git(dir, "merge", "other")).toThrow();
  expect(git(dir, "ls-files", "--stage").split("\n")).toHaveLength(3); // control
  expect((await listProjectFiles(dir)).files).toEqual(["a.txt"]);
});

test("a list that is too long is cut and says so, and what git knows goes first", async () => {
  commit("a.txt", "b.txt", "deep/c.txt");
  for (const path of ["d.txt", "e.txt"]) write(path);
  const upTo = (max: number) => listProjectFiles(dir, max);
  expect(await upTo(5)).toMatchObject({ newFiles: ["d.txt", "e.txt"], isCut: false });
  expect(await upTo(4)).toMatchObject({ newFiles: ["d.txt"], isCut: true });
  expect(await upTo(3)).toMatchObject({ files: ["a.txt", "b.txt", "deep/c.txt"], newFiles: [], isCut: true });
  expect(await upTo(2)).toEqual({ files: ["a.txt", "b.txt"], newFiles: [], isCut: true });
});

test("without a commit of its own the project is read as it is, so nothing in it counts as new", async () => {
  for (const path of ["b.txt", "deep/c.txt"]) write(path);
  git(dir, "add", "deep/c.txt");
  expect(await listProjectFiles(dir)).toEqual({
    ...{ files: ["b.txt", "deep/c.txt"], newFiles: [], isCut: false },
  });
  // The same for a folder in a bigger project, and only its own files are listed.
  commit();
  write("deep/d.txt");
  expect(await listProjectFiles(join(dir, "deep"))).toEqual({
    ...{ files: ["c.txt", "d.txt"], newFiles: [], isCut: false },
  });
});

// The project's checks are code an agent wrote, and they can write into git's settings.
it.skipIf(isWindows)("starts no program that git's settings name", async () => {
  commit("a.txt");
  const marker = join(dir, ".git", "ran.txt");
  const plant = (path: string) => {
    write(path, `#!/bin/sh\necho ran >> "${marker}"\n`);
    chmodSync(join(dir, path), 0o755);
    return join(dir, path);
  };
  git(dir, "config", "core.fsmonitor", plant(".git/watch"));
  git(dir, "config", "filter.x.clean", plant(".git/clean"));
  write(".git/info/attributes", "* filter=x\n");
  plant(".git/hooks/post-index-change");
  write("a.txt", "changed\n");
  await listProjectFiles(dir);
  expect(existsSync(marker)).toBe(false);
  git(dir, "status");
  expect(existsSync(marker)).toBe(true); // control
});

test("one look serves everybody for a moment, and a failure names no folder", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.useFakeTimers({ toFake: ["Date"] });
  commit("a.txt");
  const files = createFileLists(5_000);
  const first = files(dir);
  expect(files(dir)).toBe(first);
  expect(await first).toMatchObject({ ok: true, files: ["a.txt"], newFiles: [] });
  write("b.txt");
  vi.setSystemTime(Date.now() + 4_000);
  expect(await files(dir)).toMatchObject({ newFiles: [] });
  vi.setSystemTime(Date.now() + 2_000);
  expect(await files(dir)).toMatchObject({ newFiles: ["b.txt"] });

  const reason = "the files of this project could not be listed";
  for (const bad of [join(dir, "gone"), "relative", "\\\\server\\share"]) {
    expect(await files(bad)).toEqual({ ok: false, reason });
  }
});
