// Helpers for stopping an agent and checking nothing was left behind.
// Killing claude.exe alone can leave its child processes running, so we
// kill the whole tree and then verify.
import { spawnSync, type SpawnSyncOptionsWithStringEncoding } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { childEnv, system32Path } from "./exec-path.ts";

export type Proc = { pid: number; parentPid: number; name: string };

// Full paths, so a planted taskkill.exe or powershell.exe in the current folder is never run.
const taskkillPath = () => system32Path("taskkill.exe");
const powershellPath = () => system32Path("WindowsPowerShell", "v1.0", "powershell.exe");

// Starts taskkill or PowerShell. Only tests pass another one, to run without Windows.
export type Run = (
  file: string,
  args: string[],
  options: SpawnSyncOptionsWithStringEncoding,
) => { status: number | null; stdout?: string | null; stderr?: string | null; error?: Error };

// Both calls hold up the whole app, so one that hangs must end. It then has no status: a failure.
const TOOL_LIMIT_MS = 15_000;

// PowerShell 7 sets PSModulePath for itself, and Windows PowerShell 5.1 can fail to load its own
// modules with that value. Without the variable it uses its default.
function powershellEnv(): NodeJS.ProcessEnv {
  const kept = Object.entries(childEnv(process.env)).filter(([key]) => key.toLowerCase() !== "psmodulepath");
  return Object.fromEntries(kept);
}

type Row = { ProcessId: number; ParentProcessId: number; Name: string; Started?: unknown };

// Windows only. `command` is fixed text with no outside input, so building it as a string is safe.
function askPowershell(command: string, platform: NodeJS.Platform, run: Run): Row[] {
  if (platform !== "win32") throw new Error("listProcesses only works on Windows");
  const result = run(powershellPath(), ["-NoProfile", "-NonInteractive", "-Command", command], {
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: 32 * 1024 * 1024,
    env: powershellEnv(),
    timeout: TOOL_LIMIT_MS,
  });
  if (result.error || result.status !== 0) throw new Error(`process list failed: ${outputOf(result)}`);
  return JSON.parse(result.stdout ?? "") as Row[];
}

// Windows only (it reads the process list through PowerShell). The parameters are only passed by tests.
export function listProcesses(platform: NodeJS.Platform = process.platform, run: Run = spawnSync): Proc[] {
  const command =
    "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name | ConvertTo-Json -Compress";
  return askPowershell(command, platform, run).map((r) => ({
    ...{ pid: r.ProcessId, parentPid: r.ParentProcessId, name: r.Name },
  }));
}

// `started`: in milliseconds since 1970; null if Windows does not say it, as for some of its own programs.
export type StartedProc = Proc & { started: number | null };

// The same, also with the time each one was started.
export function listStartedProcesses(
  platform: NodeJS.Platform = process.platform,
  run: Run = spawnSync,
): StartedProc[] {
  const started =
    "@{Name='Started';Expression={if ($_.CreationDate) {([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds()}}}";
  const command = `Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,${started} | ConvertTo-Json -Compress`;
  return askPowershell(command, platform, run).map((r) => ({
    ...{ pid: r.ProcessId, parentPid: r.ParentProcessId, name: r.Name },
    started: typeof r.Started === "number" ? r.Started : null,
  }));
}

// All processes under rootPid (including rootPid itself), from one snapshot.
export function descendants(procs: Proc[], rootPid: number): Proc[] {
  const found: Proc[] = [];
  const queue = [rootPid];
  const seen = new Set<number>();
  while (queue.length > 0) {
    const pid = queue.shift()!;
    if (seen.has(pid)) continue;
    seen.add(pid);
    const self = procs.find((p) => p.pid === pid);
    if (self) found.push(self);
    for (const child of procs.filter((p) => p.parentPid === pid)) queue.push(child.pid);
  }
  return found;
}

const LOOKS = 3;
const BETWEEN_LOOKS_MS = 200;
const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// A program that ends by itself while it is being ended makes taskkill fail, although nothing is left.
// Looks a few times, because an ending program stays in the list for a moment.
// False if it or a program it started is still there, or if that cannot be found out. As after every
// program that ended by itself, what a program in between had started is not found.
// `named` are other programs that must be gone too. `list` is only passed by tests.
export function treeIsGone(pid: number, list: () => Proc[] = listProcesses, named: number[] = []): boolean {
  try {
    for (let look = 1; look <= LOOKS; look++) {
      const now = list();
      if ([pid, ...named].every((root) => descendants(now, root).length === 0)) return true;
      if (look < LOOKS) pause(BETWEEN_LOOKS_MS);
    }
  } catch {
    // Unknown, so not gone.
  }
  return false;
}

// stdout and stderr are null when the program could not start at all, so they are not simply added.
export function outputOf(result: { stdout?: string | null; stderr?: string | null; error?: Error }): string {
  return [result.stdout, result.stderr, result.error?.message]
    .filter((part): part is string => typeof part === "string" && part !== "")
    .join("\n")
    .trim();
}

// `platform`, `run` and `list` are only passed by tests.
export function killTree(
  pid: number,
  platform: NodeJS.Platform = process.platform,
  run: Run = spawnSync,
  list: () => Proc[] = listProcesses,
): { status: number | null; output: string } {
  if (!Number.isInteger(pid) || pid <= 0) throw new Error("invalid pid");
  if (platform !== "win32") return killGroup(pid);
  // /T kills child processes too, /F forces it.
  const result = run(taskkillPath(), ["/PID", String(pid), "/T", "/F"], {
    encoding: "utf8",
    windowsHide: true,
    env: childEnv(process.env),
    timeout: TOOL_LIMIT_MS,
  });
  // Several exit codes (128, 255) also come when the tree ended by itself, so the list decides. Without
  // an exit code taskkill timed out or did not start: that stays a failure.
  const failed = result.status !== 0 && result.status !== null;
  const output = outputOf(result);
  // taskkill names every program it could not end, one on each line. Once its parent is gone, such a
  // program is no longer found from `pid`, so it is looked for by its own number. That is the first one:
  // "PID 7 (child process of PID 5)". The second can be this app itself.
  const named = output.split("\n").flatMap((line) => line.match(/\d+/)?.map(Number) ?? []);
  if (failed && treeIsGone(pid, list, named)) return { status: 0, output: "" };
  return { status: result.status, output };
}

// On Linux and macOS agents are started as the leader of their own process group (see claude.ts),
// so one signal to the negative pid reaches the agent and everything it started.
function killGroup(pid: number): { status: number | null; output: string } {
  try {
    process.kill(-pid, "SIGKILL");
    return { status: 0, output: "" };
  } catch (err) {
    return { status: 1, output: err instanceof Error ? err.message : String(err) };
  }
}

// Linux only: ends every process that was started with `mark` ("NAME=value") among its environment
// variables, and returns false if one of them is still there. A program inherits its parent's
// variables, so this also finds one that left the process group. It does not find a program that was
// started without them. Elsewhere it finds nothing and returns true.
export function killMarked(mark: string): boolean {
  if (process.platform !== "linux") return true;
  // Again after each round: one of them may just have started another.
  for (let round = 0; round < 5; round++) {
    const found = markedProcesses(mark);
    if (found.length === 0) return true;
    for (const pid of found) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // It has ended by itself, or it belongs to somebody else: the next look tells.
      }
    }
    pause(20); // the end takes a moment
  }
  return markedProcesses(mark).length === 0;
}

function markedProcesses(mark: string): number[] {
  return readdirSync("/proc")
    .filter((name) => /^\d+$/.test(name))
    .filter((pid) => {
      try {
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- a process number from the list above
        return readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").includes(mark);
      } catch {
        return false; // ended meanwhile, or another user's
      }
    })
    .map(Number);
}
