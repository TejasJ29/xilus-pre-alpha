/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by this test */
import { execFileSync } from "node:child_process";
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { removeFolder } from "../remove-folder.ts";
import { MAX_LINE_CHARS } from "../stream.ts";
import { createFileTools, FILE_TOOLS, type DoFileWork } from "./file-tools.ts";

let dir: string;
let root: string;
let doWork: DoFileWork;
const put = (path: string, text: string | Buffer) => {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), text);
};
const at = (path: string) => readFileSync(join(root, path), "utf8");
const use = (tool: string, input: Record<string, unknown>) => doWork({ tool, input });
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "file-tools-")));
  root = join(dir, "work");
  mkdirSync(root);
  writeFileSync(join(dir, "outside.txt"), "PRIVATE");
  put(".git", "gitdir: /somewhere");
  put("src/a.txt", "one\ntwo\nthree\n");
  doWork = createFileTools(root);
});
afterEach(() => removeFolder(dir));

// Each tool with a path, as an agent would try to get out with it.
const TRIES: [string, (path: string) => Record<string, unknown>][] = [
  ["read_file", (path) => ({ path })],
  ["list_files", (folder) => ({ folder })],
  ["search_text", (folder) => ({ folder, text: "PRIVATE" })],
  ["write_file", (path) => ({ path, content: "mine" })],
  ["edit_file", (path) => ({ path, old_text: "PRIVATE", new_text: "mine" })],
];

describe.each(TRIES)("%s stays in its folder", (tool, input) => {
  it.each([
    "../outside.txt",
    "src/../../outside.txt",
    "src\\..\\..\\outside.txt",
    "..",
    "/etc/passwd",
    "C:\\Windows\\win.ini",
    "c:outside.txt",
    "\\\\server\\share\\x",
    "//server/share/x",
  ])("not %s", async (path) => {
    expect(await use(tool, input(path))).toMatchObject({ ok: false });
    expect(readFileSync(join(dir, "outside.txt"), "utf8")).toBe("PRIVATE");
  });

  it("not a full path to its own folder, and not to the one above", async () => {
    for (const path of [root, dir, join(dir, "outside.txt")]) {
      expect(await use(tool, input(path))).toMatchObject({ ok: false });
    }
  });

  it("not through a link, whatever it leads to", async () => {
    symlinkSync(dir, join(root, "folder-link"), "junction");
    symlinkSync(join(root, "src"), join(root, "inner-link"), "junction");
    for (const path of [
      "folder-link",
      "folder-link/outside.txt",
      "folder-link/new/deep.txt",
      "inner-link/a.txt",
    ]) {
      expect(await use(tool, input(path))).toMatchObject({ ok: false, text: expect.stringMatching(/link/) });
    }
    expect(existsSync(join(dir, "new"))).toBe(false);
    expect(readFileSync(join(dir, "outside.txt"), "utf8")).toBe("PRIVATE");
  });

  it.runIf(process.platform !== "win32")(
    "not through a link to a file, or one that leads nowhere",
    async () => {
      symlinkSync(join(dir, "outside.txt"), join(root, "file-link"));
      symlinkSync(join(dir, "not-there"), join(root, "dead-link"));
      for (const path of ["file-link", "dead-link"]) {
        expect(await use(tool, input(path))).toMatchObject({ ok: false });
      }
      expect(existsSync(join(dir, "not-there"))).toBe(false);
    },
  );

  it.each([
    ".git",
    ".GIT",
    ".git/config",
    "src/.git/hooks/pre-commit",
    ".git.",
    ".git ",
    ".git::$INDEX_ALLOCATION/config",
    "GIT~1/config",
    ".g\u200cit/config",
    "src/a.txt:hidden",
    "nul",
    "src/CON.txt",
    "com¹",
    "LPT².txt",
    "nul .txt",
    "aux  .tar.gz",
    "a\0b",
  ])("not git's files, and no other way to write a name: %j", async (path) => {
    expect(await use(tool, input(path))).toMatchObject({ ok: false });
    expect(at(".git")).toBe("gitdir: /somewhere");
  });

  it.each([".env", "src/.env.local", "prod.env", ".ENV"])("not a file with passwords: %s", async (path) => {
    if (path !== ".ENV") put(path, "KEY=PRIVATE");
    const answer = await use(tool, input(path));
    expect(answer.ok).toBe(false);
    expect(answer.text).not.toContain("PRIVATE");
  });

  it.each([null, 7, ["src"], {}, "x".repeat(1001)])("not a path that is none: %#", async (path) => {
    if (path === null && tool.match(/list|search/)) return; // means the whole project
    expect(await use(tool, input(path as string))).toMatchObject({ ok: false });
  });
});

describe("reading", () => {
  it("gives the text, and an example of a file with passwords", async () => {
    put(".env.example", "KEY=example");
    expect(await use("read_file", { path: "src/a.txt" })).toEqual({ ok: true, text: "one\ntwo\nthree\n" });
    expect(await use("read_file", { path: "./src//a.txt", start_line: 3 })).toEqual({
      ok: true,
      text: "three\n",
    });
    expect(await use("read_file", { path: ".env.example" })).toMatchObject({ ok: true });
  });

  it("gives a long file in parts that make the whole", async () => {
    const lines = Array.from({ length: 30_000 }, (_, i) => `line ${i}`);
    put("long.txt", lines.join("\n"));
    let start = 1;
    const read: string[] = [];
    for (let more = true; more;) {
      const { text } = await use("read_file", { path: "long.txt", start_line: start });
      expect(text.length).toBeLessThan(101_000);
      const next = /\n\[The file has 30000 lines\. Go on with start_line (\d+)\.\]$/.exec(text);
      read.push(...text.slice(0, next?.index).split("\n"));
      more = next !== null;
      start = Number(next?.[1]);
    }
    expect(read).toEqual(lines);
  });

  it("cuts one endless line, and refuses what is no text, too big or not there", async () => {
    put("min.js", "x".repeat(300_000));
    put("a.bin", Buffer.from([1, 0, 2]));
    put("big.txt", "x".repeat(5 * 1024 * 1024 + 1));
    expect((await use("read_file", { path: "min.js" })).text).toMatch(
      /^x{100000}\n\[This line is longer\.\]$/,
    );
    for (const path of ["a.bin", "big.txt", "nothing.txt", "src", "src/a.txt/b"]) {
      expect(await use("read_file", { path })).toMatchObject({ ok: false });
    }
    for (const start_line of [0, -1, 1.5, "2", 99]) {
      expect(await use("read_file", { path: "src/a.txt", start_line })).toMatchObject({ ok: false });
    }
  });

  it("lists and searches the project without git, packages, links and passwords", async () => {
    put("src/deep/b.ts", "const Two = 'two';\r\nend\r\n");
    put("node_modules/x/index.js", "two");
    put(".env", "two");
    put("a.bin", Buffer.from("two\0"));
    symlinkSync(dir, join(root, "link"), "junction");
    const all = await use("list_files", {});
    expect(all.text.split("\n")).toEqual([".env", "a.bin", "src/a.txt", "src/deep/b.ts"]);
    expect((await use("list_files", { folder: "src/deep" })).text).toBe("src/deep/b.ts");
    expect((await use("list_files", { contains: "A.TXT" })).text).toBe("src/a.txt");
    expect((await use("list_files", { contains: "zzz" })).text).toBe("No files.");
    expect((await use("search_text", { text: "two" })).text).toBe(
      "src/a.txt:2: two\nsrc/deep/b.ts:1: const Two = 'two';",
    );
    expect((await use("search_text", { text: "TWO", folder: "src/deep", ignore_case: true })).text).toMatch(
      /:1: const/,
    );
    expect((await use("search_text", { text: "(t|w)o.*" })).text).toBe("Not found."); // no pattern
    expect((await use("search_text", { text: "PRIVATE" })).text).toBe("Not found.");
  });

  it("stops at a limit and says so", async () => {
    for (let i = 0; i < 2100; i++) put(`many/f${i}.txt`, "same");
    expect((await use("list_files", {})).text).toMatch(/\n\[There are more\./);
    const found = (await use("search_text", { text: "same" })).text.split("\n");
    expect(found).toHaveLength(201);
    expect(found.at(-1)).toMatch(/There may be more/);
  });
});

it("does not say that something is not there when it ran out of time to look", async () => {
  writeFileSync(join(root, "a.txt"), "here");
  let now = 0;
  const clock = vi.spyOn(performance, "now").mockImplementation(() => (now += 30_000));
  try {
    for (const [tool, input] of [
      ["search_text", { text: "here" }],
      ["list_files", {}],
    ] as const) {
      expect(await use(tool, input)).toEqual({ ok: false, text: expect.stringMatching(/took too long/) });
    }
  } finally {
    clock.mockRestore();
  }
});

it("finds a line in a file with millions of them", async () => {
  put("big.txt", "a\n".repeat(2_400_000));
  expect(await use("read_file", { path: "big.txt", start_line: 2_400_000 })).toEqual({
    ok: true,
    text: "a\n",
  });
  expect((await use("read_file", { path: "big.txt", start_line: 2_400_002 })).text).toMatch(/only 2400001/);
});

describe("writing", () => {
  it("refuses more than fits in one line between the app and a program, and says so before", async () => {
    // Characters that need the most room when they are sent.
    const most = "\u0001".repeat(120_000);
    expect(JSON.stringify(JSON.stringify(most)).length).toBeLessThan(MAX_LINE_CHARS * 0.9);
    expect(await use("write_file", { path: "b.txt", content: most })).toMatchObject({ ok: true });
    const answers = [
      await use("write_file", { path: "b.txt", content: `${most}x` }),
      await use("edit_file", { path: "src/a.txt", old_text: "one", new_text: most }),
    ];
    for (const { ok, text } of answers) {
      expect(ok).toBe(false);
      expect(text).toMatch(/120000 characters.*smaller/);
    }
    for (const name of ["write_file", "edit_file"]) {
      expect(FILE_TOOLS.find((tool) => tool.name === name)!.description).toContain("120000 characters");
    }
  });

  it("stops writing when one run has written very much", async () => {
    const content = "x".repeat(120_000);
    const write = () => use("write_file", { path: "b.txt", content });
    let written = 0;
    for (let i = 0; i < 500 && (await write()).ok; i++) written += content.length;
    expect(written).toBeGreaterThan(49_000_000);
    expect(written).toBeLessThanOrEqual(50_000_000);
    const small = { path: "src/a.txt", old_text: "one", new_text: content.slice(0, 100_000) };
    expect(await use("edit_file", small)).toMatchObject({
      ok: false,
      text: expect.stringMatching(/as much as one run may/),
    });
    expect(await use("read_file", { path: "src/a.txt" })).toMatchObject({ ok: true });
    doWork = createFileTools(root); // the next run
    expect(await write()).toMatchObject({ ok: true });
  });

  it("counts every copy that replace_all puts in", async () => {
    put("many.txt", "a".repeat(1000));
    const grow = () =>
      use("edit_file", { path: "many.txt", old_text: "a", new_text: "a".repeat(4000), replace_all: true });
    const back = () => put("many.txt", "a".repeat(1000));
    let times = 0;
    for (; times < 100 && (await grow()).ok; times++) back();
    expect(times).toBe(12);
  });

  it("does not write to a file that is also in another folder", async () => {
    linkSync(join(dir, "outside.txt"), join(root, "twin.txt"));
    for (const [tool, input] of [
      ["write_file", { path: "twin.txt", content: "mine" }],
      ["edit_file", { path: "twin.txt", old_text: "PRIVATE", new_text: "mine" }],
    ] as const) {
      expect(await use(tool, input)).toEqual({ ok: false, text: expect.stringMatching(/another place/) });
    }
    expect(readFileSync(join(dir, "outside.txt"), "utf8")).toBe("PRIVATE");
  });

  it("creates and replaces files, with their folders", async () => {
    expect(await use("write_file", { path: "new/deep/x.txt", content: "hi" })).toMatchObject({ ok: true });
    expect(at("new/deep/x.txt")).toBe("hi");
    expect(await use("write_file", { path: "src/a.txt", content: "" })).toMatchObject({ ok: true });
    expect(at("src/a.txt")).toBe("");
    for (const input of [
      { path: "src", content: "x" },
      { path: "", content: "x" },
      { path: "b" },
      { path: "src/a.txt/b", content: "" },
    ]) {
      expect(await use("write_file", input)).toMatchObject({ ok: false });
    }
    expect(existsSync(join(root, "b"))).toBe(false);
  });

  it("replaces a text that is there exactly once, as it was given", async () => {
    const edit = (old_text: unknown, new_text: unknown, more = {}) =>
      use("edit_file", { path: "src/a.txt", old_text, new_text, ...more });
    expect(await edit("two", "$& $1 $$")).toMatchObject({ ok: true });
    expect(at("src/a.txt")).toBe("one\n$& $1 $$\nthree\n");
    expect(await edit("e", "E")).toMatchObject({ ok: false, text: expect.stringContaining("3 times") });
    expect(await edit("e", "E", { replace_all: true })).toMatchObject({ ok: true });
    expect(at("src/a.txt")).toBe("onE\n$& $1 $$\nthrEE\n");
    for (const [old, next] of [
      ["zzz", "x"],
      ["", "x"],
      ["onE", "onE"],
      [1, "x"],
      ["onE", null],
    ]) {
      expect(await edit(old, next)).toMatchObject({ ok: false });
    }
  });

  it("keeps Windows line ends, and does not touch what is no UTF-8", async () => {
    put("w.txt", "\uFEFFa\r\nb\r\nc\r\n");
    expect(await use("edit_file", { path: "w.txt", old_text: "a\nb", new_text: "a\nx\ny" })).toMatchObject({
      ok: true,
    });
    expect(at("w.txt")).toBe("\uFEFFa\r\nx\r\ny\r\nc\r\n");
    const latin = Buffer.from([0x61, 0xe9, 0x62]);
    put("l.txt", latin);
    expect(await use("edit_file", { path: "l.txt", old_text: "a", new_text: "b" })).toMatchObject({
      ok: false,
    });
    expect(readFileSync(join(root, "l.txt")).equals(latin)).toBe(true);
  });
});

it("has no other tools, and never says where the folder is", async () => {
  expect(FILE_TOOLS.map(({ name }) => name)).toEqual([
    ...["read_file", "list_files", "search_text", "write_file", "edit_file"],
  ]);
  for (const tool of ["exec_command", "constructor", "__proto__", "", "delete_file"]) {
    expect(await use(tool, { path: "src/a.txt" })).toEqual({ ok: false, text: "There is no such tool." });
  }
  removeFolder(root);
  expect(await use("read_file", { path: "src/a.txt" })).toEqual({
    ok: false,
    text: "The app could not do this.",
  });
});

// A special file could block the whole app.
it.runIf(process.platform !== "win32")("does not open what is no ordinary file", async () => {
  execFileSync("mkfifo", [join(root, "pipe")]);
  linkSync(join(root, "src/a.txt"), join(root, "same.txt"));
  expect(await use("read_file", { path: "pipe" })).toMatchObject({ ok: false });
  expect(await use("write_file", { path: "pipe", content: "x" })).toMatchObject({ ok: false });
  expect((await use("search_text", { text: "two" })).text).toContain("same.txt:2");
});
