// If a program of an earlier run of the app still runs. With real programs, on Windows too, and with
// made-up lists of Windows.
import { spawn, type ChildProcess } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  endOldPrograms,
  findOnWindows,
  markProgram,
  windowsSystem,
  type BuilderMark,
  type ProgramMark,
} from "./old-program.ts";
import type { Run } from "./process-tree.ts";

const isWindows = process.platform === "win32";
const canTell = isWindows || process.platform === "linux";
const endOldProgram = (mark: BuilderMark, folder: string) => endOldPrograms([{ mark, folder }])[0];
const noFolder = join(tmpdir(), "no-such-folder");
const started: ChildProcess[] = [];
afterEach(() => {
  for (const child of started.splice(0)) child.kill("SIGKILL");
});

async function startOne(code = "setInterval(() => {}, 1000)", cwd?: string) {
  const from = Date.now();
  // As the app starts its agents (claude.ts).
  const child = spawn(process.execPath, ["-e", `${code}; console.log("up")`], {
    ...{ cwd, detached: !isWindows, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] },
  });
  started.push(child);
  const mark = markProgram(child.pid!, from);
  await new Promise((resolve) => child.stdout!.once("data", resolve));
  const ended = new Promise((resolve) => child.once("exit", resolve));
  return { child, mark, ended };
}
const isAlive = ({ exitCode, signalCode }: ChildProcess) => exitCode === null && signalCode === null;

describe.runIf(canTell)("a real program", () => {
  it("is found, ended and then gone", async () => {
    const { mark, ended } = await startOne();
    expect(endOldProgram(mark, noFolder)).toBe(true);
    await ended;
    expect(endOldProgram(mark, noFolder)).toBe(true);
  });

  it("is left alone when the time it was started does not fit", async () => {
    const { mark, child } = await startOne();
    const other = { pid: mark.pid, from: mark.from - 60_000, to: mark.to - 60_000 };
    expect(endOldProgram(other, noFolder)).toBe(false);
    const { linux } = mark;
    if (linux !== undefined) expect(endOldProgram({ ...mark, linux: `${linux}0` }, noFolder)).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(isAlive(child)).toBe(true);
  });

  it("is left alone while the app that started it still runs", async () => {
    const app = await startOne();
    const { mark, child, ended } = await startOne();
    const owned = { ...mark, app: app.mark };
    expect(endOldProgram(owned, noFolder)).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(isAlive(child)).toBe(true);
    app.child.kill("SIGKILL");
    await app.ended;
    expect(endOldProgram(owned, noFolder)).toBe(true);
    await ended;
  });

  it("this app is known by its own mark", async () => {
    const code = `import { thisApp } from ${JSON.stringify(pathToFileURL(join(import.meta.dirname, "old-program.ts")).href)};
      console.log(JSON.stringify(thisApp()));`;
    // Ends only after the test has looked for it.
    const child = spawn(
      process.execPath,
      ["--input-type=module", "-e", `${code} setInterval(() => {}, 1000)`],
      {
        stdio: ["ignore", "pipe", "ignore"],
      },
    );
    started.push(child);
    const said = await new Promise((resolve) => child.stdout.once("data", resolve));
    const app = JSON.parse(String(said)) as ProgramMark;
    expect(app.pid).toBe(child.pid);
    const { mark, child: builder } = await startOne();
    expect(endOldProgram({ ...mark, app }, noFolder)).toBe(false);
    expect(isAlive(builder)).toBe(true);
  });

  it("this app itself is never touched", () => {
    expect(endOldProgram(markProgram(process.pid, Date.now()), noFolder)).toBe(false);
  });

  it.runIf(process.platform === "linux")("is gone for certain after a restart of the computer", async () => {
    const { mark, child } = await startOne();
    expect(endOldProgram({ ...mark, linux: "another-start 5" }, noFolder)).toBe(true);
    expect(isAlive(child)).toBe(true); // somebody else's
  });

  it.runIf(process.platform === "linux")("something else that works in the folder counts", async () => {
    const { mark, ended } = await startOne();
    const folder = import.meta.dirname;
    const { child } = await startOne(undefined, folder);
    expect(endOldProgram(mark, folder)).toBe(false);
    await ended; // the builder itself is ended
    expect(isAlive(child)).toBe(true);
    expect(endOldProgram(mark, noFolder)).toBe(true);
  });
});

describe("what a list of Windows says", () => {
  const mark = { pid: 50, from: 100_000, to: 100_040 };
  const proc = (pid: number, parentPid: number, at: number | null) => ({
    ...{ pid, parentPid, name: "x.exe", started: at },
  });
  it.each([
    ["the program", [proc(50, 1, 100_020)], "same"],
    ["its number, but started later", [proc(50, 1, 900_000)], "unknown"],
    ["its number, but started an hour before", [proc(50, 1, 100_020 - 3_600_000)], "unknown"],
    ["its number, without a time", [proc(50, 1, null)], "unknown"],
    ["only something it started", [proc(1, 0, 1), proc(60, 50, 120_000)], "unknown"],
    ["neither", [proc(1, 0, null), proc(61, 60, 120_000)], "gone"],
  ])("%s", (_, procs, found) => {
    expect(findOnWindows(mark, procs)).toBe(found);
  });
});

describe("ending them", () => {
  const program = (pid: number) => ({ mark: { pid, from: 1, to: 2 }, folder: "f" });
  type Found = ReturnType<typeof findOnWindows>;
  // What each look finds for each program number; the last look stays.
  const system = (end: (pid: number) => boolean, ...looks: Record<number, Found>[]) => ({
    end: vi.fn(end),
    look: vi.fn(() => {
      const now = looks.length > 1 ? looks.shift()! : looks[0]!;
      // eslint-disable-next-line security/detect-object-injection -- numbers of this test
      return ({ pid }: ProgramMark) => now[pid]!;
    }),
  });

  it("looks once for all, and waits until those it ended have left the list", () => {
    const looks: Record<number, Found>[] = [
      { 50: "same", 51: "gone", 52: "unknown", 53: "same" },
      { 50: "same", 53: "gone" },
      { 50: "gone" },
    ];
    const fake = system(() => true, ...looks);
    expect(endOldPrograms([50, 51, 52, 53].map(program), fake)).toEqual([true, true, false, true]);
    expect(fake.end.mock.calls).toEqual([[50], [53]]);
    expect(fake.look).toHaveBeenCalledTimes(3);
  });

  it("does not look at all when there is nothing to look for", () => {
    const fake = system(() => true, {});
    expect(endOldPrograms([], fake)).toEqual([]);
    expect(fake.look).not.toHaveBeenCalled();
  });

  it("gives up when one cannot be ended, stays, or leaves something behind", () => {
    const one = [program(50)];
    expect(
      endOldPrograms(
        one,
        system(() => false, { 50: "same" }, { 50: "gone" }),
      ),
    ).toEqual([false]);
    expect(
      endOldPrograms(
        one,
        system(() => true, { 50: "same" }),
      ),
    ).toEqual([false]);
    expect(
      endOldPrograms(
        one,
        system(() => true, { 50: "same" }, { 50: "unknown" }),
      ),
    ).toEqual([false]);
  });

  it("ends nothing when it is not certain, or when nothing can be read", () => {
    const unsure = system(() => true, { 50: "unknown" });
    expect(endOldPrograms([program(50)], unsure)).toEqual([false]);
    expect(unsure.end).not.toHaveBeenCalled();
    const look = () => {
      throw new Error("no list");
    };
    expect(endOldPrograms([program(50), program(51)], { ...unsure, look })).toEqual([false, false]);
    expect(unsure.end).not.toHaveBeenCalled();
  });
});

// A new release that does not answer in 90 seconds counts as broken (stable-run.mjs).
describe("on a slow Windows", () => {
  afterEach(() => void vi.useRealTimers());
  const pids = [50, 51, 52, 53, 54, 55, 56, 57];
  const programs = pids.map((pid) => ({ mark: { pid, from: 100_000, to: 100_040 }, folder: "f" }));

  // Every program that is started takes `ms`, or as long as it may.
  function slow(ms: number) {
    vi.useFakeTimers({ toFake: ["performance"] });
    const alive = new Set(pids);
    const asked: string[] = [];
    let spent = 0;
    const run: Run = (file, args, { timeout }) => {
      asked.push(file.includes("taskkill") ? "end" : "list");
      const takes = Math.min(ms, timeout!);
      spent += takes;
      vi.advanceTimersByTime(takes);
      if (takes < ms) return { status: null, error: new Error("ETIMEDOUT") };
      if (file.includes("taskkill")) alive.delete(Number(args[1]));
      const rows = [...alive].map((pid) => ({
        ProcessId: pid,
        ParentProcessId: 1,
        Name: "x.exe",
        Started: 100_020,
      }));
      return { status: 0, stdout: JSON.stringify(rows) };
    };
    const ended = endOldPrograms(programs, windowsSystem(run));
    return { ended, asked, spent, alive };
  }

  it("one list tells about all tasks, and one more shows that they have ended", () => {
    const { ended, asked } = slow(500);
    expect(ended).toEqual(pids.map(() => true));
    expect(asked).toEqual(["list", ...pids.map(() => "end"), "list"]);
  });

  it.each([3000, 9000, 14_000, 60_000])("with %i ms for each step it stops after 20 seconds", (ms) => {
    const { ended, spent, alive } = slow(ms);
    expect(spent).toBeLessThanOrEqual(20_000);
    expect(ended).toEqual(pids.map(() => false)); // nobody can tell any more
    if (ms > 20_000) expect(alive.size).toBe(pids.length);
  });
});
