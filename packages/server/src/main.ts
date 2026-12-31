// Starts the local server: node packages/server/src/main.ts
import { randomBytes } from "node:crypto";
import { mkdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { createAttachments } from "../../core/src/storage/attachments.ts";
import type { AgentAdapter } from "../../core/src/agents/adapter.ts";
import { claudeAdapter } from "../../core/src/agents/claude-adapter.ts";
import { createCodexAdapter } from "../../core/src/agents/codex-adapter.ts";
import { createCrew } from "../../core/src/agents/crew.ts";
import { createConnections } from "../../core/src/agents/connections.ts";
import { createOpencodeAdapter } from "../../core/src/agents/opencode-adapter.ts";
import { createAgentRegistry, type AgentRegistry } from "../../core/src/agents/registry.ts";
import { createChatRunner } from "../../core/src/chat/chat-runner.ts";
import { createLeadChatRunner } from "../../core/src/chat/lead-chat.ts";
import { PLAN_MODELS, type PlanModel } from "../../core/src/plan/run-planning.ts";
import { createPreviews } from "../../core/src/preview/previews.ts";
import { removeOldFolders } from "../../core/src/run/clean-up.ts";
import { useThinkers } from "../../core/src/runner/run-reader.ts";
import { createGithub } from "../../core/src/run/github.ts";
import { REPAIR_WAITS } from "../../core/src/run/repair.ts";
import { createProjects } from "../../core/src/run/projects.ts";
import { blockTasksFromLastRun, createTaskRunner } from "../../core/src/run/task-runner.ts";
import { lockDataDir, NewerDatabaseError, openDatabase, type Database } from "../../core/src/storage/db.ts";
import { isUncPath } from "../../core/src/worktree.ts";
import {
  createLeadRunner,
  createPlanStarter,
  describePlan,
  resumePlans,
  type PlanningConfig,
} from "./plan-routes.ts";
import { createProjectFiles } from "./project-routes.ts";
import { buildServer, type PickedUp } from "./server.ts";
import { answerStarter, settingsExitCode } from "./starter-channel.ts";

const HOST = "127.0.0.1"; // never anything else: the app is for this machine only
const CLEAN_UP_AFTER_MS = 10_000;

function readPort(): number {
  const raw = process.env.ACR_PORT;
  if (raw === undefined) return 4317;
  const port = Number(raw);
  if (!/^\d+$/.test(raw) || port < 1024 || port > 65535) {
    console.error("ACR_PORT must be a whole number from 1024 to 65535.");
    process.exit(settingsExitCode());
  }
  return port;
}

// The folder the lead agent studies. Defaults to the test project, so the app never plans for itself.
function readProjectDir(root: string): string {
  const dir = process.env.ACR_PROJECT_DIR ?? join(root, "sandbox", "hello-repo");
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- our own setting, only checked and used as a working folder
  if (!isAbsolute(dir) || !statSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
    console.error("ACR_PROJECT_DIR must be an absolute path to an existing folder.");
    process.exit(settingsExitCode());
  }
  // One spelling per folder (case, trailing slash, links): file locks compare project folders.
  const real = realpathSync.native(dir);
  // A mapped network drive (Z:) turns into its network path here.
  if (isUncPath(real)) {
    console.error("ACR_PROJECT_DIR must be on a local drive, not a network folder.");
    process.exit(settingsExitCode());
  }
  return real;
}

// Where the database lives. The smoke test uses a throwaway folder: starting on the real database
// would mark a plan that another running copy of the app is making as failed.
function readDataDir(root: string): string {
  const dir = process.env.ACR_DATA_DIR ?? join(root, "data");
  if (!isAbsolute(dir)) {
    console.error("ACR_DATA_DIR must be an absolute path.");
    process.exit(settingsExitCode());
  }
  return dir;
}

function takeDataLock(dataDir: string) {
  const lock = lockDataDir(dataDir);
  if (lock === null) {
    console.error("Another copy of the app is already using this data folder. Close it first.");
    process.exit(settingsExitCode());
  }
  return lock;
}

function readModel(): PlanModel {
  const model = process.env.ACR_PLAN_MODEL ?? "opus";
  if (!(PLAN_MODELS as readonly string[]).includes(model)) {
    console.error(`ACR_PLAN_MODEL must be one of: ${PLAN_MODELS.join(", ")}.`);
    process.exit(settingsExitCode());
  }
  return model as PlanModel;
}

// Every connected agent. ACR_AGENTS_OFF switches some off: ids with commas between them, such as
// "claude-opus" for one agent or "claude" for the whole tool.
function readAgents(adapters: AgentAdapter[]): AgentRegistry {
  const off = (process.env.ACR_AGENTS_OFF ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter((id) => id !== "");
  try {
    return createAgentRegistry(adapters, { off });
  } catch (err) {
    console.error(`ACR_AGENTS_OFF is wrong: ${err instanceof Error ? err.message : String(err)}.`);
    process.exit(settingsExitCode());
  }
}

function openAppDatabase(file: string): Database {
  try {
    return openDatabase(file);
  } catch (err) {
    if (!(err instanceof NewerDatabaseError)) throw err;
    console.error(err.message);
    process.exit(1);
  }
}

const port = readPort();
const root = join(import.meta.dirname, "..", "..", "..");
const projectDir = readProjectDir(root);
const model = readModel();
const dataDir = readDataDir(root);
// Codex keeps the user's sign-in for this app in here. The app makes the folder and never looks into it.
const codexHome = join(dataDir, "codex-home");
// OpenCode and Codex stay off until the user switches them on in Settings.
const adapters = [claudeAdapter, createOpencodeAdapter(), createCodexAdapter({ home: codexHome })];
const agents = readAgents(adapters);
// eslint-disable-next-line security/detect-non-literal-fs-filename -- our own setting, checked to be absolute
mkdirSync(dataDir, { recursive: true });
const dataLock = takeDataLock(dataDir);
// eslint-disable-next-line security/detect-non-literal-fs-filename -- in our own data folder
mkdirSync(codexHome, { recursive: true, mode: 0o700 });
const db = openAppDatabase(join(dataDir, "app.db"));
const token = randomBytes(32).toString("base64url");
// Also puts the on/off choices the user saved into effect.
const crew = createCrew(db, adapters, agents);
useThinkers(db, crew.thinkerFor);
const connections = createConnections(db, agents, adapters, { crew });

// The project is only where the app begins: the user can choose another one on the page.
const projects = createProjects(db, {
  startDir: projectDir,
  isFixed: process.env.ACR_PROJECT_DIR !== undefined,
  appDir: root,
  home: homedir(),
});
// Everything that goes to GitHub is a press of the user on the page (github-routes.ts).
const github = createGithub(db, {
  currentProject: () => projects.current(),
  dataDir: join(dataDir, "github"),
});
const scratchDir = join(dataDir, "scratch");
const worktreesRoot = join(dataDir, "worktrees");
// The app tries again by itself what only failed to run (core/src/run/repair.ts).
const again = REPAIR_WAITS.waitsMs;
const lead = createLeadRunner(db, { projectDir, model, agents }, undefined, { scratchDir, again });
// Without it nobody has to be careful with its allowance.
const usesClaude = () =>
  crew.uses(claudeAdapter.id).length > 0 ||
  agents.availableIds().some((id) => claudeAdapter.agents.some((agent) => agent.id === id));
const runner = createTaskRunner(db, {
  agentsAtOnce: { usesClaude },
  worktreesRoot,
  agents,
  checks: { scratchDir, lead: {} }, // the Lead accepts finished tasks in place of the user
  repair: REPAIR_WAITS,
});
const attachments = createAttachments(join(dataDir, "attachments"));
const chat = createChatRunner(db, { chatsDir: join(dataDir, "chat"), attachments, again });
const planning: PlanningConfig = {
  projectDir,
  currentDir: () => projects.current().dir,
  model,
  agents,
  start: lead.start,
  finalView: runner.final.view,
  pausedView: runner.pausedView,
  cutOffView: runner.cutOffView,
  repairing: runner.repairing,
  resume: lead.resume,
  difference: runner.difference,
  isRetryWaiting: runner.isRetryWaiting,
  crew,
};
// The prompt window and the project chat share it, so only one plan is made at a time.
const startPlan = createPlanStarter(db, planning);
const leadChat = createLeadChatRunner(db, {
  projectDir,
  projects,
  attachments,
  scratchDir,
  again,
  startPlan,
  describePlan: (planId) => describePlan(db, planning, runner.reviewState, planId),
});
// What this start picked up again, for one line on the page.
let pickedUp: PickedUp | null = null;
const previews = createPreviews({ appOrigins: [`http://${HOST}:${port}`, `http://localhost:${port}`] });
const app = buildServer({
  db,
  token,
  port,
  webDir: join(root, "packages", "web", "dist"),
  planning: { ...planning, startPlan },
  runner,
  chat,
  leadChat,
  attachments,
  previews,
  connections,
  projects: { ...projects, files: createProjectFiles(projects, leadChat) },
  github,
  pickup: () => pickedUp,
});
try {
  await app.listen({ host: HOST, port });
} catch (err) {
  if ((err as NodeJS.ErrnoException).code === "EADDRINUSE") {
    console.error(`Port ${port} is already in use. Close the program that uses it or set ACR_PORT.`);
    process.exit(settingsExitCode());
  }
  throw err;
}
// Clean up after the last run. Only now that we hold the data folder and the port: a second copy
// started by mistake stops above, and must not touch what the first copy is still running. Nobody has the token yet,
// so no request can come before this.
const cutOff = blockTasksFromLastRun(db, worktreesRoot);
if (cutOff.length > 0) console.log(`${cutOff.length} task(s) were running when the app stopped.`);
const collected = runner.finishCollecting();
if (collected.length > 0) {
  console.log(`Recorded ${collected.length} approved task(s) that were collected just before the last stop.`);
}
const inMain = runner.final.recover();
if (inMain.length > 0) {
  console.log(`Recorded ${inMain.length} plan(s) that went into the main branch just before the last stop.`);
}

// Stop every agent and check first, then close the server. What was running is saved as cut off and goes on
// at the next start.
let shuttingDown = false;
const running = () => [...lead.running(), ...runner.running(), ...chat.running(), ...leadChat.running()];
async function shutDown(): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  // When the window is closed, writing to it fails. That must not end the app before its agents.
  for (const out of [process.stdout, process.stderr]) out.on("error", () => {});
  if (running().length > 0 || runner.waitingRetries() > 0) {
    console.log("What is running now goes on when you start the app again.");
  }
  try {
    await Promise.all([
      lead.stopRunning(),
      runner.stopRunning(),
      chat.stopRunning(),
      leadChat.stopRunning(),
      previews.stopAll(),
      connections.stopRunning(),
      projects.stopRunning(),
      github.stopRunning(),
    ]);
    await app.close();
    dataLock.release();
    process.exit(0);
  } catch (err) {
    console.error(`Shutdown failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
process.on("SIGINT", () => void shutDown());
process.on("SIGTERM", () => void shutDown());
process.on("SIGHUP", () => void shutDown()); // the window was closed
if (process.platform === "win32") process.on("SIGBREAK", () => void shutDown());

// Before anybody has the token. The user can have it looked at again from the page.
await connections.check();
if (shuttingDown) await new Promise(() => {}); // closed meanwhile: shutDown ends the app
for (const { id, reason } of agents.list()) {
  // What the user switched off, or never switched on, is no news.
  if (reason !== null && agents.switchOf(id)?.chosenOn) console.log(`Agent ${id} cannot be used: ${reason}.`);
}

console.log(
  `Planning project: ${projects.current().dir} (lead: ${crew.view().lead.isChosen ? crew.view().lead.name : model})`,
);
// Two pages for the same work; the user takes the one they like. The token is in the #fragment, which
// browsers never send to servers.
console.log("Open the app with one of these links. Both show the same project and the same work:");
console.log(`  Tessera  http://${HOST}:${port}/#token=${token}`);
console.log(`  Studio   http://${HOST}:${port}/studio.html#token=${token}`);

// Carry on where the app was closed. Only now: the agents were just looked at. One part that fails must not
// stop the app from starting.
function carryOn<T>(what: string, work: () => T, otherwise: T): T {
  try {
    return work();
  } catch (err) {
    console.error(`Could not pick up ${what}: ${err instanceof Error ? err.message : String(err)}`);
    return otherwise;
  }
}
const nothing = { steps: 0, checks: 0, plans: 0, held: 0 };
const startPlans = () => resumePlans(db, startPlan.resume);
const plans = carryOn("the plans", startPlans, { started: 0, isDone: true });
// A plan that could not start yet, for example because the allowance is low, is tried again.
if (!plans.isDone) {
  const timer = setInterval(() => {
    if (shuttingDown || carryOn("the plans", startPlans, { started: 0, isDone: true }).isDone) {
      clearInterval(timer);
    }
  }, 30_000);
  timer.unref();
}
const work = carryOn("the steps", () => runner.resume(), nothing);
const answers =
  carryOn("the chat", () => chat.resume(), 0) + carryOn("the Lead's chat", () => leadChat.resume(), 0);
pickedUp = { id: randomBytes(8).toString("hex"), ...work, plans: work.plans + plans.started, answers };
const { steps, checks, held } = pickedUp;
if (steps + checks + pickedUp.plans + answers > 0) {
  console.log(
    `Picked up again: ${steps} step(s), ${checks + work.plans} check(s), ${plans.started} plan(s), ${answers} chat answer(s).`,
  );
}
if (held > 0) console.log(`${held} step(s) were cut off too often; press Go on for them on the page.`);

// Only when the starter of the stable version runs this app (npm run stable).
answerStarter({ running, shutDown: () => void shutDown() }, port);

// Only now, and a little later: it holds up the app, and the starter takes a version that does not answer in
// time for a broken one. Not while anything runs, because its time limits would be held up too: what is
// left waits for the next start.
await wait(CLEAN_UP_AFTER_MS, undefined, { ref: false });
const isStopped = () => shuttingDown || running().length > 0;
const cleaned = await removeOldFolders(db, { scratchDir, worktreesRoot }, { isStopped });
if (cleaned > 0) console.log(`Removed ${cleaned} old folder(s) of checks and finished tasks.`);
