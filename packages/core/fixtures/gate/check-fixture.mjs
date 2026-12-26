/* eslint-disable security/detect-non-literal-fs-filename -- pid file path is given by the test */
// Stand-in for `npm run check` in gate tests.
// Usage: node check-fixture.mjs <pass|fail|secret|hang|leftover> [pidFile]
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import process from "node:process";
import { setInterval } from "node:timers";

const [mode, pidFile] = process.argv.slice(2);

if (mode === "pass") {
  process.stdout.write("all good\n");
} else if (mode === "fail") {
  process.stderr.write("lint exploded\n");
  process.exitCode = 1;
} else if (mode === "secret") {
  process.stdout.write("token=abcd1234secretvalue and sk-ant-api03-ABCDEFGHIJKLMNOP\n");
} else if (mode === "isolated") {
  // Passes only in a fresh checkout: the task worktree has an ignored node_modules/local.txt.
  // Then it tries to poison node_modules, which must not reach the task worktree.
  if (existsSync("node_modules/local.txt")) process.exit(1);
  mkdirSync("node_modules", { recursive: true });
  writeFileSync("node_modules/poison.txt", "x");
  process.stdout.write("isolated\n");
} else if (mode === "leftover") {
  // Exits 0 at once but leaves a child holding the output pipes open.
  // It ends by itself after two minutes, in case a test cannot end it.
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 120_000)"], {
    stdio: "inherit",
    // Windows ends a child that is not detached together with its parent, so nothing would be left.
    detached: process.platform === "win32",
    windowsHide: true,
    // Windows cannot remove a folder that a running program works in.
    cwd: tmpdir(),
  });
  if (pidFile) writeFileSync(pidFile, String(child.pid));
  child.unref();
} else if (mode === "hang") {
  // A grandchild, so the test can prove the whole tree was killed.
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  if (pidFile) writeFileSync(pidFile, String(child.pid));
  process.stdout.write("hanging\n");
  setInterval(() => {}, 1000);
} else {
  process.exitCode = 2;
}
