// The git calls that talk to GitHub. They run in a clean repository of the app's own, never in the user's
// project, so that nothing a check wrote into the project's settings can change where the work goes. The
// user is signed in through GitHub's own tool gh: git asks it, and the app never sees or stores a token.
import { spawn } from "node:child_process";
import { cleanEnv } from "../claude.ts";
import { executablePath, resolveExecutable } from "../exec-path.ts";
import { killTree } from "../process-tree.ts";

export type NetResult = { code: number | null; output: string; errors: string };

const LIMIT_MS = 5 * 60_000;
const MAX_OUTPUT = 64 * 1024;

// Git runs the helper through a shell. The path is that of gh itself, never text from outside.
function helperFor(gh: string): string | null {
  try {
    const file = executablePath(gh).replaceAll("\\", "/");
    return file.includes("'") ? null : `!'${file}' auth git-credential`;
  } catch {
    return null;
  }
}

export type NetGit = {
  hooksDir: string; // empty, so that no hook runs
  gh: string;
  protocol: string; // "https"; "file" in tests
  signal: AbortSignal; // the app is closing
};

export function netGit(args: string[], { hooksDir, gh, protocol, signal }: NetGit): Promise<NetResult> {
  const helper = helperFor(gh);
  const config = [
    `core.hooksPath=${hooksDir}`,
    "core.fsmonitor=false",
    "core.askPass=",
    // First empty: none of the helpers from other settings is used, only gh.
    "credential.helper=",
    ...(helper === null ? [] : [`credential.helper=${helper}`]),
    "gc.auto=0",
    "maintenance.auto=false",
    "push.followTags=false",
    "push.recurseSubmodules=no",
  ].flatMap((setting) => ["-c", setting]);
  const env = {
    ...cleanEnv(process.env),
    // Never a question in the terminal or in a window: without a sign-in git just fails.
    GIT_TERMINAL_PROMPT: "0",
    GCM_INTERACTIVE: "never",
    GIT_ALLOW_PROTOCOL: protocol,
  };
  return new Promise((resolve) => {
    if (signal.aborted) return resolve({ code: null, output: "", errors: "the app is closing" });
    const child = spawn(resolveExecutable("git"), [...config, ...args], {
      env,
      shell: false,
      windowsHide: true,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    let errors = "";
    child.stdout
      .setEncoding("utf8")
      .on("data", (text: string) => (output = (output + text).slice(-MAX_OUTPUT)));
    child.stderr
      .setEncoding("utf8")
      .on("data", (text: string) => (errors = (errors + text).slice(-MAX_OUTPUT)));
    const end = () => {
      if (child.pid !== undefined && child.exitCode === null) killTree(child.pid);
    };
    const timer = setTimeout(() => {
      errors += "\nConnection timed out";
      end();
    }, LIMIT_MS);
    signal.addEventListener("abort", end);
    const done = (code: number | null) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", end);
      resolve({ code, output, errors });
    };
    child.on("error", () => done(null));
    child.on("close", done);
  });
}
