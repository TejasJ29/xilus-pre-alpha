/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by these tests */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { removeFolder } from "./remove-folder.ts";

// The next calls of rmSync fail with these codes; after that it is the real one.
const failWith = vi.hoisted(() => ({ codes: [] as string[] }));
vi.mock("node:fs", async (load) => {
  const real = await load<typeof import("node:fs")>();
  const pretend: typeof real.rmSync = (path, options) => {
    const code = failWith.codes.shift();
    if (code !== undefined) throw Object.assign(new Error(code), { code });
    real.rmSync(path, options);
  };
  return { ...real, rmSync: pretend };
});

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "remove-folder-"));
});
afterEach(() => {
  failWith.codes = [];
  rmSync(dir, { recursive: true, force: true });
});

it("removes a folder with all that is in it, and is content when there is none", () => {
  const folder = join(dir, "a");
  mkdirSync(join(folder, "deep"), { recursive: true });
  writeFileSync(join(folder, "deep", "x.txt"), "x");
  removeFolder(folder);
  expect(existsSync(folder)).toBe(false);
  expect(() => removeFolder(folder)).not.toThrow();
});

it("removes a link and not what it points to", () => {
  mkdirSync(join(dir, "kept"));
  writeFileSync(join(dir, "kept", "x.txt"), "x");
  symlinkSync(join(dir, "kept"), join(dir, "link"), "junction");
  removeFolder(join(dir, "link"));
  expect(existsSync(join(dir, "link"))).toBe(false);
  expect(existsSync(join(dir, "kept", "x.txt"))).toBe(true);
});

it("tries again while the folder is in use", () => {
  failWith.codes = ["EBUSY", "EPERM"];
  const began = performance.now();
  removeFolder(dir);
  expect(performance.now() - began).toBeGreaterThan(250); // 0.1 and 0.2 seconds
  expect(existsSync(dir)).toBe(false);
});

it("gives up after its last try, and at once when waiting cannot help", () => {
  failWith.codes = ["EBUSY", "EBUSY", "EBUSY"];
  expect(() => removeFolder(dir, 2)).toThrow("EBUSY");
  expect(failWith.codes).toEqual([]);
  failWith.codes = ["EACCES", "EBUSY"];
  expect(() => removeFolder(dir)).toThrow("EACCES");
  expect(failWith.codes).toEqual(["EBUSY"]);
});

// The case that rmSync does not wait for on Windows. Elsewhere a folder in use can simply be removed.
it("waits for a program that still works in an empty folder", async () => {
  const folder = join(dir, "empty");
  mkdirSync(folder);
  const script = 'console.log("ready"); setTimeout(() => {}, 1000)';
  const child = spawn(process.execPath, ["-e", script], { cwd: folder, windowsHide: true });
  await new Promise((resolve) => child.stdout.once("data", resolve));
  removeFolder(folder);
  expect(existsSync(folder)).toBe(false);
});
