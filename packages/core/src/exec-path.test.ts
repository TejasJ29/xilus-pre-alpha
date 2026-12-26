import { mkdirSync, mkdtempSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { childEnv, executablePath, resolveExecutable, safePath, system32Path } from "./exec-path.ts";
import { killTree, outputOf } from "./process-tree.ts";

const isWindows = process.platform === "win32";
const exe = (name: string) => (isWindows ? `${name}.exe` : name);

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "exec-path-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

// A stand-in program file. It is never run: resolving only checks that it exists (and, outside
// Windows, that it is executable), so it does not need to be a real program.
function plant(folder: string, file: string): string {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- temp path made by this test
  mkdirSync(folder, { recursive: true });
  const path = join(folder, file);
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- temp path made by this test
  writeFileSync(path, "not a real program");
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- temp path made by this test
  if (!isWindows) chmodSync(path, 0o755);
  return path;
}

// A unique name per test, because results are cached per name and PATH.
let n = 0;
const uniqueName = () => `zzfake${process.pid}x${n++}`;

describe("resolveExecutable", () => {
  it("finds a program in an absolute PATH folder and returns its full path", () => {
    const name = uniqueName();
    const bin = join(dir, "bin");
    const planted = plant(bin, exe(name));
    expect(resolveExecutable(name, { PATH: bin, PATHEXT: ".COM;.EXE;.BAT;.CMD" })).toBe(planted);
  });

  it("does not use a program planted in the current folder", () => {
    const name = uniqueName();
    plant(dir, exe(name)); // the "worktree" holds a fake program
    const before = process.cwd();
    try {
      process.chdir(dir);
      // "." points at the planted file; neither it nor any other relative entry may be searched.
      const env = { PATH: [".", join("..", "x")].join(isWindows ? ";" : ":") };
      expect(() => resolveExecutable(name, env)).toThrow(/not found in any absolute PATH folder/);
      // With the real PATH (which does not hold the temp folder) it is not found either.
      expect(() => executablePath(name)).toThrow(/not found/);
    } finally {
      process.chdir(before);
    }
  });

  it("skips the node_modules/.bin folders that npm run puts first, however they are written", () => {
    const name = uniqueName();
    const real = plant(join(dir, "bin"), exe(name));
    const bin = join(dir, "project", "node_modules", ".bin");
    plant(bin, exe(name));
    const sep = isWindows ? ";" : ":";
    const spelled = [bin, `${bin}/`, `${bin}//`, `${dir}/project/node_modules/./.bin`, `${bin}/x/..`];
    if (isWindows) spelled.push(bin.toUpperCase(), `"${bin}"`, `${bin}.`);
    for (const planted of spelled) {
      const PATH = [planted, join(dir, "bin")].join(sep);
      expect(resolveExecutable(name, { PATH }), planted).toBe(real);
      expect(safePath(PATH), planted).toBe(join(dir, "bin"));
      expect(() => resolveExecutable(name, { PATH: planted }), planted).toThrow(/not found/);
    }
    // Only that folder: a program of the user can lie below another node_modules.
    const own = join(dir, "node_modules", "tool", "bin");
    const tool = plant(own, exe(`${name}t`));
    expect(resolveExecutable(`${name}t`, { PATH: own })).toBe(tool);
  });

  it("skips relative PATH entries even when they point at the right folder", () => {
    const name = uniqueName();
    const bin = join(dir, "bin");
    plant(bin, exe(name));
    const before = process.cwd();
    try {
      process.chdir(dir);
      expect(() => resolveExecutable(name, { PATH: "bin" })).toThrow(/not found/);
      expect(() => resolveExecutable(name, { PATH: join(".", "bin") })).toThrow(/not found/);
    } finally {
      process.chdir(before);
    }
  });

  it.runIf(isWindows)("never returns a .cmd or .bat file, whatever PATHEXT says", () => {
    const name = uniqueName();
    const bin = join(dir, "bin");
    plant(bin, `${name}.cmd`);
    plant(bin, `${name}.bat`);
    const env = { PATH: bin, PATHEXT: ".CMD;.BAT" };
    expect(() => resolveExecutable(name, env)).toThrow(/only \.exe and \.com/);
    expect(() => resolveExecutable(`${name}.cmd`, env)).toThrow(/not found/);
  });

  it.runIf(isWindows)("follows PATHEXT order between .com and .exe", () => {
    const name = uniqueName();
    const bin = join(dir, "bin");
    plant(bin, `${name}.exe`);
    const com = plant(bin, `${name}.com`);
    expect(resolveExecutable(name, { PATH: bin, PATHEXT: ".COM;.EXE" })).toBe(com);
  });

  it("caches the result for the same name and PATH", () => {
    const name = uniqueName();
    const bin = join(dir, "bin");
    const planted = plant(bin, exe(name));
    const env = { PATH: bin };
    expect(resolveExecutable(name, env)).toBe(planted);
    rmSync(planted);
    expect(resolveExecutable(name, env)).toBe(planted); // from the cache, no new lookup
  });

  it("refuses names that are paths or could be read as options", () => {
    for (const bad of ["", "../git", "bin/git", "bin\\git", "-c", "a b", "C:\\x\\git.exe"]) {
      expect(() => resolveExecutable(bad, { PATH: dir })).toThrow(/plain name/);
    }
  });

  it("executablePath keeps a full path and refuses a relative one", () => {
    expect(executablePath(process.execPath)).toBe(process.execPath);
    expect(() => executablePath(join(".", "bin", "claude"))).toThrow(/plain name/);
  });
});

describe("child environment and Windows tools", () => {
  it("childEnv stops Windows from searching the current folder for programs", () => {
    expect(childEnv({ PATH: "p" })).toEqual({ PATH: "p", NoDefaultCurrentDirectoryInExePath: "1" });
  });

  it("system32Path is a full path under the Windows folder", () => {
    const path = system32Path("taskkill.exe");
    expect(path).toMatch(/^[A-Za-z]:\\.+\\System32\\taskkill\.exe$/);
  });
});

describe("process-tree helpers", () => {
  it("outputOf copes with a program that never started (null stdout and stderr)", () => {
    expect(outputOf({ stdout: null, stderr: null, error: new Error("spawn ENOENT") })).toBe("spawn ENOENT");
    expect(outputOf({ stdout: "a ", stderr: "b" })).toBe("a \nb");
  });

  it("killTree on Linux and macOS signals the process group and reports failure instead of throwing", () => {
    // A pid that is surely not running: our own pid is alive, so use a group id far above any real one.
    const result = killTree(2_000_000_000, "linux");
    expect(result.status).toBe(1);
    expect(result.output).not.toBe("");
  });

  it("killTree rejects a bad pid", () => {
    expect(() => killTree(0)).toThrow(/invalid pid/);
    expect(() => killTree(-5)).toThrow(/invalid pid/);
  });
});
