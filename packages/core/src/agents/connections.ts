// What the Connectors page in Settings shows: which AI tools are on this computer, which can be used, and
// the user's switches.
//
// Looking never starts an agent. A tool is only asked for its version and, if it has such a command,
// whether the user is signed in and which models there are. Nothing a tool prints is passed on, except a
// version number and the names and prices of models.
import { mkdirSync, mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { getEnv } from "../exec-path.ts";
import { removeFolder } from "../remove-folder.ts";
import { clean } from "../runner/redact.ts";
import { askModels, proveLimits, type AgentRun, type RunExtras } from "../runner/run-agent.ts";
import { saveAgentSwitch, saveAgreedSwitch, savedChoices } from "../storage/agent-switches.ts";
import type { Database } from "../storage/db.ts";
import type { AgentAdapter, ModelOffer } from "./adapter.ts";
import { isClaudeModel, type Crew, type CrewRole, type CrewView, type Member } from "./crew.ts";
import { checkInstalled, NO_ANSWER, NOT_INSTALLED, runBriefly, versionIn } from "./check-installed.ts";
import { KNOWN_TOOLS, type KnownTool } from "./known-tools.ts";
import type { AgentRegistry } from "./registry.ts";

export type ToolState =
  "checking" | "ready" | "off" | "needs_sign_in" | "coming_later" | "cannot_start" | "not_found";

export type ToolAgent = { id: string; name: string; on: boolean; available: boolean; reason: string | null };

// Only for a tool that works with models of many companies.
export type ToolModels = {
  offers: (ModelOffer & { company: string })[]; // empty: not known now
  agreed: string | null; // the model the user said yes to; it is the one in use when the tool is on
  ownCompany: string;
  isProving: boolean; // it is being switched on: its limits are looked at
};

export type Tool = {
  id: string;
  name: string;
  maker: string;
  job: string;
  state: ToolState;
  isSupported: boolean; // false: the app only looks whether it is there
  isInstalled: boolean | null; // null: not known (not looked yet, or held off by the setting)
  isSignedIn: boolean | null; // null: the app cannot tell
  // The switch for the whole tool. Null: it has none, see `canLead` in adapter.ts.
  on: boolean | null;
  isHeldOff: boolean; // by ACR_AGENTS_OFF, which is stronger than any switch
  version: string | null;
  why: string | null;
  note: string | null;
  installCommand: string | null;
  installUrl: string | null;
  signInCommand: string | null;
  agents: ToolAgent[];
  models: ToolModels | null;
  // The models it can lead, review or chat with now. `isAgreed`: no question is needed before it does.
  leadModels: { id: string; name: string; isAgreed: boolean }[];
};

export type ConnectionsView = {
  checkedAt: string | null;
  isChecking: boolean;
  isWindows: boolean; // the commands are for PowerShell
  tools: Tool[];
  crew: CrewView | null; // who leads, reviews and chats
};

export type SwitchResult = { ok: true } | { ok: false; kind: "not_found" | "refused"; reason: string };

// `hasAgreed`: the user was told what the tool means with this model, and said yes.
export type ToolChange = { on: false } | { on: true; model?: string; hasAgreed?: boolean };

export type MemberChange = Member & { hasAgreed?: boolean };

export type Connections = {
  view: () => ConnectionsView;
  // Looks again. Calls while one runs share it.
  check: () => Promise<ConnectionsView>;
  setAgent: (agentId: string, on: boolean) => SwitchResult;
  // Switching on a tool that needs a proof of its limits takes as long as the proof (at most PROOF_LIMIT_MS).
  setTool: (toolId: string, change: ToolChange) => Promise<SwitchResult>;
  // Who leads, reviews or chats. Null: the same as the Lead. Takes as long as setTool.
  setMember: (role: CrewRole, member: MemberChange | null) => Promise<SwitchResult>;
};

// `stopRunning` is for the closing of the app: it ends a check that is running, and no tool is started after it.
export type RunningConnections = Connections & { stopRunning: () => Promise<void> };

export type ConnectionsOptions = {
  // All only for tests.
  tools?: KnownTool[];
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  timeLimitMs?: number;
  proofLimitMs?: number;
  extras?: RunExtras; // for the questions about models and limits
};
type Options = ConnectionsOptions & { crew?: Crew };

// Below the minute after which the server closes a silent connection: the page waits for the answer.
const PROOF_LIMIT_MS = 45_000;
const STILL_LOOKING = "the app is still looking at the AI tools; try again in a moment";
const HELD_OFF = "the ACR_AGENTS_OFF setting keeps it off; change the setting and restart the app";
const STOP_GRACE_MS = 5_000;
const MODELS_LIMIT_MS = 8_000; // short, because the start of the app waits for it

// The result of one look at one tool. `problem` is what the registry says about its agents.
type Look = {
  state: "ready" | "needs_sign_in" | "cannot_start" | "not_found";
  version: string | null;
  why: string | null;
  problem: string | null;
  isSignedIn: boolean | null;
  models?: ModelOffer[];
};

const SCRIPT_ENDINGS = [".cmd", ".ps1", ".bat"];

// Where installers usually put programs: [environment variable, folders under it...].
const WINDOWS_FOLDERS = [
  ["USERPROFILE", ".local", "bin"],
  ["USERPROFILE", ".opencode", "bin"],
  ["USERPROFILE", "scoop", "shims"],
  ["APPDATA", "npm"],
  ["LOCALAPPDATA", "Microsoft", "WinGet", "Links"],
  ["LOCALAPPDATA", "Programs", "OpenAI", "Codex", "bin"],
];
const HOME_FOLDERS = [
  ["HOME", ".local", "bin"],
  ["HOME", ".opencode", "bin"],
  ["HOME", ".npm-global", "bin"],
];
const SYSTEM_FOLDERS = ["/usr/local/bin", "/opt/homebrew/bin"];

function usualFolders(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string[] {
  const windows = platform === "win32";
  const fromEnv = (windows ? WINDOWS_FOLDERS : HOME_FOLDERS).flatMap(([variable, ...rest]) => {
    const base = getEnv(env, variable!);
    // Full local paths only: no folder relative to where we are, and none on the network.
    return base && isAbsolute(base) && !/^[\\/]{2}/.test(base) ? [join(base, ...rest)] : [];
  });
  return windows ? fromEnv : [...fromEnv, ...SYSTEM_FOLDERS];
}

function isFile(path: string): boolean {
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed folders and names, only looked at
    return statSync(path, { throwIfNoEntry: false })?.isFile() === true;
  } catch {
    return false;
  }
}

// For a tool that is not on PATH: is it on the computer all the same? Only looks whether a file
// exists. What is found here is never started.
function lookAround(program: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform): Look {
  const folders = usualFolders(env, platform);
  const found = (endings: string[]) =>
    folders.some((folder) => endings.some((end) => isFile(join(folder, program + end))));
  const cannot = (why: string): Look => ({
    state: "cannot_start",
    version: null,
    why,
    problem: "it cannot be started",
    isSignedIn: null,
  });
  const notOnPath =
    "It is on this computer, but not where this app starts programs from: its folder is not on PATH. " +
    "Add the folder to PATH and restart the app.";
  if (platform !== "win32") {
    if (found([""])) return cannot(notOnPath);
  } else if (found([".exe", ".com"])) {
    return cannot(notOnPath);
  } else if (found(SCRIPT_ENDINGS)) {
    return cannot(
      "It is installed as a script (as npm does it), which this app cannot start safely. " +
        "Use the native installer instead.",
    );
  }
  return {
    state: "not_found",
    version: null,
    why: "It was not found on this computer. If you have just installed it, restart the app.",
    problem: NOT_INSTALLED,
    isSignedIn: null,
  };
}

// Yes, no, or unknown (null). Only the yes or no is read: the answer also holds account details.
async function signedIn(
  tool: KnownTool,
  { program, signInFolder }: Asked,
  signal: AbortSignal,
  { timeLimitMs, extras }: ConnectionsOptions,
): Promise<boolean | null> {
  const question = tool.signIn?.ask;
  if (!question) return null;
  const values = signInFolder && { [signInFolder.variable]: signInFolder.path };
  const more = {
    prefixArgs: extras?.prefixArgs,
    settings: values && { toolId: tool.id, ownDir: signInFolder.path, values },
  };
  const ask = (args: string[]) => runBriefly(program, args, timeLimitMs, signal, more);
  const help = await ask(question.helpArgs);
  if (help.kind !== "ended" || help.code !== 0 || !help.output.includes(question.helpSays)) return null;
  const status = await ask(question.statusArgs);
  if (status.kind !== "ended") return null;
  if (question.noSays !== undefined) {
    if (status.code === 0) return true;
    const lines = `${status.output}\n${status.errors}`.split(/\r?\n/);
    return lines.includes(question.noSays) ? false : null;
  }
  try {
    // The exit code is not looked at: "not signed in" may well end with an error code.
    const answer = (JSON.parse(status.output) as { loggedIn?: unknown } | null)?.loggedIn;
    return typeof answer === "boolean" ? answer : null;
  } catch {
    return null;
  }
}

// Two empty folders outside every project, for a tool to be asked in: it could take settings from the
// folder it is in, and may write into the git folder above it. Gone afterwards.
async function inOwnFolders<T>(work: (place: { cwd: string; ownDir: string }) => Promise<T>): Promise<T> {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- a new folder with a fixed name
  const root = mkdtempSync(join(tmpdir(), "control-room-"));
  try {
    const place = { cwd: join(root, "work"), ownDir: join(root, "settings") };
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- in the folder made just above
    mkdirSync(place.cwd);
    return await work(place);
  } finally {
    try {
      removeFolder(root);
    } catch {
      console.error("could not remove a temporary folder of the look at the AI tools");
    }
  }
}

// The models the user can choose. Empty when the tool does not say.
async function findModels(
  adapter: AgentAdapter,
  { timeLimitMs = MODELS_LIMIT_MS, extras }: ConnectionsOptions,
  signal: AbortSignal,
): Promise<ModelOffer[]> {
  const pick = adapter.modelPick;
  if (pick === undefined || signal.aborted) return [];
  try {
    const answer = await inOwnFolders(async (place) => {
      const asking = askModels(adapter, pick, place, adapter.program, { timeoutMs: timeLimitMs }, extras);
      const stop = () => asking.stop();
      signal.addEventListener("abort", stop);
      return asking.done.finally(() => signal.removeEventListener("abort", stop));
    });
    // The names are shown and saved, so nothing that looks like a key.
    return answer === null ? [] : pick.read(answer).filter(({ id }) => pick.isModel(id) && clean(id) === id);
  } catch {
    return [];
  }
}

type Asked = Pick<AgentAdapter, "program" | "versionArgs" | "signInFolder">;

async function look(
  tool: KnownTool,
  adapter: Asked,
  options: ConnectionsOptions,
  signal: AbortSignal,
): Promise<Look> {
  const { env = process.env, platform = process.platform, timeLimitMs } = options;
  const { program, versionArgs } = adapter;
  const run = await runBriefly(program, versionArgs, timeLimitMs, signal);
  if (run.kind === "not_installed") return lookAround(program, env, platform);
  if (run.kind !== "ended" || run.code !== 0) {
    const why =
      "It is installed, but did not answer the version check. Check again; if that does not help, install it again.";
    return { state: "cannot_start", version: null, why, problem: NO_ANSWER, isSignedIn: null };
  }
  const version = versionIn(run.output);
  const isSignedIn = await signedIn(tool, adapter, signal, options);
  if (isSignedIn === false) {
    const why = "You are not signed in. Sign in, then check again.";
    return { state: "needs_sign_in", version, why, problem: "you are not signed in to it", isSignedIn };
  }
  const isUnknown = tool.signIn?.ask !== undefined && isSignedIn === null;
  const why = isUnknown ? "Whether you are signed in could not be checked." : null;
  return { state: "ready", version, why, problem: null, isSignedIn };
}

// The same for a tool the app works with. When it cannot be asked for the sign-in: if it offers models of
// other companies, the user has signed in to one of those; if not, the app cannot tell.
async function lookWithModels(
  tool: KnownTool,
  adapter: AgentAdapter,
  options: ConnectionsOptions,
  signal: AbortSignal,
): Promise<Look> {
  const found = await look(tool, adapter, options, signal);
  const pick = adapter.modelPick;
  if (pick === undefined || found.state !== "ready") return found;
  const models = await findModels(adapter, options, signal);
  const hasOthers = models.some(({ id }) => pick.companyOf(id) !== pick.ownCompany);
  const isSignedIn = tool.signIn?.ask === undefined ? hasOthers || null : found.isSignedIn;
  const why = models.length > 0 ? found.why : "It did not say which models there are, so none can be chosen.";
  return { ...found, isSignedIn, why, models };
}

// Copied by the user into PowerShell on Windows, elsewhere into a shell. With a folder of the app it holds
// for this one command only, so the user's own sign-in stays as it is.
export function signInCommand(
  command: string,
  folder: AgentAdapter["signInFolder"],
  isWindows: boolean,
): string {
  if (folder === undefined) return command;
  const { variable, path } = folder;
  // PowerShell also takes curly quotes as quotes.
  if (!isWindows) return `${variable}='${path.replaceAll("'", `'\\''`)}' ${command}`;
  const quoted = `'${path.replace(/['\u2018-\u201b]/g, "$&$&")}'`;
  return `$env:${variable} = ${quoted}; ${command}; Remove-Item Env:${variable}`;
}

type Proving = { cancel: () => void; done: Promise<string | null> };

export function createConnections(
  db: Database,
  registry: AgentRegistry,
  adapters: AgentAdapter[],
  options: Options = {},
): RunningConnections {
  const { tools = KNOWN_TOOLS, platform = process.platform, crew } = options;
  const looks = new Map<string, Look>();
  const closing = new AbortController();
  const { signal } = closing;
  const provings = new Map<string, Proving>(); // tools that are being switched on
  let checkedAt: string | null = null;
  let running: Promise<ConnectionsView> | undefined;

  // The model the user said yes to, for each tool that needs that.
  const agreed = new Map<string, string>();

  // The saved choices count from the start. One for an agent the app no longer has does nothing.
  const saved = savedChoices(db);
  for (const { id, modelPick } of adapters) {
    if (modelPick === undefined) continue;
    const model = saved.get(id)?.model ?? null;
    if (model !== null && modelPick.isModel(model)) {
      agreed.set(id, model);
      registry.setModel(id, model);
    }
    // Off until the user has agreed, whatever is or is not saved.
    if (saved.get(id)?.on !== true || !agreed.has(id)) registry.setSwitch(id, false);
  }
  for (const [id, { on }] of saved) if (!on) registry.setSwitch(id, false);

  // A yes counts for the model, whichever work it was given for.
  const hasYes = (id: string, model: string) => agreed.get(id) === model || crew?.hasYes(id, model) === true;

  function leadModelsOf(adapter: AgentAdapter): Tool["leadModels"] {
    if (crew === undefined || !adapter.canThink) return [];
    if (adapter.modelPick === undefined) {
      return adapter.agents.map(({ model, name }) => ({ id: model, name, isAgreed: true }));
    }
    const offers = looks.get(adapter.id)?.models ?? [];
    return offers.map(({ id }) => ({ id, name: id, isAgreed: hasYes(adapter.id, id) }));
  }

  const adapterOf = (tool: KnownTool) => adapters.find((adapter) => adapter.id === tool.id);

  function agentsOf(adapter: AgentAdapter): ToolAgent[] {
    const all = registry.list();
    return adapter.agents.map(({ id }) => {
      const { name, available, reason } = all.find((status) => status.id === id)!;
      const { chosenOn, heldOff } = registry.switchOf(id)!;
      // The registry only says "switched off"; here the user also learns why a switch would not help.
      const why = heldOff ? "the ACR_AGENTS_OFF setting keeps it switched off" : reason;
      return { id, name, on: chosenOn && !heldOff, available, reason: why };
    });
  }

  const isChecking = () => running !== undefined || checkedAt === null;

  function stateOf(tool: KnownTool, agents: ToolAgent[] | null): Pick<Tool, "state" | "version" | "why"> {
    const held = agents?.every(({ id }) => registry.switchOf(id)!.heldOff) === true;
    // Held off by the setting: the tool is never started, so nothing more is known about it.
    if (held) {
      return { state: "off", version: null, why: "The ACR_AGENTS_OFF setting keeps it switched off." };
    }
    if (isChecking()) return { state: "checking", version: null, why: null };
    const found = looks.get(tool.id);
    if (!found) return { state: "cannot_start", version: null, why: "Its check failed." };
    const { state, version, why } = found;
    const usable = state === "ready" || state === "needs_sign_in";
    if (agents === null) {
      // No adapter: never ready, whatever the look said.
      if (state === "not_found" || (state === "cannot_start" && found.problem !== NO_ANSWER)) {
        return { state, version, why };
      }
      const silent = version === null ? " It did not tell its version." : "";
      return { state: "coming_later", version, why: `This app cannot work with it yet.${silent}` };
    }
    if (usable && agents.every(({ on }) => !on)) {
      const isNew = adapterOf(tool)?.modelPick !== undefined && !agreed.has(tool.id);
      const off = isNew ? "It stays off until you switch it on here." : "You switched it off.";
      return { state: "off", version, why: why ?? off };
    }
    return { state, version, why };
  }

  function modelsOf(adapter: AgentAdapter): ToolModels | null {
    const pick = adapter.modelPick;
    if (pick === undefined) return null;
    const offers = (looks.get(adapter.id)?.models ?? []).map((offer) => ({
      ...offer,
      company: pick.companyOf(offer.id),
    }));
    const isProving = provings.has(adapter.id);
    return { offers, agreed: agreed.get(adapter.id) ?? null, ownCompany: pick.ownCompany, isProving };
  }

  function toolView(tool: KnownTool): Tool {
    const adapter = adapterOf(tool);
    const agents = adapter ? agentsOf(adapter) : null;
    const { state, version, why } = stateOf(tool, agents);
    const missing = state === "not_found" || state === "cannot_start";
    const command = tool.installCommand?.[platform === "win32" ? "windows" : "other"] ?? null;
    const isHeldOff = adapter !== undefined && registry.switchOf(adapter.id)?.heldOff === true;
    // What an earlier look said does not count while a new one runs.
    const found = isHeldOff || isChecking() ? undefined : looks.get(tool.id);
    const isThere = found?.state === "ready" || found?.state === "needs_sign_in";
    // Also offered when the answer is unknown: the user may know that they are not signed in.
    const signIn = adapter !== undefined && isThere && found.isSignedIn !== true;
    return {
      id: tool.id,
      name: tool.name,
      maker: tool.maker,
      job: tool.job,
      state,
      isSupported: adapter !== undefined,
      isInstalled: found === undefined ? null : found.state !== "not_found",
      isSignedIn: found?.isSignedIn ?? null,
      on:
        adapter === undefined || adapter.canLead ? null : !isHeldOff && registry.switchOf(tool.id)!.chosenOn,
      isHeldOff,
      version,
      why,
      note: tool.note ?? null,
      installCommand: missing ? command : null,
      installUrl: missing ? tool.installUrl : null,
      signInCommand:
        signIn && tool.signIn
          ? signInCommand(tool.signIn.command, adapter.signInFolder, platform === "win32")
          : null,
      agents: agents ?? [],
      models: adapter === undefined ? null : modelsOf(adapter),
      leadModels: adapter === undefined ? [] : leadModelsOf(adapter),
    };
  }

  const view = (): ConnectionsView => ({
    checkedAt,
    isChecking: isChecking(),
    isWindows: platform === "win32",
    tools: tools.map(toolView),
    crew: crew?.view() ?? null,
  });

  async function lookAtAll(): Promise<void> {
    looks.clear();
    const connected = registry.recheck(async (adapter) => {
      const tool = tools.find(({ id }) => id === adapter.id);
      // An adapter without an entry here is only checked, not shown.
      if (!tool) return checkInstalled(adapter, options.timeLimitMs, signal);
      const found = await lookWithModels(tool, adapter, options, signal);
      looks.set(tool.id, found);
      return found.problem;
    });
    const later = tools
      .filter((tool) => !adapterOf(tool))
      // A tool without an adapter has no sign-in that would matter.
      .map(async (tool) =>
        looks.set(tool.id, await look({ ...tool, signIn: undefined }, tool, options, signal)),
      );
    await Promise.allSettled([connected, ...later]);
  }

  function check(): Promise<ConnectionsView> {
    running ??= lookAtAll().then(() => {
      checkedAt = new Date().toISOString();
      running = undefined;
      return view();
    });
    return running;
  }

  const refused = (reason: string): SwitchResult => ({ ok: false, kind: "refused", reason });

  // Neither a switch nor the setting keeps it off.
  const isOn = (id: string) => {
    const state = registry.switchOf(id);
    return state !== null && state.chosenOn && !state.heldOff;
  };

  // While Claude leads, it does not ask the switches, and needs somebody to give work to: so it cannot be
  // switched off altogether. Another AI can always be: then nothing more is sent to its company, and the
  // Lead waits until it is on again or another one is chosen.
  const mustStay = ({ id, canLead }: AgentAdapter) =>
    canLead === true && (crew === undefined || crew.uses(id).includes("lead"));
  function leavesNoLead(goingOff: string): boolean {
    const leads = adapters.filter(mustStay);
    const now = leads.flatMap(({ id, agents }) =>
      agents.filter((agent) => isOn(agent.id)).map((agent) => ({ toolId: id, agentId: agent.id })),
    );
    return now.length > 0 && now.every(({ toolId, agentId }) => [toolId, agentId].includes(goingOff));
  }

  function setSwitch(id: string, on: boolean): SwitchResult {
    const { chosenOn, heldOff } = registry.switchOf(id)!;
    if (on && heldOff) {
      return refused(HELD_OFF);
    }
    if (!on && leavesNoLead(id)) {
      const names = adapters.filter(mustStay).map(({ name }) => name);
      return refused(
        `the Lead works with ${names.join(" or ")}, so at least one of its agents has to stay on`,
      );
    }
    // Saved first: a choice that could not be kept must not count.
    if (chosenOn !== on) saveAgentSwitch(db, id, on);
    registry.setSwitch(id, on);
    return { ok: true };
  }

  function setAgent(agentId: string, on: boolean): SwitchResult {
    const adapter = adapters.find(({ agents }) => agents.some(({ id }) => id === agentId));
    if (!adapter) return { ok: false, kind: "not_found", reason: "this app has no such agent" };
    // Its yes and its proof belong to the whole tool.
    if (on && adapter.modelPick !== undefined) return refused(`switch on ${adapter.name} as a whole`);
    // As in setTool: the newest word counts, also while the tool is being switched on.
    if (!on) provings.get(adapter.id)?.cancel();
    return setSwitch(agentId, on);
  }

  async function setTool(toolId: string, change: ToolChange): Promise<SwitchResult> {
    const adapter = adapters.find(({ id }) => id === toolId);
    if (!adapter) {
      const tool = tools.find(({ id }) => id === toolId);
      if (tool) return refused(`this app cannot work with ${tool.name} yet`);
      return { ok: false, kind: "not_found", reason: "this app has no such tool" };
    }
    if (change.on && adapter.modelPick !== undefined && !registry.switchOf(toolId)!.heldOff) {
      return switchOnWithProof(adapter, change);
    }
    // Switched off while it is being switched on: the newest word counts.
    if (!change.on) provings.get(toolId)?.cancel();
    return setSwitch(toolId, change.on);
  }

  async function switchOnWithProof(
    adapter: AgentAdapter,
    { model = agreed.get(adapter.id), hasAgreed }: { model?: string; hasAgreed?: boolean },
  ): Promise<SwitchResult> {
    const result = await prove(adapter, model, hasAgreed);
    return result.ok ? switchOnWith(adapter.id, model!) : result;
  }

  function switchOnWith(id: string, model: string): SwitchResult {
    // Saved first, as above.
    saveAgreedSwitch(db, id, model);
    agreed.set(id, model);
    registry.setModel(id, model);
    registry.setSwitch(id, true);
    return { ok: true };
  }

  async function setMember(role: CrewRole, change: MemberChange | null): Promise<SwitchResult> {
    if (crew === undefined) return refused("this cannot be chosen here");
    if (change === null) {
      if (role === "lead") return refused("choose who leads");
      crew.set(role, null);
      return { ok: true };
    }
    const { tool, model, hasAgreed } = change;
    const adapter = adapters.find(({ id }) => id === tool);
    if (!adapter) return { ok: false, kind: "not_found", reason: "this app has no such tool" };
    if (!adapter.canThink) return refused(`${adapter.name} can only build`);
    if (adapter.modelPick === undefined) {
      if (!isClaudeModel(adapter, model)) return refused(`${adapter.name} has no such model`);
      const found = looks.get(tool);
      if (isChecking()) return refused(STILL_LOOKING);
      if (registry.switchOf(tool)!.heldOff) return refused(HELD_OFF);
      if (found?.state !== "ready")
        return refused(`${adapter.name} cannot be used now: ${found?.problem ?? "its check failed"}`);
      // Somebody has to be there for the steps, as in leavesNoLead.
      if (role === "lead" && !adapter.agents.some(({ id }) => isOn(id))) {
        const own = adapter.agents.find((agent) => agent.model === model)!;
        const result = setSwitch(own.id, true);
        if (!result.ok) return result;
      }
    } else {
      if (registry.switchOf(tool)!.heldOff) return refused(HELD_OFF);
      const result = await prove(adapter, model, hasAgreed);
      if (!result.ok) return result;
      // On for the steps too. What it builds with stays, if the user has chosen that before.
      if (!isOn(tool)) switchOnWith(tool, agreed.get(tool) ?? model);
    }
    crew.set(role, { tool, model });
    return { ok: true };
  }

  // The user must have said yes to exactly this model, and the tool must show that it keeps its limits.
  // It has to show that again before every run, so this is no permission for later.
  async function prove(
    adapter: AgentAdapter,
    model: string | undefined,
    hasAgreed: boolean | undefined,
  ): Promise<SwitchResult> {
    const { id, name } = adapter;
    if (provings.has(id)) return refused(`${name} is already being switched on; wait a moment`);
    if (signal.aborted) return refused("the app is closing");
    if (isChecking()) return refused(STILL_LOOKING);
    const found = looks.get(id);
    if (found?.state !== "ready") {
      return refused(`${name} cannot be used now: ${found?.problem ?? "its check failed"}`);
    }
    if (model === undefined || !found.models?.some((offer) => offer.id === model)) {
      return refused(`choose one of the models ${name} offers now`);
    }
    if (!hasYes(id, model) && hasAgreed !== true) {
      return refused(`${name} needs your OK for this model first`);
    }

    let proof: AgentRun<string | null> | undefined;
    let isCancelled = false;
    const cancel = () => {
      isCancelled = true;
      proof?.stop();
    };
    const limits = { timeoutMs: options.proofLimitMs ?? PROOF_LIMIT_MS, stopGraceMs: STOP_GRACE_MS };
    const work = inOwnFolders((place) => {
      proof = proveLimits(adapter, { ...place, model }, adapter.program, limits, options.extras);
      return proof.done;
    }).catch(() => "the look at its limits failed");
    provings.set(id, { cancel, done: work });
    const problem = await work.finally(() => provings.delete(id));
    if (isCancelled) return refused(`${name} was not switched on: it was stopped before that`);
    if (problem !== null) {
      return refused(`${name} was not switched on, because it did not prove its limits: ${problem}`);
    }
    return { ok: true };
  }

  async function stopRunning(): Promise<void> {
    closing.abort();
    const proofs = [...provings.values()];
    for (const { cancel } of proofs) cancel();
    await Promise.all([running, ...proofs.map(({ done }) => done)]);
  }

  return { view, check, setAgent, setTool, setMember, stopRunning };
}
