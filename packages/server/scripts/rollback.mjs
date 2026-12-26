// Goes back to the previous stable version: npm run rollback, or node .release/rollback.mjs when the
// project's own files are damaged. --yes skips the question.
// Plain JavaScript with only Node's own modules (see stable-files.mjs).
import console from "node:console";
import { join } from "node:path";
import process from "node:process";
import { createInterface } from "node:readline";
import { describeBack, goBack, planBack } from "./stable-back.mjs";
import {
  checkReleaseDirs,
  isThere,
  makeReleaseDirs,
  messageOf,
  numberOf,
  pathsOf,
  StableError,
  takeReleaseLock,
} from "./stable-files.mjs";

// Three folders up, both from packages/server/scripts and from .release/tools/<name>.
const paths = pathsOf(join(import.meta.dirname, "..", "..", ".."));
const log = (line) => console.log(line);

// The first line typed. Closing the input means no.
function ask(question) {
  const lines = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    lines.once("close", () => resolve(""));
    lines.question(question, (answer) => {
      resolve(answer);
      lines.close();
    });
  });
}

async function main() {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== "--yes")) throw new StableError("the only option is --yes");
  checkReleaseDirs(paths);
  if (!isThere(paths.versions)) throw new StableError("there is no stable version yet (npm run release)");
  makeReleaseDirs(paths);
  const lock = takeReleaseLock(paths);
  if (lock === null)
    throw new StableError("a release or another rollback is running; wait for it or stop it");
  try {
    const plan = planBack(paths);
    if (!plan.ok) throw new StableError(plan.reason);
    for (const line of describeBack(paths, plan)) log(line);
    if (!args.includes("--yes")) {
      const answer = (await ask("\nType yes to go on: ")).trim().toLowerCase();
      if (answer !== "yes" && answer !== "y") {
        log("Nothing was changed.");
        return 1;
      }
    }
    await goBack(paths, plan, log);
    log("");
    log(`Done. The stable version is release ${numberOf(plan.to)}.`);
    if (plan.from !== null) {
      log(`Release ${numberOf(plan.from)} will not be chosen again: another rollback goes further back.`);
    }
    log("If the app is running with npm run stable, it changes over by itself now.");
    log("If not, start it with: npm run stable (or: node .release/stable.mjs)");
    return 0;
  } finally {
    lock.release();
  }
}

try {
  process.exitCode = await main();
} catch (err) {
  console.error(`Rollback stopped: ${err instanceof StableError ? err.message : messageOf(err)}`);
  process.exitCode = 1;
}
