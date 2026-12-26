/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by this test */
import { describe, expect, test, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { endLeftover, fixture, makeTempDir } from "./test-helpers.ts";
import { checksEnv, runChecks } from "./run-checks.ts";
import { removeFolder } from "../remove-folder.ts";

const run = (mode: string, extra: string[] = [], timeoutMs = 20_000) =>
  runChecks(import.meta.dirname, { command: process.execPath, args: [fixture, mode, ...extra], timeoutMs });

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  return !isLinuxZombie(pid);
}

// On Linux a killed process stays in the process table as a "zombie" until its parent collects it.
// An orphan's new parent is pid 1, which in some containers takes seconds to do that. Signal 0 still
// succeeds on a zombie, although it is dead: it runs no code and holds no files or memory.
function isLinuxZombie(pid: number): boolean {
  if (process.platform !== "linux") return false;
  try {
    // Format: pid (name) state ... The name may itself contain ")", so look after the last one.
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2).startsWith("Z");
  } catch (err) {
    // Collected between the signal and this read, so gone too. Any other error proves nothing.
    const code = (err as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ESRCH";
  }
}

describe("runChecks", () => {
  test("the checks get no password of a proxy", () => {
    const env = {
      HTTP_PROXY: "http://me:p@ss@proxy.example:8080",
      https_proxy: "me:pass@proxy.example:8080",
      HTTPS_PROXY: "http://proxy.example:8080",
      NO_PROXY: "localhost",
      PATH: "/a@b",
    };
    expect(checksEnv(env)).toMatchObject({
      HTTP_PROXY: "http://proxy.example:8080",
      https_proxy: "proxy.example:8080",
      HTTPS_PROXY: "http://proxy.example:8080",
      NO_PROXY: "localhost",
      PATH: "/a@b",
    });
  });

  test("exit 0 passes", async () => {
    const r = await run("pass");
    expect(r).toMatchObject({ passed: true, exitCode: 0, timedOut: false });
    expect(r.outputTail).toContain("all good");
  });

  test("exit 1 fails and keeps the output", async () => {
    const r = await run("fail");
    expect(r).toMatchObject({ passed: false, exitCode: 1, timedOut: false });
    expect(r.outputTail).toContain("lint exploded");
  });

  test("secrets are redacted in the output tail", async () => {
    const r = await run("secret");
    expect(r.outputTail).not.toContain("abcd1234secretvalue");
    expect(r.outputTail).not.toContain("ABCDEFGHIJKLMNOP");
    expect(r.outputTail).toContain("[REDACTED]");
  });

  test("a missing program fails cleanly", async () => {
    const r = await runChecks(import.meta.dirname, { command: "definitely-not-a-program-xyz", args: [] });
    expect(r.passed).toBe(false);
    expect(r.outputTail).toContain("failed to start");
  });

  test("a leftover child holding the pipes does not stall a finished run", async () => {
    const dir = makeTempDir("pipes-");
    const pidFile = join(dir, "pid");
    try {
      const started = Date.now();
      // A time limit that the slow look on Windows (below) cannot use up.
      const r = await run("leftover", [pidFile], 60_000);
      expect(r).toMatchObject({ passed: true, exitCode: 0, timedOut: false });
      // Windows cannot end the child once the first process has ended; elsewhere the group kill does.
      const isWindows = process.platform === "win32";
      expect(r.mayStillRun).toBe(isWindows);
      // Windows looks through the process list with PowerShell, which can take many seconds. The child
      // lives for two minutes, so this still shows that the run did not wait for it.
      expect(Date.now() - started).toBeLessThan(isWindows ? 60_000 : 10_000);
      const pid = Number(readFileSync(pidFile, "utf8"));
      await expect.poll(() => alive(pid), { timeout: 5000 }).toBe(isWindows);
    } finally {
      endLeftover(pidFile);
      rmSync(dir, { recursive: true, force: true });
    }
  }, 90_000);

  // It left the process group and has none of the variables of the checks, so it cannot be ended. It
  // writes to the output until that fails, which shows that the app has let go of the pipe.
  test("after giving up on a leftover its output pipes are closed", async () => {
    const dir = makeTempDir("held");
    try {
      const closed = join(dir, "closed");
      const held = `process.stdout.on("error", () => {
          require("node:fs").writeFileSync(${JSON.stringify(closed)}, ""); process.exit(); });
        setInterval(() => process.stdout.write("."), 100);
        setTimeout(() => process.exit(), 20000);`;
      const code = `require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(held)}],
        { stdio: "inherit", detached: true, cwd: require("node:os").tmpdir(), env: { SystemRoot: process.env.SystemRoot } }).unref();`;
      const r = await runChecks(dir, { command: process.execPath, args: ["-e", code] });
      expect(r.mayStillRun).toBe(true);
      await expect.poll(() => existsSync(closed), { timeout: 5000 }).toBe(true);
    } finally {
      removeFolder(dir);
    }
  });

  // It holds nothing of the run, so only the end of the process group, or of its session, finds it.
  test
    .skipIf(process.platform === "win32")
    .each([
      ["in the background", false],
      ...(process.platform === "linux" ? [["in its own session", true] as const] : []),
    ] as const)("a program left %s is ended, and that is no failure", async (_, detached) => {
    const dir = makeTempDir("left");
    try {
      const pidFile = join(dir, "pid");
      const code = `const child = require("node:child_process").spawn(process.execPath,
        ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", detached: ${detached} });
        child.unref(); require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));`;
      const started = Date.now();
      const r = await runChecks(dir, { command: process.execPath, args: ["-e", code] });
      expect(r).toMatchObject({ passed: true, mayStillRun: false });
      expect(Date.now() - started).toBeLessThan(5000);
      const pid = Number(readFileSync(pidFile, "utf8"));
      await expect.poll(() => alive(pid), { timeout: 5000 }).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a hanging run times out and its whole process tree is killed", async () => {
    const tmpRoot = join(import.meta.dirname, "..", "..", "..", "..", ".tmp");
    mkdirSync(tmpRoot, { recursive: true });
    const dir = mkdtempSync(join(tmpRoot, "hang-"));
    try {
      const pidFile = join(dir, "pid");
      const running = run("hang", [pidFile], 1500);
      const readPid = () => (existsSync(pidFile) ? Number(readFileSync(pidFile, "utf8")) : 0);
      const grandchild = await vi.waitUntil(readPid, { timeout: 1400, interval: 20 });
      // Proves alive() can see it running, so the check after the kill means something.
      expect(alive(grandchild)).toBe(true);
      const r = await running;
      expect(r).toMatchObject({ passed: false, timedOut: true });
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(alive(grandchild)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a stop ends the whole process tree and never counts as a pass", async () => {
    const dir = makeTempDir("stop-");
    try {
      const pidFile = join(dir, "pid");
      const stopper = new AbortController();
      const command = { command: process.execPath, args: [fixture, "hang", pidFile] };
      const running = runChecks(import.meta.dirname, { ...command, signal: stopper.signal });
      const readPid = () => (existsSync(pidFile) ? Number(readFileSync(pidFile, "utf8")) : 0);
      const grandchild = await vi.waitUntil(readPid, { timeout: 10_000, interval: 20 });
      expect(alive(grandchild)).toBe(true);
      stopper.abort();
      expect(await running).toMatchObject({ passed: false, timedOut: false, mayStillRun: false });
      await vi.waitUntil(() => !alive(grandchild), { timeout: 5000 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a stop before the start runs nothing; one after a pass changes nothing", async () => {
    const stopper = new AbortController();
    const command = { command: process.execPath, args: [fixture, "pass"], signal: stopper.signal };
    const passed = await runChecks(import.meta.dirname, command);
    stopper.abort();
    expect(passed.passed).toBe(true);
    const never = await runChecks(import.meta.dirname, command);
    expect(never).toMatchObject({ passed: false, exitCode: null, outputTail: "stopped", mayStillRun: false });
  });
});
