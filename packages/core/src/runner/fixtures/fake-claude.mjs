// Stand-in for Claude in tests. Prints a fixture file line by line.
// Options (all before the normal Claude arguments):
//   --fixture <file>   file to print
//   --delay <ms>       pause between lines (default 5)
//   --exit <code>      exit code at the end (default 0)
//   --stderr <text>    text written to stderr
//   --spawn-child <file>  start a long-running child process and write its pid to <file>
//   --record-args <file>  write the arguments Claude would have received (JSON) to <file>
//   --record-stdin <file> write everything received on stdin to <file>
//   --record-env <file>   write the names of the environment variables it got (JSON) to <file>,
//                         plus the value of NoDefaultCurrentDirectoryInExePath
//   --spawn-sharer <file> start a detached background process that shares our stdout (so the
//                         pipe stays open after we exit) and write its pid to <file>. It
//                         makes <file>.alone once we have ended
//   --actions <file>   JSON list of what an agent does before it answers. The first entry whose
//                      "match" text (or every text, if it is a list) is in the arguments or stdin
//                      is used: write {path: text} and link {path: target} work in the current
//                      folder, copy {path: absolute path} copies a file out of it, waitFor waits
//                      until that file exists, exit and hang act like the options here.
//                      once: a file; the entry is skipped if it exists, else it is made.
//                      log: a file that gets one JSON line {cwd, prompt} for every run.
//                      answer: the text of the final answer. child: like --spawn-child
//                      sharer: like --spawn-sharer
//                      allowance: {five_hour: 0.93, seven_day: 0.5, status?: "rejected",
//                      resetsIn?: seconds} prints Claude's rate_limit_event right after the start
//                      line, before waitFor and hang. The numbers are fractions used (0.93 = 93%);
//                      either window may be left out. "rejected" refuses the five_hour window (the
//                      seven_day one if five_hour is left out). Both reset in resetsIn (3600).
//   --hang             after the last line, stay alive until killed
import { Buffer } from "node:buffer";
import { spawn } from "node:child_process";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";
import { setInterval, setTimeout } from "node:timers";

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i === -1 ? fallback : args[i + 1];
};

// eslint-disable-next-line security/detect-non-literal-fs-filename -- path comes from our own test arguments
const lines = readFileSync(opt("--fixture"), "utf8").split(/\r?\n/).filter(Boolean);
const delay = Number(opt("--delay", "5"));
let exitCode = Number(opt("--exit", "0"));
const stderrText = opt("--stderr", "");
let hang = args.includes("--hang");

const recordFile = opt("--record-args", "");
if (recordFile) {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- path given by our own test
  writeFileSync(recordFile, JSON.stringify(args));
}

const stdinFile = opt("--record-stdin", "");
let stdinText = "";
if (stdinFile || args.includes("--actions")) {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  stdinText = Buffer.concat(chunks).toString("utf8");
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- path given by our own test
  if (stdinFile) writeFileSync(stdinFile, stdinText);
}

const envFile = opt("--record-env", "");
if (envFile) {
  const names = Object.keys(process.env);
  const noDefault = process.env.NoDefaultCurrentDirectoryInExePath ?? null;
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- path given by our own test
  writeFileSync(envFile, JSON.stringify({ names, noDefault }));
}

// Goes on for ever. Once we have ended it makes the file `alone`, so that a test can wait for that: on
// Windows, whoever stops us before our end stops it too.
const SHARER = `const [, parent, alone] = process.argv;
  const look = setInterval(() => {
    try { process.kill(Number(parent), 0); } catch { require("fs").writeFileSync(alone, ""); clearInterval(look); }
  }, 20);
  setInterval(() => {}, 1000);`;

function spawnSharer(sharerPidFile) {
  // Like a dev server an agent left running in the background: it outlives us and holds our stdout.
  const args = ["-e", SHARER, String(process.pid), `${sharerPidFile}.alone`];
  const sharer = spawn(process.execPath, args, {
    detached: true,
    shell: false,
    stdio: ["ignore", "inherit", "inherit"],
    windowsHide: true,
  });
  sharer.unref();
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- path given by our own test
  writeFileSync(sharerPidFile, String(sharer.pid));
}
const sharerPidFile = opt("--spawn-sharer", "");
if (sharerPidFile) spawnSharer(sharerPidFile);

function spawnChild(childPidFile) {
  // A grandchild of the test: stop() must kill this one too.
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    shell: false,
    stdio: "ignore",
    windowsHide: true,
  });
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- path given by our own test
  writeFileSync(childPidFile, String(child.pid));
}
const childPidFile = opt("--spawn-child", "");
if (childPidFile) spawnChild(childPidFile);
// The line Claude Code prints about the user's allowance (see real-read.jsonl).
function allowanceLine({ five_hour, seven_day, status = "allowed", resetsIn = 3600 }) {
  const resetsAt = Math.floor(Date.now() / 1000) + resetsIn;
  const type = five_hour === undefined ? "seven_day" : "five_hour";
  const unifiedWindows = {};
  for (const [name, utilization] of Object.entries({ five_hour, seven_day })) {
    if (utilization === undefined) continue;
    // eslint-disable-next-line security/detect-object-injection -- one of the two names above
    unifiedWindows[name] = { utilization, resetsAt, status: name === type ? status : "allowed" };
  }
  const info = { status, resetsAt, rateLimitType: type, isUsingOverage: false, unifiedWindows };
  return JSON.stringify({ type: "rate_limit_event", rate_limit_info: info });
}

let answer;
let printed = 0; // fixture lines already written
const actionsFile = opt("--actions", "");
if (actionsFile) {
  /* eslint-disable security/detect-non-literal-fs-filename -- paths given by our own test */
  const actions = JSON.parse(readFileSync(actionsFile, "utf8"));
  // Without the folder the app lies in: a step called alpha is not meant by "xilus-pre-alpha". On Windows
  // the path also comes with its backslashes doubled, inside JSON.
  const home = join(import.meta.dirname, "../../../../..");
  const withoutHome = (text) => text.replaceAll(home, "").replaceAll(JSON.stringify(home).slice(1, -1), "");
  const texts = [...args, stdinText].map(withoutHome);
  const fits = ({ match, once }) =>
    [match].flat().every((part) => texts.some((text) => text.includes(part))) && !(once && existsSync(once));
  const action = actions.find(fits) ?? {};
  if (action.once) writeFileSync(action.once, "");
  if (action.log) {
    const prompt = stdinText || args.at(-1);
    appendFileSync(action.log, JSON.stringify({ cwd: process.cwd(), prompt }) + "\n");
  }
  if (action.child) spawnChild(action.child);
  if (action.sharer) spawnSharer(action.sharer);
  answer = action.answer;
  if (action.allowance) {
    // The start line comes first, as in a real run.
    process.stdout.write(lines[0] + "\n" + allowanceLine(action.allowance) + "\n");
    printed = 1;
  }
  while (action.waitFor && !existsSync(action.waitFor)) await new Promise((r) => setTimeout(r, 10));
  for (const [path, to] of Object.entries(action.copy ?? {})) copyFileSync(path, to);
  for (const [path, text] of Object.entries(action.write ?? {})) {
    mkdirSync(dirname(path), { recursive: true });
    if (path === ".git") rmSync(path); // hidden on Windows, which refuses to write over it
    writeFileSync(path, text);
  }
  for (const [path, target] of Object.entries(action.link ?? {})) {
    rmSync(path, { force: true });
    symlinkSync(target, path);
  }
  exitCode = action.exit ?? exitCode;
  hang = action.hang ?? hang;
  /* eslint-enable security/detect-non-literal-fs-filename */
}

if (stderrText) process.stderr.write(stderrText);
// Puts the test's own final answer in the fixture's result line.
const withAnswer = (line) => {
  const event = JSON.parse(line);
  return event.type === "result" ? JSON.stringify({ ...event, result: answer }) : line;
};
for (const line of lines.slice(printed)) {
  process.stdout.write((answer === undefined ? line : withAnswer(line)) + "\n");
  await new Promise((r) => setTimeout(r, delay));
}
if (hang)
  setInterval(() => {}, 1000); // keeps the process alive
// Exit only when everything was read: a pipe that is still full would lose the rest.
else process.stdout.write("", () => process.exit(exitCode));
