// Behaves like the real OpenCode (measured with 1.19.6) where the app relies on it, for tests.
// Usage: fake-opencode.mjs <behaviour as JSON> <OpenCode's own arguments>
// For the behaviour see FakeOpencode in ../test-helpers.ts.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { setInterval } from "node:timers";
/* eslint-disable security/detect-non-literal-fs-filename, security/detect-object-injection -- all from our own tests */

const does = JSON.parse(process.argv[2]);
const args = process.argv.slice(3);
const env = process.env;
const print = (value) => process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);

// Later settings win, but a key keeps the place it had first: that is how a rule of the user can end
// up behind "*": "deny".
function merge(a, b) {
  const out = { ...a };
  for (const [key, value] of Object.entries(b)) {
    const both = [out[key], value].every((v) => typeof v === "object" && v !== null && !Array.isArray(v));
    out[key] = both ? merge(out[key], value) : value;
  }
  return out;
}

const home = env.OPENCODE_TEST_HOME ?? homedir();
const configHome = join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "opencode");
const dataHome = join(env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "opencode");

function config() {
  const read = (file) => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {});
  let all = read(join(configHome, "opencode.json"));
  if (env.OPENCODE_DISABLE_PROJECT_CONFIG !== "1") all = merge(all, read("opencode.json"));
  all = merge(all, read(join(home, ".opencode", "opencode.json")));
  all = merge({ agent: {}, mode: {}, plugin: [], command: {} }, all);
  all = merge(all, JSON.parse(env.OPENCODE_CONFIG_CONTENT ?? "{}"));
  for (const agent of Object.values(all.agent)) agent.options ??= {};
  return { ...merge(all, does.managed ?? {}), username: "somebody" };
}

const rules = (permission) =>
  Object.entries(permission ?? {}).flatMap(([name, value]) =>
    Object.entries(typeof value === "string" ? { "*": value } : value).map(([pattern, action]) => ({
      permission: name,
      pattern,
      action,
    })),
  );

function agent(name) {
  const all = config();
  const toolOutput = join(dataHome, "tool-output", "*");
  const list = [
    ...rules({ "*": "allow", external_directory: { "*": "ask", [toolOutput]: "allow" } }),
    ...rules(all.permission),
    ...rules(all.agent[name].permission),
  ];
  const outside = { permission: "external_directory", pattern: toolOutput };
  if (!list.some((r) => r.action === "deny" && r.pattern === toolOutput))
    list.push({ ...outside, action: "allow" });
  // Good enough here: a tool is on unless the last rule about it as a whole is "deny".
  const isOn = (tool) => {
    const last = list.findLast((r) => (r.permission === "*" || r.permission === tool) && r.pattern === "*");
    return last.action !== "deny";
  };
  const [providerID, ...model] = all.agent[name].model.split("/");
  const editors = model.join("/").includes("gpt-") ? ["apply_patch"] : ["edit", "write"];
  const names = ["invalid", "bash", "read", "glob", "grep", "task", "webfetch", "skill", ...editors];
  const permissionOf = (tool) => (editors.includes(tool) ? "edit" : tool);
  const tools = Object.fromEntries(names.map((tool) => [tool, isOn(permissionOf(tool))]));
  const { mode } = all.agent[name];
  return {
    name,
    mode,
    permission: list,
    options: {},
    model: { providerID, modelID: model.join("/") },
    tools,
  };
}

async function run() {
  let prompt = "";
  for await (const chunk of process.stdin) prompt += chunk;
  for (const [path, text] of Object.entries(does.write ?? {})) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
  const isAnswered = does.sayAnswered !== undefined && prompt.includes("\nThe answer:\n");
  const said = (isAnswered ? does.sayAnswered : does.say) ?? "done";
  // A string is printed as it is, to test output that is no JSON. {long: n} is a line of n characters.
  const lines = does.lines ?? [
    { type: "step_start", sessionID: "ses_1", part: {} },
    { type: "text", sessionID: "ses_1", part: { text: said } },
    { type: "step_finish", sessionID: "ses_1", part: { reason: "stop", tokens: {}, cost: 0 } },
  ];
  const textOf = (line) => (line.long ? "x".repeat(line.long) : JSON.stringify(line));
  const print = (line) => process.stdout.write(`${typeof line === "string" ? line : textOf(line)}\n`);
  lines.forEach(print);
  return prompt;
}

// What the real one prints: a line with the name, then what it knows about the model.
function printModels() {
  for (const [name, about] of Object.entries(does.models ?? {})) {
    process.stdout.write(`${name}\n`);
    print({ id: name.slice(name.indexOf("/") + 1), options: {}, ...about });
  }
}

const words = args.filter((arg) => arg !== "--pure" && arg !== "debug");
const step = words[0]; // paths, config, agent, models or run
if (does.hang === step) setInterval(() => {}, 1000);
else {
  let prompt;
  if (does.answers?.[step] !== undefined) process.stdout.write(does.answers[step]);
  else if (step === "paths")
    process.stdout.write(`home       ${home}\ndata       ${dataHome}\nconfig     ${configHome}\n`);
  else if (step === "config") print(config());
  else if (step === "models") printModels();
  else if (step === "agent") print({ ...agent(words[1]), ...does.agent });
  else prompt = await run();
  process.exitCode = does.exit?.[step] ?? 0;
  if (does.recordFile) {
    const names = Object.keys(env);
    const own = Object.fromEntries(Object.entries(env).filter(([k]) => /^(?:OPENCODE_|XDG_CONFIG)/.test(k)));
    appendFileSync(
      does.recordFile,
      `${JSON.stringify({ step, args, prompt, cwd: process.cwd(), names, own })}\n`,
    );
  }
}
