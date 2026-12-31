import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { isCode, parseDiff, readNotes, sendBackText, type DiffFile, type LineNote } from "./diff.ts";
// @ts-expect-error: a plain JavaScript drawing file
import { diffHtml } from "./diff-view.js";

// Real output of git, from a repository made here.
let dir = "";
const git = (...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
    cwd: dir,
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
  });
const write = (name: string, text: string | Buffer) => writeFileSync(join(dir, name), text);
const numbered = (n: number, word = "line") =>
  Array.from({ length: n }, (_, i) => `${word} ${i + 1}\n`).join("");

let files: DiffFile[] = [];
let raw = "";
const file = (name: string) => files.find((f) => f.name === name)!;
const textsOf = (f: DiffFile, kind: string) => f.rows.filter((r) => r.kind === kind).map((r) => r.text);

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "diff-"));
  git("init", "-q");
  write("gone.txt", "bye\n");
  write("old name.txt", numbered(8));
  write("run.sh", "echo\n");
  write("logo.bin", Buffer.from([0, 1, 2, 0]));
  write("two parts.js", `function top() {\n${numbered(30)}}\n`);
  write("end.txt", "a\nb");
  write("plus.txt", "keep\n-- old\n");
  write("crlf.txt", "one\r\ntwo\r\n");
  git("add", "-A");
  git("commit", "-qm", "first");

  rmSync(join(dir, "gone.txt"));
  git("mv", "old name.txt", "new name.txt");
  write("logo.bin", Buffer.from([0, 9, 9, 0]));
  write(
    "two parts.js",
    `function top() {\n${numbered(30).replace("line 3\n", "three\n").replace("line 27\n", "line 27\nmore\n")}}\n`,
  );
  write("end.txt", "a\nc");
  write("plus.txt", "keep\n++ new\ndiff --git a/x b/x\n@@ -1 +1 @@\n");
  write("crlf.txt", "one\r\n2\r\n");
  write("fresh.txt", "hello\n");
  write("empty.txt", "");
  write("ü.txt", "hi\n");
  git("add", "-A");
  git("update-index", "--chmod=+x", "run.sh"); // Windows has no such thing on the disk
  raw = git("diff", "--cached", "-M", "--no-color");
  files = parseDiff(raw);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("real output of git", () => {
  test("new, empty, deleted and renamed files are said in plain words", () => {
    expect(file("fresh.txt")).toMatchObject({ status: "new", facts: ["New file."], added: 1 });
    expect(file("empty.txt")).toMatchObject({ status: "new", facts: ["New file."], rows: [] });
    expect(file("gone.txt")).toMatchObject({ status: "deleted", facts: ["Deleted file."], removed: 1 });
    expect(file("new name.txt")).toMatchObject({
      status: "renamed",
      facts: ["Its content did not change.", "Renamed from old name.txt."],
      rows: [],
    });
  });

  test("a mode change and a binary file are facts, and no line of git's own stays", () => {
    expect(file("run.sh").facts).toEqual(["Made executable: it can now be run as a program."]);
    expect(file("logo.bin").facts).toEqual(["Binary file: its content cannot be shown."]);
    expect(files.flatMap((f) => textsOf(f, "other"))).toEqual([]);
  });

  test("a name with quotes and letters outside ASCII stays as git writes it", () => {
    expect(files.map((f) => f.name)).toContain('"\\303\\274.txt"');
    // Windows does not allow such a name, so this one is only text here.
    const said = String.raw`"say \"hi\".txt"`;
    const [quoted] = parseDiff(String.raw`diff --git "a/say \"hi\".txt" "b/say \"hi\".txt"`);
    expect(quoted?.name).toBe(said);
  });

  test("several parts have their own line numbers and the name of their function", () => {
    const f = file("two parts.js");
    expect([f.added, f.removed]).toEqual([2, 1]);
    expect(textsOf(f, "hunk")).toEqual(["", "line 24"]);
    const more = f.rows.filter(isCode).find((r) => r.text === "more");
    expect(more).toMatchObject({ kind: "add", oldNo: null, newNo: 29 });
  });

  test("no newline at the end is said for the old file and for the new one", () => {
    expect(textsOf(file("end.txt"), "eof")).toEqual([
      "The old file has no newline at the end.",
      "The file has no newline at the end.",
    ]);
  });

  test("lines that look like git's own are lines like all others", () => {
    const f = file("plus.txt");
    expect(textsOf(f, "add")).toEqual(["++ new", "diff --git a/x b/x", "@@ -1 +1 @@"]);
    expect(textsOf(f, "del")).toEqual(["-- old"]);
  });

  test("line ends of Windows do not end up in the text", () => {
    expect(textsOf(file("crlf.txt"), "add")).toEqual(["2"]);
    const windows = raw.replaceAll("\r\n", "\n").replaceAll("\n", "\r\n");
    expect(parseDiff(windows)).toEqual(files);
  });
});

test("an empty text has no files, and any other text is kept", () => {
  expect(parseDiff("")).toEqual([]);
  expect(parseDiff("(no difference)")[0]!.rows).toEqual([{ kind: "other", text: "(no difference)" }]);
});

test("an unknown line and the app's own notes are never dropped", () => {
  const [f] = parseDiff(
    "diff --git a/x b/x\nsomething new\nold mode 100644\nnew mode 120000\n@@ -1 +1 @@\n+a\n?\n\\ (3 more lines of this file, not shown)",
  );
  expect(textsOf(f!, "other")).toEqual(["something new", "?"]);
  expect(textsOf(f!, "missing")).toEqual(["(3 more lines of this file, not shown)"]);
  expect(f!.facts).toEqual(["It was an ordinary file and is now a link to another place."]);
});

test("a file whose two names differ is named as git names it", () => {
  expect(parseDiff("diff --git a/old.js b/new.js")[0]!.name).toBe("a/old.js b/new.js");
});

// ---- Notes

const note = (more: Partial<LineNote>): LineNote => ({
  file: "index.html",
  fileAt: 0,
  oldNo: null,
  newNo: 12,
  code: "<title>Hello shop and everything else we sell here</title>",
  note: "use a shorter title",
  ...more,
});

test("the notes follow the general note, in the order of the change", () => {
  const second = note({ fileAt: 1, file: "a.js", newNo: null, oldNo: 3, code: "  ", note: "keep\nthis" });
  expect(sendBackText(" Nearly. ", [second, note({})])).toBe(
    'Nearly.\n\nindex.html, line 12 ("<title>Hello shop and everything else we…"): use a shorter title\n' +
      "a.js, line 3 of the old file (empty line): keep\n  this",
  );
  expect(sendBackText("only this", [])).toBe("only this");
  expect(sendBackText("", [note({ code: "a\u0007\tb" })])).toBe(
    'index.html, line 12 ("a b"): use a shorter title',
  );
});

// ---- Drawing

const change = (name: string, lines: number) =>
  `diff --git a/${name} b/${name}\n@@ -0,0 +1,${lines} @@\n${numbered(lines, "+<b>row")}`;

test("no text of a change becomes HTML, and a list comes only with several files", () => {
  const one = diffHtml(change("<i>.js", 2));
  expect(one).not.toMatch(/<b>|<i>\./);
  expect(one).not.toContain("diff-index");
  expect(diffHtml(change("a.js", 1) + change("src/b.js", 1))).toContain("diff-index");
});

test("long files and lock files start folded, and say how much they hold", () => {
  expect(diffHtml(change("big.js", 1240))).toContain("Show 1,240 lines");
  expect(diffHtml(change("package-lock.json", 2))).toContain("Show 2 lines");
  const open = diffHtml(change("big.js", 1240), { folds: new Map([[0, true]]) });
  expect(open.match(/class="diff-line is-add"/g)).toHaveLength(1240);
});

test("notes are offered only when asked for, and one whose line is gone is still shown", () => {
  expect(diffHtml(change("a.js", 2))).not.toContain("diff-add");
  const gone = { ...note({ file: "a.js", newNo: 9, code: "no such line" }), id: 1 };
  const html = diffHtml(change("a.js", 2), { canNote: true, notes: [gone] });
  expect(html.match(/class="diff-add"/g)).toHaveLength(2);
  expect(html.match(/tabindex="0"/g)).toHaveLength(1);
  expect(html).toContain("Notes on lines that are not shown here now");
});

test("notes come back after a reload, and what is no note is left out", () => {
  const note = { id: 3, file: "a.js", fileAt: 0, oldNo: null, newNo: 4, code: "x", note: "Why?" };
  const draft = { ...note, id: 4, note: "" };
  expect(readNotes(JSON.stringify({ notes: [note], draft }))).toEqual({ notes: [note], draft });
  const broken = [7, null, { ...note, id: "3" }, { ...note, note: null }, { ...note, newNo: "4" }];
  expect(readNotes(JSON.stringify({ notes: [...broken, note], draft: 7 }))).toEqual({
    notes: [note],
    draft: null,
  });
  for (const text of [undefined, "", "null", "[]", "{"]) {
    expect(readNotes(text)).toEqual({ notes: [], draft: null });
  }
});

test("a note that is being written is never out of sight, even when its line is gone", () => {
  const draft = { id: 1, file: "gone.js", fileAt: 0, oldNo: null, newNo: 4, code: "x", note: "half <b>" };
  const html: string = diffHtml(change("a.js", 1), { canNote: true, draft });
  expect(html).toContain("gone.js, line 4");
  expect(html).toContain("half &lt;b&gt;</textarea>");
  expect(html.match(/diff-note-box/g)).toHaveLength(1);
});
