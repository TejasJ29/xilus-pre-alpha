// OpenCode as a builder. Off until the user switches it on in Settings, and only with a model the user chose.
//
// OpenCode takes its limits from settings, which the user, a project, the computer's owner or a sign-in
// can change, and a run does not say what it could do. So this adapter gives it settings of the app's
// own and lets OpenCode print what came of them. The runner refuses the run unless that is exactly right.
//
// Measured with OpenCode 1.19.6. A newer one that prints something else is refused until this is checked.
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { getEnv } from "../exec-path.ts";
import type { AgentAdapter, LimitsCheck, LimitsProof, ModelOffer, ModelPick, ProofPlace } from "./adapter.ts";
import { createOpencodeReader, OPENCODE_TOOLS } from "./opencode-reader.ts";

// Not a name a user would pick. OpenCode falls back to its default agent when a name is unknown, so
// this one is made the default too, and the same limits are set for every other agent.
const AGENT = "control-room-builder";

// "provider/model" in OpenCode's words. The first character cannot make it look like an option.
const MODEL = /^[a-z0-9][\w.-]{0,60}\/[\w][\w./:@-]{0,120}$/i;

export type OpencodeOptions = {
  model?: string; // for example "opencode/some-model"; without it the user has to choose one
  // Only for tests: a pretend AI service on this computer, instead of the model's own.
  testServer?: string;
};

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const broken = (reason: string): LimitsCheck => ({ kind: "broken", reason });
const UNREADABLE: LimitsCheck = {
  kind: "missing",
  reason: "OpenCode did not say what it can do in a way this app understands",
};

// OpenCode keeps long tool results of all its sessions here, also the user's own, and lets every agent
// read them unless exactly this pattern is denied.
function toolOutputPattern(): string {
  const dataHome = getEnv(process.env, "XDG_DATA_HOME") || join(homedir(), ".local", "share");
  return join(dataHome, "opencode", "tool-output", "*");
}

// In OpenCode the last rule that fits wins, so the order matters.
function permissionRules(readOnly = false): Record<string, string | Record<string, string>> {
  return {
    "*": "deny", // commands, web, other agents, skills, questions, MCP tools, and whatever comes later
    read: { "*": "allow", "*.env": "deny", "*.env.*": "deny", "*.env.example": "allow" },
    glob: "allow",
    grep: "allow",
    // Also for write and apply_patch.
    edit: readOnly
      ? "deny"
      : {
          "*": "allow",
          ".git": "deny",
          ".git/*": "deny",
          "*/.git": "deny",
          "*/.git/*": "deny",
          // The next run would take settings and programs from these.
          ".opencode/*": "deny",
          "opencode.json": "deny",
          "opencode.jsonc": "deny",
        },
    external_directory: { "*": "deny", [toolOutputPattern()]: "deny" },
  };
}

function testProvider(model: string, baseURL: string): Json {
  if (!/^http:\/\/127\.0\.0\.1:\d+\//.test(baseURL))
    throw new Error("the test server must be on this computer");
  const slash = model.indexOf("/");
  const models = { [model.slice(slash + 1)]: { tool_call: true } };
  return { [model.slice(0, slash)]: { npm: "@ai-sdk/openai-compatible", options: { baseURL }, models } };
}

function configFor(model: string, testServer?: string, readOnly = false): Json {
  const permission = permissionRules(readOnly);
  return {
    model,
    small_model: model, // otherwise OpenCode picks another model for small work by itself
    default_agent: AGENT,
    share: "disabled",
    autoupdate: false,
    snapshot: false,
    // Both start programs by themselves after an edit, also ones from the project's own folder.
    formatter: false,
    lsp: false,
    permission,
    agent: { [AGENT]: { mode: "primary", model, permission } },
    ...(testServer === undefined ? {} : { provider: testProvider(model, testServer) }),
  };
}

const configDir = (ownDir: string) => join(ownDir, "config");
const homeDir = (ownDir: string) => join(ownDir, "home");

// Without what an agent may do: for questions that have no agent.
function plainSettings(ownDir: string): Record<string, string> {
  return {
    // Settings only. The sign-in is in OpenCode's data folder, which stays the user's own.
    XDG_CONFIG_HOME: configDir(ownDir),
    // OpenCode also takes settings and programs from ".opencode" in the home folder, and has no other
    // way to turn that off. The sign-in does not move with it.
    OPENCODE_TEST_HOME: homeDir(ownDir),
    // The conversation is saved in this file. It goes with the folder, because no secrets are hidden in it.
    OPENCODE_DB: join(ownDir, "sessions.db"),
    OPENCODE_DISABLE_PROJECT_CONFIG: "1",
    OPENCODE_DISABLE_EXTERNAL_SKILLS: "1",
    OPENCODE_DISABLE_CLAUDE_CODE: "1",
    OPENCODE_DISABLE_AUTOUPDATE: "1",
    OPENCODE_DISABLE_LSP_DOWNLOAD: "1",
    OPENCODE_DISABLE_MODELS_FETCH: "1",
  };
}

function settings({ ownDir, model, readOnly }: ProofPlace, testServer?: string): Record<string, string> {
  return {
    ...plainSettings(ownDir),
    OPENCODE_CONFIG_CONTENT: JSON.stringify(configFor(model, testServer, readOnly)),
  };
}

// OpenCode downloads its plugin package into every settings folder that seems to miss it. These say
// that it is there already, so nothing is downloaded.
function files(): Record<string, string> {
  const settingsDir = join("config", "opencode");
  const dependencies = { "@opencode-ai/plugin": "*" };
  return {
    [join(settingsDir, "package.json")]: JSON.stringify({ dependencies }),
    [join(settingsDir, "package-lock.json")]: JSON.stringify({ packages: { "": { dependencies } } }),
    [join(settingsDir, "node_modules", ".keep")]: "",
    [join("home", ".keep")]: "",
  };
}

function parseObject(text: string): Json | null {
  try {
    const value: unknown = JSON.parse(text);
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}

// `opencode debug paths`: lines such as "config     /some/folder".
export function checkPaths(answer: string, { ownDir }: Pick<ProofPlace, "ownDir">): LimitsCheck {
  const found = new Map(
    answer.split(/\r?\n/).map((line) => {
      const [name = "", ...rest] = line.split(/ +/);
      return [name, rest.join(" ")] as const;
    }),
  );
  const expected = { home: homeDir(ownDir), config: join(configDir(ownDir), "opencode") };
  for (const [name, folder] of Object.entries(expected)) {
    const path = found.get(name);
    if (path === undefined || path === "") return UNREADABLE;
    if (resolve(path) !== resolve(folder)) return broken(`OpenCode uses a ${name} folder of its own`);
  }
  return { kind: "kept" };
}

const isEmpty = (value: unknown) =>
  (isObject(value) && Object.keys(value).length === 0) || (Array.isArray(value) && value.length === 0);

// `opencode debug config`: the settings after everything was put together. They must be ours and
// nothing more, whatever a setting means: a new kind of setting is refused as well.
export function checkConfig(
  answer: string,
  { model, readOnly }: Pick<ProofPlace, "model" | "readOnly">,
  testServer?: string,
) {
  const found = parseObject(answer);
  if (found === null) return UNREADABLE;
  const ours = configFor(model, testServer, readOnly);
  // OpenCode adds an empty `options` to an agent.
  const plain = (key: string, value: unknown) => {
    if (key !== "agent" || !isObject(value) || Object.keys(value).length !== 1) return value;
    const [[name, agent] = []] = Object.entries(value);
    if (name !== AGENT || !isObject(agent) || !isEmpty(agent.options)) return value;
    return { [name]: Object.fromEntries(Object.entries(agent).filter(([part]) => part !== "options")) };
  };
  for (const key of new Set([...Object.keys(ours), ...Object.keys(found)])) {
    if (key === "$schema" || key === "username") continue; // these change nothing
    const value = Object.entries(found).find(([name]) => name === key)?.[1];
    const wanted = Object.entries(ours).find(([name]) => name === key)?.[1];
    // As text, because the order of the rules matters.
    if (JSON.stringify(plain(key, value)) === JSON.stringify(wanted)) continue;
    if (wanted === undefined && isEmpty(value)) continue;
    const name = /^[\w-]{1,40}$/.test(key) ? key : "unknown";
    return broken(`OpenCode has other settings than this app gave it: ${name}`);
  }
  return { kind: "kept" } as LimitsCheck;
}

type Rule = { permission: unknown; pattern: unknown; action: unknown };
const sameRule = (a: Rule, b: Rule) =>
  a.permission === b.permission && a.pattern === b.pattern && a.action === b.action;

function rulesInOrder(readOnly?: boolean): Rule[] {
  return Object.entries(permissionRules(readOnly)).flatMap(([permission, value]) =>
    typeof value === "string"
      ? [{ permission, pattern: "*", action: value }]
      : Object.entries(value).map(([pattern, action]) => ({ permission, pattern, action })),
  );
}

// `opencode debug agent <name>`: the tools it gives this agent and all its rules, OpenCode's own first.
export function checkAgent(
  answer: string,
  { model, readOnly }: Pick<ProofPlace, "model" | "readOnly">,
): LimitsCheck {
  const agent = parseObject(answer);
  if (agent === null || !isObject(agent.tools) || !Array.isArray(agent.permission)) return UNREADABLE;
  const usedModel = isObject(agent.model) ? `${agent.model.providerID}/${agent.model.modelID}` : "";
  if (agent.name !== AGENT || agent.mode !== "primary" || usedModel !== model) {
    return broken("OpenCode would use another agent or model than this app asked for");
  }
  const tools = Object.entries(agent.tools);
  if (tools.length === 0 || tools.some(([, on]) => typeof on !== "boolean")) return UNREADABLE;
  const extra = tools.filter(([name, on]) => on && !OPENCODE_TOOLS.has(name)).map(([name]) => name);
  // For some models (GPT) OpenCode has no other tool to edit files. It checks where a file is, but not
  // where it is moved to, so it could replace the .git file.
  if (extra.includes("apply_patch")) {
    return broken("with this model OpenCode edits files with apply_patch, which this app cannot limit");
  }
  if (extra.length > 0) {
    const names = extra.slice(0, 5).map((name) => (/^[\w-]{1,40}$/.test(name) ? name : "unknown"));
    return broken(`the builder would have tools it must not have: ${names.join(", ")}`);
  }
  // Our first rule denies everything, so only what comes last counts, and that must be our rules.
  const ours = rulesInOrder(readOnly);
  const last = agent.permission.slice(-ours.length).map((rule) => (isObject(rule) ? rule : {}) as Rule);
  const isOurs = last.length === ours.length && ours.every((rule, i) => sameRule(rule, last.at(i)!));
  return isOurs ? { kind: "kept" } : broken("OpenCode has other rules for its tools than this app gave it");
}

const proofWith = (testServer?: string): LimitsProof => ({
  followsLinks: true,
  provesReading: true, // its rules then deny every edit, and must be exactly ours
  // A part of OpenCode loads plugins (programs) from here, also when plugins and project settings are off.
  refuses: [".opencode", "opencode.json", "opencode.jsonc"],
  files,
  settings: (place) => settings(place, testServer),
  questions: [
    // First the ones that load the least.
    { args: ["--pure", "debug", "paths"], check: checkPaths },
    { args: ["--pure", "debug", "config"], check: (text, place) => checkConfig(text, place, testServer) },
    { args: ["--pure", "debug", "agent", AGENT], check: checkAgent },
  ],
});

const MAX_MODELS = 1000;
const isPrice = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

// `opencode models --verbose`: a line "provider/model", then what is known about it as JSON over many
// lines, and so on. A model whose part cannot be read is still offered, without a price.
export function readModels(answer: string): ModelOffer[] {
  const found = new Map<string, ModelOffer>();
  const lines = answer.split(/\r?\n/);
  const starts = lines.flatMap((line, at) => (MODEL.test(line) ? [at] : []));
  for (const [i, at] of starts.entries()) {
    if (found.size >= MAX_MODELS) break;
    const id = lines.at(at)!;
    const about = parseObject(lines.slice(at + 1, starts.at(i + 1) ?? lines.length).join("\n"));
    const { cost, capabilities } = about ?? {};
    // Without tools a model cannot change a file.
    if (isObject(capabilities) && capabilities.toolcall === false) continue;
    const isKnown = isObject(cost) && isPrice(cost.input) && isPrice(cost.output);
    const price = isKnown ? { input: cost.input as number, output: cost.output as number } : null;
    found.set(id, { id, price });
  }
  return [...found.values()];
}

const modelPick: ModelPick = {
  args: ["--pure", "models", "--verbose"],
  files,
  settings: plainSettings,
  read: readModels,
  isModel: (id) => MODEL.test(id),
  companyOf: (id) => id.slice(0, id.indexOf("/")),
  ownCompany: "opencode",
};

export function createOpencodeAdapter({ model, testServer }: OpencodeOptions = {}): AgentAdapter {
  if (model !== undefined && !MODEL.test(model)) {
    throw new Error('the OpenCode model must look like "provider/model"');
  }
  const agent = { id: "opencode", name: "OpenCode", bestFor: "documentation and small changes" };
  return {
    id: "opencode",
    name: "OpenCode",
    program: "opencode",
    versionArgs: ["--version"],
    agents: [{ ...agent, model: model ?? "" }],
    modelPick,
    canThink: true,
    // The prompt always goes on stdin: it can then never be read as an option, and has no length limit.
    // Without --title OpenCode asks the model for one, with the prompt.
    launch: ({ prompt, model: chosen }) => ({
      args: ["run", "--pure", "--format", "json", "--agent", AGENT, "--model", chosen, "--title", "Task"],
      stdin: prompt,
    }),
    createReader: createOpencodeReader,
    proof: proofWith(testServer),
  };
}
