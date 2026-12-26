// Runs a command-line tool briefly, to see whether it is installed, starts, and which version it is.
import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { startProgram, type ToolSettings } from "../claude.ts";
import { executablePath } from "../exec-path.ts";
import { killTree } from "../process-tree.ts";
import type { AgentAdapter } from "./adapter.ts";

const TIME_LIMIT_MS = 10_000;
// A version or a sign-in answer is short. What a program prints beyond this is dropped.
const MAX_OUTPUT_CHARS = 16 * 1024;
// Digits and dots only, so nothing else a program prints can travel on with it.
const VERSION = /(?<![\d.])\d{1,4}\.\d{1,4}\.\d{1,5}(?!\.?\d)/;

export const NOT_INSTALLED = "it is not installed";
export const NO_ANSWER = "it did not answer the version check";

export type BriefRun =
  | { kind: "not_installed" }
  | { kind: "no_answer" } // could not be started, or ran out of time
  | { kind: "ended"; code: number | null; output: string; errors: string }; // what it printed is untrusted

export async function runBriefly(
  program: string,
  args: string[],
  timeLimitMs = TIME_LIMIT_MS,
  signal?: AbortSignal, // the app is closing: ends the program, and starts none after that
  { settings, prefixArgs }: { settings?: ToolSettings; prefixArgs?: string[] } = {},
): Promise<BriefRun> {
  if (signal?.aborted) return { kind: "no_answer" };
  let file: string;
  try {
    file = executablePath(program);
  } catch {
    return { kind: "not_installed" };
  }
  // A full path, or one remembered from an earlier look, may have gone since.
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- from executablePath, only looked at
  if (!existsSync(file)) return { kind: "not_installed" };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let end = () => {};
  try {
    // Runs in the program's own folder: a project folder could hold settings that change what it does.
    const run = startProgram({ cwd: dirname(file), launch: () => ({ args }), settings }, file, {
      prefixArgs,
    });
    let output = "";
    run.child.stdout?.on("data", (chunk: string) => {
      if (output.length < MAX_OUTPUT_CHARS) output += chunk.slice(0, MAX_OUTPUT_CHARS - output.length);
    });
    let exited = false; // the process id may already belong to another program
    run.child.on("exit", () => (exited = true));
    const cutOff = new Promise<BriefRun>((resolve) => {
      end = () => {
        resolve({ kind: "no_answer" });
        if (!exited && run.child.pid !== undefined) killTree(run.child.pid);
      };
      timer = setTimeout(end, timeLimitMs);
      signal?.addEventListener("abort", end);
    });
    const ended = run.done.then(
      ({ code, stderr }): BriefRun => ({ kind: "ended", code, output, errors: stderr }),
      (): BriefRun => ({ kind: "no_answer" }),
    );
    return await Promise.race([ended, cutOff]);
  } catch {
    return { kind: "no_answer" };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", end);
  }
}

export const versionIn = (output: string): string | null => VERSION.exec(output)?.[0] ?? null;

// Null when the tool works, otherwise a short reason. The reason is shown to the user, so it holds
// no path and nothing the program printed.
export async function checkInstalled(
  { program, versionArgs }: Pick<AgentAdapter, "program" | "versionArgs">,
  timeLimitMs = TIME_LIMIT_MS,
  signal?: AbortSignal,
): Promise<string | null> {
  const run = await runBriefly(program, versionArgs, timeLimitMs, signal);
  if (run.kind === "not_installed") return NOT_INSTALLED;
  return run.kind === "ended" && run.code === 0 ? null : NO_ANSWER;
}
