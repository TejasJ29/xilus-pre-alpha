// Finds the full path of a program before we start it.
//
// Why: on Windows, starting a bare name like "git" or "claude" looks in the current folder
// (and the child's working folder) before PATH. An agent could plant a "git.exe" in its
// worktree and we would run it. So we only look in absolute PATH folders and always start
// programs by their full path.
import { accessSync, constants, statSync } from "node:fs";
import { extname, isAbsolute, join, normalize, win32 } from "node:path";

const isWindows = process.platform === "win32";

// spawn with shell:false cannot run .cmd, .bat or .ps1 files safely, so only real executables count.
const WINDOWS_EXTENSIONS = [".com", ".exe"];

// A program name, not a path: no slashes, no "..", nothing that could point somewhere else.
const BARE_NAME = /^[\w][\w.+-]{0,100}$/;

const cache = new Map<string, string>();

// Windows environment names are case-insensitive ("Path" and "PATH" are the same variable).
export function getEnv(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const same = (key: string) => (isWindows ? key.toLowerCase() === name.toLowerCase() : key === name);
  return Object.entries(env).find(([key]) => same(key))?.[1];
}

// `npm run` puts the node_modules/.bin folders of the project first on PATH. The project's checks are
// code an agent wrote and can write there, so a "git" or "claude" in one is not the user's program.
function isNodeModulesBin(dir: string): boolean {
  const parts = normalize(dir)
    .split(/[\\/]/)
    .filter(Boolean)
    // Windows ignores case, and dots or spaces at the end of a name.
    .map((part) => (isWindows ? part.toLowerCase().replace(/[. ]+$/, "") || part : part));
  return parts.at(-1) === ".bin" && parts.at(-2) === "node_modules";
}

const PATH_SEPARATOR = isWindows ? ";" : ":";

// Only folders given as full paths count. Relative entries (".", "bin") would be looked up
// from the current folder, which is exactly what we are avoiding. UNC (network) entries are skipped too.
function absolutePathDirs(pathValue: string): string[] {
  return pathValue
    .split(PATH_SEPARATOR)
    .map((dir) => dir.trim().replace(/^"(.*)"$/, "$1"))
    .filter((dir) => (isWindows ? /^[A-Za-z]:[\\/]/.test(dir) : dir.startsWith("/")))
    .filter((dir) => !isNodeModulesBin(dir));
}

// PATH with only the folders we look in ourselves, for a program that looks for others in turn.
export const safePath = (pathValue: string) => absolutePathDirs(pathValue).join(PATH_SEPARATOR);

// The extensions to try on Windows, in PATHEXT order, limited to .com and .exe.
function windowsExtensions(env: NodeJS.ProcessEnv): string[] {
  const fromEnv = (getEnv(env, "PATHEXT") ?? "")
    .split(";")
    .map((e) => e.trim().toLowerCase())
    .filter((e) => WINDOWS_EXTENSIONS.includes(e));
  return fromEnv.length > 0 ? [...new Set(fromEnv)] : WINDOWS_EXTENSIONS;
}

function candidateNames(name: string, env: NodeJS.ProcessEnv): string[] {
  if (!isWindows) return [name];
  const ext = extname(name).toLowerCase();
  if (WINDOWS_EXTENSIONS.includes(ext)) return [name];
  return windowsExtensions(env).map((e) => name + e);
}

function isRunnableFile(path: string): boolean {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- path is an absolute PATH folder plus a checked bare name
  if (!statSync(path, { throwIfNoEntry: false })?.isFile()) return false;
  if (isWindows) return true;
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

// Returns the full path of `name` found in an absolute PATH folder. Throws if there is none.
// `env` is only passed by tests; the result is cached per name and PATH.
export function resolveExecutable(name: string, env: NodeJS.ProcessEnv = process.env): string {
  if (!BARE_NAME.test(name))
    throw new Error(`program name must be a plain name, got ${JSON.stringify(name)}`);
  const pathValue = getEnv(env, "PATH") ?? "";
  const key = [name, pathValue, getEnv(env, "PATHEXT") ?? ""].join("\0");
  const cached = cache.get(key);
  if (cached !== undefined) return cached;

  for (const dir of absolutePathDirs(pathValue)) {
    for (const file of candidateNames(name, env)) {
      const full = join(dir, file);
      if (isRunnableFile(full)) {
        cache.set(key, full);
        return full;
      }
    }
  }
  const kinds = isWindows ? " (only .exe and .com files are used)" : "";
  throw new Error(`${name} was not found in any absolute PATH folder${kinds}`);
}

// What to pass to spawn: a full path is used as it is, a bare name is looked up on PATH.
// A relative path ("./bin/x") is refused, because it would depend on the current folder.
export function executablePath(command: string): string {
  // Two leading slashes of either kind is a network or device path: never used as it is.
  if (isAbsolute(command) && !/^[\\/]{2}/.test(command)) return command;
  return resolveExecutable(command);
}

// Every child gets this: it stops Windows (cmd.exe and CreateProcess-style lookups inside the child)
// from searching the current folder for programs it starts in turn.
export function childEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return { ...env, NoDefaultCurrentDirectoryInExePath: "1" };
}

// Full path of a program in Windows' System32 folder (taskkill, PowerShell).
export function system32Path(...parts: string[]): string {
  const root = getEnv(process.env, "SystemRoot") ?? getEnv(process.env, "windir") ?? "";
  const safeRoot = /^[A-Za-z]:\\[^"<>|?*]*$/.test(root) ? root : "C:\\Windows";
  return win32.join(safeRoot, "System32", ...parts);
}
