import { afterEach, test, vi } from "vitest";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createLineSplitter, MAX_LINE_CHARS, summarize } from "./stream.ts";
import {
  buildArgs,
  cleanEnv,
  MAX_ARGV_PROMPT_CHARS,
  MAX_STDERR_CHARS,
  promptGoesOnStdin,
  startClaude,
} from "./claude.ts";
import { descendants } from "./process-tree.ts";

test("splitter handles lines split across chunks", () => {
  const s = createLineSplitter();
  assert.deepEqual(s.push('{"type":"sys'), []);
  assert.deepEqual(s.push('tem"}\r\n{"type":"res'), [{ type: "system" }]);
  assert.deepEqual(s.push('ult"}'), []);
  assert.deepEqual(s.flush(), [{ type: "result" }]);
});

test("splitter keeps bad lines aside instead of crashing", () => {
  const s = createLineSplitter();
  assert.deepEqual(s.push('not json\n[1,2]\n{"type":"ok"}\n'), [{ type: "ok" }]);
  assert.deepEqual(s.badLines, ["not json", "[1,2]"]);
});

test("splitter keeps only the last few bad lines, each cut short", () => {
  const s = createLineSplitter();
  for (let i = 0; i < 30; i++) s.push(`junk ${i} ${"x".repeat(5000)}\n`);
  assert.equal(s.badLines.length, 20);
  assert.ok(s.badLines[0]!.startsWith("junk 10 "));
  assert.ok(s.badLines.every((line) => line.length <= 1000));
});

test("splitter drops an over-long line in one chunk, counts it and keeps reading", () => {
  const s = createLineSplitter(100);
  const long = JSON.stringify({ type: "big", text: "x".repeat(200) });
  assert.deepEqual(s.push(`{"type":"a"}\n${long}\n{"type":"b"}\n`), [{ type: "a" }, { type: "b" }]);
  assert.equal(s.droppedLines(), 1);
  assert.deepEqual(s.badLines, []);
});

test("splitter drops an over-long line that arrives in many chunks without holding it", () => {
  const s = createLineSplitter(100);
  assert.deepEqual(s.push('{"type":"big","text":"'), []);
  for (let i = 0; i < 50; i++) assert.deepEqual(s.push("y".repeat(30)), []);
  assert.equal(s.droppedLines(), 1); // counted once, as soon as it is too long
  assert.deepEqual(s.push('"}\n{"type":"after"}\n'), [{ type: "after" }]);
  assert.equal(s.droppedLines(), 1);
  // A line of exactly the limit is still fine.
  const exact = `{"type":"c","t":"${"z".repeat(100 - 19)}"}`;
  assert.equal(exact.length, 100);
  assert.deepEqual(s.push(`${exact}\n`), [{ type: "c", t: "z".repeat(81) }]);
  // An over-long line with no newline at the end is dropped by flush too.
  s.push("q".repeat(60));
  s.push("q".repeat(60));
  assert.deepEqual(s.flush(), []);
  assert.equal(s.droppedLines(), 2);
});

test("startClaude drops a 1 MB+ stream line, keeps reading, and keeps only the last 64 KB of stderr", async () => {
  const dir = mkdtempSync(join(tmpdir(), "claude-cap-"));
  try {
    // A stand-in program: one huge line, then a normal event, and ~200 KB of stderr ending in "END".
    const script = join(dir, "noisy.mjs");
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- temp path made by this test
    writeFileSync(
      script,
      [
        `process.stdout.write(JSON.stringify({ type: "huge", text: "x".repeat(${MAX_LINE_CHARS} + 10) }) + "\\n");`,
        `process.stdout.write(JSON.stringify({ type: "result", result: "ok" }) + "\\n");`,
        `process.stderr.write("e".repeat(200 * 1024) + "END");`,
      ].join("\n"),
    );
    const handle = startClaude({ prompt: "hi", cwd: dir }, process.execPath, { prefixArgs: [script] });
    const { code, stderr } = await handle.done;
    assert.equal(code, 0);
    assert.deepEqual(
      handle.events.map((e) => e.type),
      ["result"],
    );
    assert.equal(handle.droppedLines(), 1);
    assert.equal(stderr.length, MAX_STDERR_CHARS);
    assert.ok(stderr.endsWith("eEND"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("summarize reads session id and result", () => {
  const sum = summarize([
    { type: "system", subtype: "init", session_id: "abc" },
    { type: "result", result: "pineapple", is_error: false, session_id: "abc", total_cost_usd: 0.01 },
  ]);
  assert.equal(sum.sessionId, "abc");
  assert.equal(sum.resultText, "pineapple");
  assert.equal(sum.isError, false);
  assert.equal(sum.costUsd, 0.01);
});

test("summarize copes with a killed run (no result event)", () => {
  const sum = summarize([{ type: "system", subtype: "init", session_id: "abc" }]);
  assert.equal(sum.sessionId, "abc");
  assert.equal(sum.resultText, null);
});

test("buildArgs puts the prompt after -- so it can't act as a flag", () => {
  const args = buildArgs({ prompt: "--dangerously-skip-permissions", cwd: "." });
  assert.deepEqual(args.slice(-2), ["--", "--dangerously-skip-permissions"]);
});

test("buildArgs adds the sandbox flags before -- only when sandboxed", () => {
  const on = buildArgs({ prompt: "x", cwd: ".", sandboxed: true });
  const end = on.indexOf("--");
  for (const flag of ["--restricted", "--strict-mcp-config"]) {
    assert.ok(on.indexOf(flag) !== -1 && on.indexOf(flag) < end, flag);
  }
  // --restricted already ignores every settings file; naming a source could switch one back on.
  assert.ok(!on.includes("--setting-sources"));
  const off = buildArgs({ prompt: "x", cwd: "." });
  for (const flag of ["--restricted", "--strict-mcp-config"]) {
    assert.ok(!off.includes(flag), flag);
  }
});

test("no run in the sandbox leaves Claude Code's own copy of the conversation behind", () => {
  for (const talkOnly of [false, true]) {
    const args = buildArgs({ prompt: "x", cwd: ".", sandboxed: true, talkOnly });
    assert.equal(args.filter((a) => a === "--no-session-persistence").length, 1);
    assert.ok(args.indexOf("--no-session-persistence") < args.indexOf("--"));
  }
});

test("buildArgs passes only the acceptEdits permission mode, and none unless asked", () => {
  const args = buildArgs({ prompt: "x", cwd: ".", permissionMode: "acceptEdits" });
  const at = args.indexOf("--permission-mode");
  assert.equal(args[at + 1], "acceptEdits");
  assert.ok(at !== -1 && at < args.indexOf("--"));
  assert.ok(!buildArgs({ prompt: "x", cwd: "." }).includes("--permission-mode"));
  for (const mode of ["bypassPermissions", "auto", "dontAsk", ""]) {
    const permissionMode = mode as "acceptEdits";
    assert.throws(() => buildArgs({ prompt: "x", cwd: ".", permissionMode }), /acceptEdits/, mode);
  }
});

test("buildArgs blocks Claude Code's own session-to-session messaging on every kind of run", () => {
  const runs = {
    builder: { prompt: "x", cwd: "." },
    sandboxed: { prompt: "x", cwd: ".", sandboxed: true, tools: ["Read"] },
    resumed: { prompt: "x", cwd: ".", resumeSessionId: "12345678-1234-1234-1234-123456789abc" },
    longPrompt: { prompt: "y".repeat(MAX_ARGV_PROMPT_CHARS + 1), cwd: "." },
    // A prompt that looks like the flag must not count as, or replace, the real one.
    trickyPrompt: { prompt: '--settings={"crossSessionInbound":"accept"}', cwd: "." },
  };
  for (const [name, opts] of Object.entries(runs)) {
    const args = buildArgs(opts);
    const end = args.indexOf("--");
    const flags = end === -1 ? args : args.slice(0, end);
    assert.equal(flags.filter((a) => a.startsWith("--settings")).length, 1, name);
    assert.deepEqual(
      JSON.parse(flags[flags.indexOf("--settings") + 1]!),
      { crossSessionInbound: "refuse", permissions: { deny: ["SendMessage", "ListAgents"] } },
      name,
    );
    assert.equal(flags[flags.indexOf("--disallowedTools") + 1], "SendMessage,ListAgents", name);
  }
});

test("buildArgs leaves a long prompt off the command line (it goes on stdin)", () => {
  const long = "y".repeat(MAX_ARGV_PROMPT_CHARS + 1);
  assert.equal(promptGoesOnStdin(long), true);
  const args = buildArgs({ prompt: long, cwd: "." });
  assert.ok(!args.includes(long) && !args.includes("--"));
  assert.equal(promptGoesOnStdin("y".repeat(MAX_ARGV_PROMPT_CHARS)), false);
});

test("buildArgs rejects a resume id that is not a UUID", () => {
  assert.throws(() => buildArgs({ prompt: "x", cwd: ".", resumeSessionId: "--evil" }));
  const ok = buildArgs({ prompt: "x", cwd: ".", resumeSessionId: "12345678-1234-1234-1234-123456789abc" });
  assert.ok(ok.includes("--resume"));
});

test("cleanEnv passes only allow-listed variables and turns off current-folder program lookup", () => {
  const env = cleanEnv({
    Path: "p",
    PATHEXT: ".EXE",
    USERPROFILE: "C:\\Users\\u",
    APPDATA: "a",
    LOCALAPPDATA: "l",
    HOME: "h",
    LC_ALL: "C",
    "ProgramFiles(x86)": "pf",
    CLAUDECODE: "1",
    CLAUDE_CODE_MESSAGING_TOKEN: "t",
    ANTHROPIC_API_KEY: "k",
    GH_TOKEN: "g",
    GITHUB_TOKEN: "g",
    AWS_SECRET_ACCESS_KEY: "s",
    NODE_OPTIONS: "--require evil.js",
    GIT_DIR: "elsewhere",
    SOME_SERVICE_PASSWORD: "x",
    CLAUDE_CODE_OAUTH_TOKEN: "secret",
    CLAUDE_CODE_GIT_BASH_PATH: "C:\\Git\\bin\\bash.exe",
    XDG_CONFIG_HOME: "x",
  });
  assert.deepEqual(env, {
    CLAUDE_CODE_GIT_BASH_PATH: "C:\\Git\\bin\\bash.exe",
    XDG_CONFIG_HOME: "x",
    Path: "p",
    PATHEXT: ".EXE",
    USERPROFILE: "C:\\Users\\u",
    APPDATA: "a",
    LOCALAPPDATA: "l",
    HOME: "h",
    LC_ALL: "C",
    "ProgramFiles(x86)": "pf",
    NoDefaultCurrentDirectoryInExePath: "1",
  });
});

const fake = fileURLToPath(new URL("./runner/fixtures/fake-claude.mjs", import.meta.url));
const fixture = (name: string) => fileURLToPath(new URL(`./runner/fixtures/${name}`, import.meta.url));

afterEach(() => {
  vi.unstubAllEnvs();
});

test("the agent never gets API keys or tokens from our environment", async () => {
  vi.stubEnv("ANTHROPIC_API_KEY", "not-a-real-key");
  vi.stubEnv("GH_TOKEN", "not-real");
  vi.stubEnv("NODE_OPTIONS", "--no-warnings");
  const dir = mkdtempSync(join(tmpdir(), "claude-env-"));
  try {
    const envFile = join(dir, "env.json");
    const handle = startClaude({ prompt: "hi", cwd: dir }, process.execPath, {
      prefixArgs: [fake, "--fixture", fixture("secret.jsonl"), "--record-env", envFile],
    });
    await handle.done;
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- temp path made by this test
    const got = JSON.parse(readFileSync(envFile, "utf8")) as { names: string[]; noDefault: string | null };
    const upper = got.names.map((n) => n.toUpperCase());
    for (const name of ["ANTHROPIC_API_KEY", "GH_TOKEN", "NODE_OPTIONS"])
      assert.ok(!upper.includes(name), name);
    assert.ok(upper.includes("PATH"));
    assert.equal(got.noDefault, "1");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a short prompt goes on the command line, a long one on stdin", async () => {
  const dir = mkdtempSync(join(tmpdir(), "claude-stdin-"));
  try {
    for (const prompt of ["short prompt", `long ${"z".repeat(MAX_ARGV_PROMPT_CHARS)} end`]) {
      const argsFile = join(dir, "args.json");
      const stdinFile = join(dir, "stdin.txt");
      const handle = startClaude({ prompt, cwd: dir }, process.execPath, {
        prefixArgs: [
          fake,
          "--fixture",
          fixture("secret.jsonl"),
          "--record-args",
          argsFile,
          "--record-stdin",
          stdinFile,
        ],
      });
      assert.equal((await handle.done).code, 0);
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- temp path made by this test
      const args = JSON.parse(readFileSync(argsFile, "utf8")) as string[];
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- temp path made by this test
      const stdin = readFileSync(stdinFile, "utf8");
      if (prompt.length > MAX_ARGV_PROMPT_CHARS) {
        assert.equal(stdin, prompt);
        assert.ok(!args.includes(prompt));
      } else {
        assert.equal(args.at(-1), prompt);
        assert.equal(stdin, "");
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a program that cannot start throws a message without the prompt in it", () => {
  // A NUL byte makes Node refuse the arguments; its own message would quote them.
  assert.throws(
    () => startClaude({ prompt: "my-private-prompt\0", cwd: "." }, process.execPath),
    (err: Error) => /could not start/.test(err.message) && !err.message.includes("my-private-prompt"),
  );
  assert.throws(
    () => startClaude({ prompt: "x", cwd: "." }, "this-program-does-not-exist-xyz"),
    /not found in any absolute PATH folder/,
  );
});

test("startClaude keeps only the init and result events in memory, and counts them all", async () => {
  const handle = startClaude({ prompt: "hi", cwd: "." }, process.execPath, {
    prefixArgs: [fake, "--fixture", fixture("write-file.jsonl")],
  });
  await handle.done;
  assert.deepEqual(
    handle.events.map((e) => `${e.type}/${String(e.subtype)}`),
    ["system/init", "result/success"],
  );
  assert.equal(handle.eventCount(), 5);
  assert.equal((await handle.waitFor("result")).type, "result");
});

test("startClaude ends after the grace time when a background process keeps its output open", async () => {
  const dir = mkdtempSync(join(tmpdir(), "claude-grace-"));
  const pidFile = join(dir, "sharer.pid");
  try {
    const began = Date.now();
    // cwd "." so the background process does not hold the temp folder open (Windows would not delete it).
    const handle = startClaude({ prompt: "hi", cwd: "." }, process.execPath, {
      prefixArgs: [fake, "--fixture", fixture("write-file.jsonl"), "--spawn-sharer", pidFile],
      pipeGraceMs: 300,
    });
    const { code } = await handle.done;
    assert.equal(code, 0);
    assert.ok(Date.now() - began < 5_000);
    assert.equal(summarize(handle.events).resultText, "done");
  } finally {
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- temp path made by this test
      process.kill(Number(readFileSync(pidFile, "utf8")));
    } catch {
      // already gone
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test("descendants walks the whole tree", () => {
  const procs = [
    { pid: 1, parentPid: 0, name: "root" },
    { pid: 2, parentPid: 1, name: "a" },
    { pid: 3, parentPid: 2, name: "b" },
    { pid: 4, parentPid: 9, name: "other" },
  ];
  assert.deepEqual(
    descendants(procs, 1).map((p) => p.pid),
    [1, 2, 3],
  );
});
