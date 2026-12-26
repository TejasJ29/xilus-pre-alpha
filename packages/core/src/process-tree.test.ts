import { afterEach, expect, it, vi } from "vitest";
import {
  killTree,
  listProcesses,
  listStartedProcesses,
  treeIsGone,
  type Proc,
  type Run,
} from "./process-tree.ts";

const proc = (pid: number, parentPid: number): Proc => ({ pid, parentPid, name: "x.exe" });

it("a tree is gone only if neither the program nor anything it started is there", () => {
  expect(treeIsGone(5, () => [proc(1, 0), proc(9, 8)])).toBe(true);
  expect(treeIsGone(5, () => [proc(5, 1)])).toBe(false);
  expect(treeIsGone(5, () => [proc(1, 0), proc(6, 5)])).toBe(false); // its child lives on
  const broken = () => {
    throw new Error("no list");
  };
  expect(treeIsGone(5, broken)).toBe(false);
});

afterEach(() => void vi.unstubAllEnvs());

// Lists that change from look to look; the last one stays.
const inTurn = (...lists: Proc[][]) => vi.fn(() => (lists.length > 1 ? lists.shift()! : lists[0]!));
const ends = (status: number | null, error?: Error) => vi.fn<Run>(() => ({ status, error }));

it.each([128, 255, 1])("taskkill's status %i is a success if nothing is left", (status) => {
  const list = inTurn([proc(5, 1)], [proc(5, 1)], []); // the program takes a moment to leave the list
  expect(killTree(5, "win32", ends(status), list)).toEqual({ status: 0, output: "" });
  expect(list).toHaveBeenCalledTimes(3);
});

it("a tree that stays, or a list that cannot be read, stays a failure", () => {
  const list = inTurn([proc(6, 5)]);
  expect(killTree(5, "win32", ends(255), list).status).toBe(255);
  expect(list).toHaveBeenCalledTimes(3);
  const broken = () => {
    throw new Error("no list");
  };
  expect(killTree(5, "win32", ends(255), broken).status).toBe(255);
});

const refused = (pid: number, parent: number) =>
  `ERROR: The process with PID ${pid} (child process of PID ${parent}) could not be terminated.\r\nReason: x\r\n`;

it("a program taskkill could not end counts, also when its parent is gone", () => {
  const run = vi.fn<Run>(() => ({ status: 255, stdout: "", stderr: refused(7, 6) }));
  expect(killTree(5, "win32", run, () => [proc(7, 6)]).status).toBe(255);
  expect(killTree(5, "win32", run, () => []).status).toBe(0);
});

it("the app itself, named as the parent, does not count as left behind", () => {
  const run = vi.fn<Run>(() => ({ status: 255, stdout: "", stderr: refused(5, 100) }));
  expect(killTree(5, "win32", run, () => [proc(100, 1)]).status).toBe(0);
});

it("reads when each program was started, and says when Windows does not know it", () => {
  const rows = [
    { ProcessId: 5, ParentProcessId: 1, Name: "x.exe", Started: 1_766_000_000_123 },
    { ProcessId: 6, ParentProcessId: 5, Name: "x.exe", Started: null },
  ];
  const run = vi.fn<Run>(() => ({ status: 0, stdout: JSON.stringify(rows) }));
  expect(listStartedProcesses("win32", run)).toEqual([
    { ...proc(5, 1), started: 1_766_000_000_123 },
    { ...proc(6, 5), started: null },
  ]);
});

it("a taskkill that was stopped for taking too long is a failure", () => {
  const run = ends(null, new Error("spawnSync taskkill.exe ETIMEDOUT"));
  expect(killTree(5, "win32", run, () => [])).toEqual({
    status: null,
    output: "spawnSync taskkill.exe ETIMEDOUT",
  });
  expect(run.mock.calls[0]![2].timeout).toBe(15_000);
});

it("PowerShell has a time limit and gets no PSModulePath, however it is written", () => {
  vi.stubEnv("PSModulePath", "seven");
  vi.stubEnv("PSMODULEPATH", "seven");
  const run = vi.fn<Run>(() => ({
    status: 0,
    stdout: '[{"ProcessId":5,"ParentProcessId":1,"Name":"x.exe"}]',
  }));
  expect(listProcesses("win32", run)).toEqual([proc(5, 1)]);
  const { env, timeout } = run.mock.calls[0]![2];
  expect(timeout).toBe(15_000);
  expect(Object.keys(env!).filter((key) => key.toLowerCase() === "psmodulepath")).toEqual([]);
  expect(env).toHaveProperty("NoDefaultCurrentDirectoryInExePath", "1");
  const late = ends(null, new Error("ETIMEDOUT"));
  expect(() => listProcesses("win32", late)).toThrow(/process list failed: ETIMEDOUT/);
});
