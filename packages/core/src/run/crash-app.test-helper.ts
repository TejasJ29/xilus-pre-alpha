// A second process that plays the app in restart.test.ts, so that it can be killed like the real one.
// Arguments: a JSON file with the settings. It starts the plan and then waits to be killed.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readyRegistry } from "../agents/test-helpers.ts";
import { openDatabase } from "../storage/db.ts";
import { createTaskRunner } from "./task-runner.ts";

export type CrashSettings = {
  database: string;
  worktreesRoot: string;
  scratchDir: string;
  emptyHooksDir: string;
  fixture: string;
  actions: string;
  planId: string;
};

const settings = JSON.parse(readFileSync(process.argv[2]!, "utf8")) as CrashSettings;
const fake = join(import.meta.dirname, "..", "runner", "fixtures", "fake-claude.mjs");
const runner = createTaskRunner(openDatabase(settings.database), {
  worktreesRoot: settings.worktreesRoot,
  agents: await readyRegistry(),
  command: process.execPath,
  extras: { prefixArgs: [fake, "--fixture", settings.fixture, "--actions", settings.actions] },
  emptyHooksDir: settings.emptyHooksDir,
  shadow: { command: join(settings.scratchDir, "no-shadow-agent"), extras: {} },
  checks: { scratchDir: settings.scratchDir, gate: { command: process.execPath, args: ["check.mjs"] } },
});
runner.start(settings.planId);
setInterval(() => {}, 1000);
