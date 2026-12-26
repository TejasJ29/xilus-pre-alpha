// The project's own check command, as its package.json files give it: is there one, and which of the
// changed files does it name? `node check.mjs` is only worth something while check.mjs is what it was.
import { posix } from "node:path";
import { gitFailed, runGit } from "../gate/git.ts";
import { checkFilesIn } from "./commit-work.ts";
import type { PlanRepo } from "./plan-branch.ts";

type Script = { folder: string; text: string }; // the folder of its package.json, where it runs
type Packages = {
  scripts: Map<string, Script[]>; // by name: several packages can have a `test`
  mains: Map<string, string>; // by folder: what `node <folder>` starts, if package.json says it
};

// Reading more would hold up the app. Far above what even a very large project has.
const MAX_SCRIPT_CHARS = 1_000_000; // of all scripts together
const MAX_ONE_SCRIPT = 10_000; // Windows runs no command line that is longer
const TOO_MANY = "(not known: the project has too many or too long scripts to look through)";

// The package.json files of a commit that `where` matches, by path. Null: more than the app can hold.
// One git command for all of them, because starting one for each would take long in a large project. It
// prints every line as <commit>:<path>\0<line>. The options undo what git's settings could change.
function readFiles(
  { projectDir, emptyHooksDir }: PlanRepo,
  commit: string,
  where: string,
): Map<string, string> | null {
  const plain = ["--no-color", "--no-line-number", "--no-column", "--no-recurse-submodules"];
  const args = ["grep", ...plain, "--full-name", "-H", "-a", "-z", "-e", "", commit, "--", where];
  const result = runGit(projectDir, args, { hooksDir: emptyHooksDir });
  if ((result.error as NodeJS.ErrnoException | undefined)?.code === "ENOBUFS") return null;
  // 1 means "nothing found". A file that git cannot read is only named in its error text. Any trouble is
  // thrown and not taken for a "no".
  if (result.error || (result.status !== 0 && result.status !== 1) || result.stderr.includes(commit)) {
    throw gitFailed(args, result);
  }
  const lines = new Map<string, string[]>();
  for (const [, name = "", line = ""] of result.stdout.matchAll(/([^\0]+)\0([^\n]*)\n/gy)) {
    const path = name.slice(commit.length + 1);
    const known = lines.get(path);
    if (known) known.push(line);
    else lines.set(path, [line]);
  }
  return new Map([...lines].map(([path, texts]) => [path, texts.join("\n")]));
}

function parsePackage(text: string): { scripts: [string, string][]; main: string | null } {
  try {
    const found = JSON.parse(text.replace(/^\uFEFF/, "")) as { scripts?: unknown; main?: unknown } | null;
    const scripts = Object.entries(found?.scripts ?? {}).filter(([, script]) => typeof script === "string");
    return {
      scripts: scripts as [string, string][],
      main: typeof found?.main === "string" ? found.main : null,
    };
  } catch {
    return { scripts: [], main: null }; // not readable, so npm cannot run anything of it either
  }
}

export function hasCheckScript(repo: PlanRepo, commit: string): boolean {
  const text = readFiles(repo, commit, ":(top,literal)package.json")?.get("package.json") ?? "";
  return parsePackage(text).scripts.some(([name, script]) => name === "check" && script.trim() !== "");
}

// All package.json files, because the check of the top folder can call scripts of the others (workspaces).
function readPackages(repo: PlanRepo, commit: string): Packages | null {
  const files = readFiles(repo, commit, ":(top,glob,icase)**/package.json");
  if (files === null) return null;
  const packages: Packages = { scripts: new Map(), mains: new Map() };
  let chars = 0;
  for (const [path, text] of files) {
    const folder = posix.dirname(path);
    const { scripts, main } = parsePackage(text);
    if (main !== null) packages.mains.set(folder.toLowerCase(), main);
    for (const [name, script] of scripts) {
      chars += name.length + script.length;
      if (chars > MAX_SCRIPT_CHARS || script.length > MAX_ONE_SCRIPT) return null;
      const known = packages.scripts.get(name);
      if (known) known.push({ folder, text: script });
      else packages.scripts.set(name, [{ folder, text: script }]);
    }
  }
  return packages;
}

// The words of one command. A text in quotes also counts as a whole, because a path can hold spaces.
function wordsOf(command: string): string[] {
  const parts = command.match(/"[^"]*"|'[^']*'|[^\s"'`=<>]+/g) ?? [];
  return parts
    .flatMap((part) => {
      if (!/^["']/.test(part)) return [part];
      const inside = part.slice(1, -1).trim();
      return [inside, ...inside.split(/[\s"'`=<>]+/)];
    })
    .filter(Boolean);
}

const SHORT_FOR_TEST = new Set(["t", "tst", "it", "cit", "install-test", "clean-install-test"]); // npm t

// The scripts that a word calls. `test:*` calls all that begin so (npm-run-all, concurrently).
function calledBy(word: string, scripts: Packages["scripts"]): string[] {
  const name = word.replace(/^(?:npm|pnpm|yarn|bun):/, "");
  const names = [word, name, ...(SHORT_FOR_TEST.has(word) ? ["test"] : [])];
  const [start, end] = [name.slice(0, name.indexOf("*")), name.slice(name.lastIndexOf("*") + 1)];
  if (name.includes("*") && start + end !== "") {
    names.push(...[...scripts.keys()].filter((key) => key.startsWith(start) && key.endsWith(end)));
  }
  return names.filter((each) => scripts.has(each));
}

// The path a word means in a folder. In lower case, because Windows ignores the case.
const pathIn = (folder: string, word: string): string =>
  posix
    .join(folder, word.replaceAll("\\", "/"))
    .replace(/^(?:\.\.\/)+|^\/|\/$/g, "")
    .toLowerCase();

// Programs that start a folder's index file. For others (`eslint src`) a folder is only what they look at.
const STARTS_FOLDER = /(?:^|[\\/])(?:node|nodemon|tsx|ts-node|bun)(?:\.exe|\.cmd)?$/i;
// The first such word is what node starts; what follows are only the words that script gets.
const IS_SCRIPT = /\.[cm]?[jt]sx?$|node_modules/i;

type Named = {
  exact: Set<string>; // paths, with or without their ending
  inAnyFolder: Set<string>; // the same, in whatever folder
  folders: Set<string>; // folders whose index file is started
};

// Every word of `npm run check` and of the scripts it calls, as a path. No real reading of a command line:
// any word that is the name of a script counts as a call of it, in every package that has one. That can
// only name too many files.
function namedByCheck({ scripts, mains }: Packages): Named {
  const named: Named = { exact: new Set(), inAnyFolder: new Set(), folders: new Set() };

  function readCommand(command: string, places: string[]): void {
    const words = wordsOf(command);
    for (const word of words) {
      for (const place of places) named.exact.add(pathIn(place, word));
      // A tool can run the top folder's command in a folder of its own, so there the folder may be missing.
      if (places[0] === "." && word.includes(".")) named.inAnyFolder.add(pathIn(".", word));
    }
    const starter = words.findIndex((word) => STARTS_FOLDER.test(word));
    if (starter === -1) return;
    const script = words.findIndex((word, at) => at > starter && IS_SCRIPT.test(word));
    for (const word of words.slice(starter + 1, script === -1 ? undefined : script)) {
      for (const place of places) {
        const folder = pathIn(place, word);
        named.folders.add(folder);
        const main = mains.get(folder);
        if (main === undefined) continue;
        named.exact.add(pathIn(folder, main));
        named.folders.add(pathIn(folder, main));
      }
    }
  }

  const names = new Set(["check"]);
  // A set can grow while it is read, and holds each name once, so scripts that call each other end too.
  for (const name of names) {
    for (const part of [`pre${name}`, name, `post${name}`]) {
      for (const { folder, text } of scripts.get(part) ?? []) {
        for (const word of wordsOf(text.replace(/[;&|()]/g, " "))) {
          for (const called of calledBy(word, scripts)) names.add(called);
        }
        // Where the next command may run: in the package's folder, or where a `cd` before it went.
        let places = [folder];
        for (const command of text.split(/[;&|()\n]+/)) {
          readCommand(command, places);
          const words = wordsOf(command);
          const goes = words.indexOf("cd");
          const into = words.find((word, at) => at > goes && word !== "/d"); // `cd /d web` on Windows
          if (goes === -1 || into === undefined) continue;
          places = [folder, pathIn(folder, into), pathIn(places.at(-1)!, into)];
        }
      }
    }
  }
  return named;
}

function isNamed(file: string, { exact, inAnyFolder, folders }: Named): boolean {
  const path = file.toLowerCase();
  // Node finds `run` as run.js, and Windows `tools\check` as check.cmd.
  const withoutEnding = path.replace(/\.[^./]+$/, "");
  if (exact.has(path) || exact.has(withoutEnding)) return true;
  if (posix.basename(withoutEnding) === "index" && folders.has(posix.dirname(path))) return true;
  for (let at = path.indexOf("/"); at !== -1; at = path.indexOf("/", at + 1)) {
    if (inAnyFolder.has(path.slice(at + 1))) return true;
  }
  return false;
}

// The changed files that could weaken the task's own checks (checkFilesIn), with those that the check
// command names. `before`: the commit the work started from. If the work changed the command itself,
// package.json is in the list anyway. Not found: what such a script or a settings file loads in turn, and
// patterns of files. A project with too many scripts to read gets a line that says so, and as any
// line here sends the work to the user, so does that one.
export function checkFilesOf(repo: PlanRepo, before: string, files: string[]): string[] {
  if (files.length === 0) return [];
  const packages = readPackages(repo, before);
  if (packages === null) return [...checkFilesIn(files), TOO_MANY];
  const named = namedByCheck(packages);
  return checkFilesIn(files, new Set(files.filter((file) => isNamed(file, named))));
}
