// After a crash of the app: does a builder it started still run? A process number alone proves nothing,
// because the system gives it to another program later. Together with the time it was started it does.
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { basename, dirname, join, sep } from "node:path";
import { killTree, listProcesses, listStartedProcesses, type Run, type StartedProc } from "./process-tree.ts";
import { isInsideDir } from "./worktree.ts";

// `from` and `to`: just before and just after the app started it, in milliseconds since 1970.
// `linux`: this start of the computer and the program's own start time, as Linux gives them.
export type ProgramMark = { pid: number; from: number; to: number; linux?: string };

// `app`: the app that started it. While that still runs, it is no old program.
export type BuilderMark = ProgramMark & { app?: ProgramMark };

// Call it right after the start.
export function markProgram(pid: number, from: number): ProgramMark {
  const mark = { pid, from, to: Date.now() };
  if (process.platform !== "linux") return mark;
  const linux = linuxStart(pid);
  return linux === undefined ? mark : { ...mark, linux };
}

export function thisApp(): ProgramMark {
  const from = Date.now() - Math.round(process.uptime() * 1000);
  return { ...markProgram(process.pid, from), to: from };
}

// If a task's folder was made by this app: a copy of the data folder also holds the tasks of the app it was
// copied from, with their folders there. Only the place counts, because the folder itself may be gone, or an
// agent may have put a link in its place.
export function isOwnFolder(worktreesRoot: string, folder: string): boolean {
  return isInsideDir(realPath(worktreesRoot), join(realPath(dirname(folder)), basename(folder)));
}

// "same": it still runs, for certain. "gone": neither it nor anything it started was found. "unknown": all
// else, for example its number is in use but nothing proves that it is this program.
type Found = "same" | "gone" | "unknown";

type Find = (mark: ProgramMark, folder: string) => Found;

// What it takes to end old programs. `look` reads how things are now, for all programs at once, and throws
// if that cannot be read. `end`: true if the program and everything under it was told to end.
export type OldSystem = { look: () => Find; end: (pid: number) => boolean };
export type OldProgram = { mark: BuilderMark; folder: string }; // `folder`: where it worked

const LOOKS = 5;
const BETWEEN_LOOKS_MS = 200;
const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Ends the programs that still run, with everything under them. For each: true only if nothing of it is
// left. A program that is not proven to be this one is never touched; then, and whenever something cannot be
// read, the answer is false. Holds up the app for a moment, on Windows a few seconds.
// As after every stop: what a program in between had started and left behind is not found on Windows.
// `system` is only passed by tests.
export function endOldPrograms(programs: OldProgram[], system: OldSystem = thisSystem()): boolean[] {
  const found = new Map<OldProgram, Found>();
  const lookFor = (some: OldProgram[]) => {
    const find = tryTo(system.look);
    for (const program of some) {
      found.set(program, (find && tryTo(() => findProgram(program, find))) ?? "unknown");
    }
  };
  if (programs.length > 0) lookFor(programs);
  let ending = programs.filter(
    (program) => found.get(program) === "same" && tryTo(() => system.end(program.mark.pid)) === true,
  );
  for (let look = 1; look <= LOOKS && ending.length > 0; look++) {
    if (look > 1) pause(BETWEEN_LOOKS_MS); // an ending program stays in the list for a moment
    lookFor(ending);
    ending = ending.filter((program) => found.get(program) !== "gone");
  }
  return programs.map((program) => found.get(program) === "gone");
}

function tryTo<T>(work: () => T): T | undefined {
  try {
    return work();
  } catch {
    return undefined;
  }
}

// A copy of the data folder can still have its worktrees in the same place, for example through a link. Then
// only the mark of the app tells that the builder is at work for another one.
function findProgram({ mark: { app, ...mark }, folder }: OldProgram, find: Find): Found {
  const findOther: Find = (one) => (one.pid === process.pid ? "unknown" : find(one, folder));
  if (app !== undefined && findOther(app, folder) === "same") return "unknown";
  return findOther(mark, folder);
}

function thisSystem(): OldSystem {
  if (process.platform === "win32") return windowsSystem();
  const find: Find = process.platform === "linux" ? findOnLinux : () => "unknown";
  return { look: () => find, end: (pid) => killTree(pid).status === 0 };
}

// On Windows every look and every end starts a program, which can hang. All of them together get this long,
// because a new release that takes too long to start counts as broken (LIMITS in stable-run.mjs).
const WINDOWS_LIMIT_MS = 20_000;

// `run` is only passed by tests.
export function windowsSystem(run: Run = spawnSync): OldSystem {
  const until = performance.now() + WINDOWS_LIMIT_MS;
  const inTime: Run = (file, args, options) => {
    const left = Math.floor(until - performance.now());
    if (left < 1) return { status: null, error: new Error("no time left") };
    return run(file, args, { ...options, timeout: Math.min(options.timeout ?? left, left) });
  };
  return {
    look() {
      const procs = listStartedProcesses("win32", inTime);
      return (mark) => findOnWindows(mark, procs);
    },
    end: (pid) => killTree(pid, "win32", inTime, () => listProcesses("win32", inTime)).status === 0,
  };
}

// Windows gives the start time from the same clock the app read. Some room, because the two are not read at
// the same moment.
const ROOM_MS = 5000;

export function findOnWindows({ pid, from, to }: ProgramMark, procs: StartedProc[]): Found {
  const now = procs.find((proc) => proc.pid === pid);
  if (now !== undefined) {
    const { started } = now;
    const isSame = started !== null && started >= from - ROOM_MS && started <= to + ROOM_MS;
    return isSame ? "same" : "unknown";
  }
  // Windows keeps the number of the parent also when that is gone.
  return procs.some(({ parentPid }) => parentPid === pid) ? "unknown" : "gone";
}

const bootId = () => readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();

// The fields after the name, which can hold spaces and brackets itself. Undefined if it is not there, or has
// ended and only waits to be forgotten.
function linuxStat(pid: number): { group: number; started: string } | undefined {
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a process number
    const text = readFileSync(`/proc/${pid}/stat`, "utf8");
    const fields = text.slice(text.lastIndexOf(")") + 2).split(" ");
    if (["Z", "X"].includes(fields[0]!)) return undefined;
    return { group: Number(fields[2]), started: fields[19]! };
  } catch {
    return undefined;
  }
}

function linuxStart(pid: number): string | undefined {
  const stat = linuxStat(pid);
  try {
    return stat && `${bootId()} ${stat.started}`;
  } catch {
    return undefined;
  }
}

function realPath(folder: string): string {
  try {
    return realpathSync.native(folder); // on Windows also with the letter case the disk has
  } catch {
    return folder; // it is gone
  }
}

function findOnLinux({ pid, linux }: ProgramMark, folder: string): Found {
  if (linux !== undefined && linux.split(" ")[0] !== bootId()) return "gone"; // nothing outlives a restart
  if (linuxStat(pid) !== undefined) {
    return linux !== undefined && linuxStart(pid) === linux ? "same" : "unknown";
  }
  const others = readdirSync("/proc").filter((name) => /^\d+$/.test(name));
  const real = realPath(folder); // as the system names it
  // The app starts every agent as the leader of its own group. Its tools can leave the group, but work in
  // its folder.
  const isLeft = others.some((other) => {
    if (linuxStat(Number(other))?.group === pid) return true;
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- a process number from the list above
      const cwd = readlinkSync(`/proc/${other}/cwd`);
      return cwd === real || cwd.startsWith(real + sep);
    } catch {
      return false; // ended meanwhile, or another user's
    }
  });
  return isLeft ? "unknown" : "gone";
}
