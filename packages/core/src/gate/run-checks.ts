/* eslint-disable security/detect-non-literal-fs-filename -- path is built from the running node binary */
// Runs the project's check command in a worktree, with a time limit.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { cleanEnv } from "../claude.ts";
import { killMarked, killTree } from "../process-tree.ts";
import { clean, redactSecrets } from "../runner/redact.ts";

export type CheckOptions = {
  command?: string;
  args?: string[];
  timeoutMs?: number;
  // Aborting it ends the checks and everything they started. A stopped check never passes.
  signal?: AbortSignal;
};
export type CheckResult = {
  passed: boolean;
  exitCode: number | null;
  timedOut: boolean;
  outputTail: string;
  // Something the checks started may still be alive: a kill failed, or the output stayed open after
  // it. It says nothing about the work, so it does not change `passed`; the caller must look at it.
  // A program that was left behind and could be ended is not mentioned: it does no harm any more.
  //
  // Not noticed is a program that let go of the output and, on Linux, also has its own process group
  // and none of the variables of the checks; on macOS, has its own process group; on Windows,
  // outlives the checks at all: once they are gone, Windows does not tell what they had started.
  mayStillRun: boolean;
};

const DEFAULT_TIMEOUT_MS = 15 * 60 * 1000;
const CLOSE_GRACE_MS = 3000; // after a kill
const TAIL_CHARS = 4000;

// On Windows npm is npm.cmd, which cannot be started without a shell. So we run
// npm's own JavaScript file with the current Node instead: no shell, no string joining.
export function npmCommand(npmArgs: string[]): { command: string; args: string[] } {
  const npmCli = join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
  if (existsSync(npmCli)) return { command: process.execPath, args: [npmCli, ...npmArgs] };
  if (process.platform === "win32") throw new Error("cannot find npm-cli.js next to node");
  return { command: "npm", args: npmArgs };
}

export const defaultCheckCommand = () => npmCommand(["run", "check"]);

// Every program of one run has this among its environment variables (killMarked in process-tree.ts).
const RUN_VARIABLE = "ACR_CHECK_RUN";

// Ends all that a run left behind. True if nothing is known to be left.
function endLeftovers(pid: number | undefined, mark: string): boolean {
  const isTreeGone = killProcessTree(pid);
  return killMarked(mark) && isTreeGone;
}

// True if the kill of the whole tree is confirmed.
function killProcessTree(pid: number | undefined): boolean {
  if (pid === undefined) return true; // it never started
  try {
    const { status, output } = killTree(pid);
    // On Linux and macOS ESRCH means that the process group is empty: nothing was left to kill.
    // On Windows killTree looks itself whether something is left.
    return status === 0 || (process.platform !== "win32" && output.includes("ESRCH"));
  } catch {
    return false;
  }
}

const PROXY = /^https?_proxy$/i;

// "http://name:password@host:port" without the name and password. A password can hold an "@" itself.
function withoutLogin(proxy: string): string {
  const scheme = /^[a-z][a-z0-9+.-]*:\/\//i.exec(proxy)?.[0] ?? "";
  return scheme + proxy.slice(Math.max(proxy.lastIndexOf("@") + 1, scheme.length));
}

// The checks run code that agents wrote, so they do not get the login of a proxy.
export function checksEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const kept = Object.entries(cleanEnv(env));
  return Object.fromEntries(
    kept.map(([name, value = ""]) => [name, PROXY.test(name) ? withoutLogin(value) : value]),
  );
}

export function runChecks(worktreePath: string, opts: CheckOptions = {}): Promise<CheckResult> {
  const fallback = opts.command === undefined ? defaultCheckCommand() : { command: opts.command, args: [] };
  const command = fallback.command;
  const args = opts.args ?? fallback.args;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  const { signal } = opts;
  if (signal?.aborted) {
    const never = { passed: false, exitCode: null, timedOut: false, mayStillRun: false };
    return Promise.resolve({ ...never, outputTail: "stopped" });
  }

  return new Promise((resolve) => {
    // Keep only a rolling window in memory; the tail is all we report.
    let output = "";
    let timedOut = false;
    let stopped = false;
    let exited = false; // the process id may already belong to another program
    let ending = false;
    let mayStillRun = false;
    let finished = false;
    const finish = (exitCode: number | null) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      // Redact before cutting, so a secret cut in half is not left half visible.
      const tail = clean(redactSecrets(output).slice(-TAIL_CHARS), TAIL_CHARS);
      const passed = exitCode === 0 && !timedOut && !stopped;
      resolve({ passed, exitCode, timedOut, outputTail: tail, mayStillRun });
    };

    const runId = randomUUID();
    const child = spawn(command, args, {
      cwd: worktreePath,
      env: { ...checksEnv(process.env), [RUN_VARIABLE]: runId },
      shell: false,
      windowsHide: true,
      detached: process.platform !== "win32", // own process group, so one kill reaches every child
      stdio: ["ignore", "pipe", "pipe"],
    });
    const collect = (chunk: Buffer) => {
      output = (output + chunk.toString("utf8")).slice(-TAIL_CHARS * 4);
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    child.on("error", (error) => {
      output += `\nfailed to start: ${error.message}`;
      finish(null);
    });
    child.on("close", (code) => {
      // Also after a normal end: a program can go on in the background without holding the output. On
      // Windows this would only fail, because the first process is gone (see mayStillRun).
      const isOver = finished || process.platform === "win32";
      if (!isOver && !endLeftovers(child.pid, `${RUN_VARIABLE}=${runId}`)) mayStillRun = true;
      finish(code);
    });
    // A leftover grandchild can keep the pipes open after the main process exits:
    // give "close" a moment, then stop waiting and clean up the tree.
    child.on("exit", () => {
      exited = true;
      setTimeout(end, 2000).unref();
    });

    // Kills the tree and waits for the output to close, which shows that nothing holds it any more.
    const end = () => {
      if (finished || ending) return;
      ending = true;
      if (!endLeftovers(child.pid, `${RUN_VARIABLE}=${runId}`)) mayStillRun = true;
      // If something keeps the pipes open, do not wait for it forever.
      setTimeout(() => {
        if (finished) return;
        mayStillRun = true;
        // Open pipes would keep Node alive for as long as whatever holds them.
        child.stdout.destroy();
        child.stderr.destroy();
        finish(child.exitCode);
      }, CLOSE_GRACE_MS).unref();
    };
    const timer = setTimeout(() => {
      timedOut = true;
      end();
    }, timeoutMs);
    const stop = () => {
      stopped = true;
      if (!exited) end(); // after an exit, the clean-up above is already on its way
    };
    signal?.addEventListener("abort", stop, { once: true });
  });
}
