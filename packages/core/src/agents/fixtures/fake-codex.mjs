// Behaves like the real Codex (measured with 0.180.0) where the app relies on it, for tests.
// Usage: fake-codex.mjs <behaviour as JSON> <Codex's own arguments>
// For the behaviour see FakeCodex in ../codex-test-helpers.ts.
import { appendFileSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { createInterface } from "node:readline";
import { setInterval } from "node:timers";
/* eslint-disable security/detect-non-literal-fs-filename, security/detect-object-injection -- all from our own tests */

const does = JSON.parse(process.argv[2]);
const args = process.argv.slice(3);
const home = process.env.CODEX_HOME;
const isSignedIn = () => existsSync(join(home, "auth.json"));

function note(more) {
  if (!does.recordFile) return;
  const own = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => /^(?:CODEX|OPENAI)_/.test(name)),
  );
  const folder = readdirSync(process.cwd());
  const line = { args, cwd: process.cwd(), folder, names: Object.keys(process.env), own, ...more };
  appendFileSync(does.recordFile, `${JSON.stringify(line)}\n`);
}

// ["-c", "a.b=1"] -> {a: {b: 1}}
function settings() {
  const all = {};
  for (const [i, arg] of args.entries()) {
    if (arg !== "-c") continue;
    const at = args[i + 1].indexOf("=");
    const names = args[i + 1].slice(0, at).split(".");
    const last = names.pop();
    const inside = names.reduce((now, name) => (now[name] ??= {}), all);
    inside[last] = JSON.parse(args[i + 1].slice(at + 1));
  }
  return all;
}

const print = (value) =>
  process.stdout.write(`${typeof value === "string" ? value : JSON.stringify(value)}\n`);
const news = (method, params = {}) => print({ method, params: { threadId: "thread-1", ...params } });

function answerTo({ method, params }) {
  const given = settings();
  const userFile = join(home, "config.toml");
  switch (method) {
    case "initialize":
      return { userAgent: "fake", codexHome: home };
    case "config/read":
      return {
        config: {},
        layers: [
          { name: { type: "sessionFlags" }, config: given },
          { name: { type: "user" }, config: existsSync(userFile) ? { "from a file": 1 } : {} },
          { name: { type: "system" }, config: {} },
          ...(does.layers ?? []),
        ],
      };
    case "configRequirements/read":
      return { requirements: null };
    case "account/read":
      return {
        account: isSignedIn() ? { type: "chatgpt", email: "somebody@example.com" } : null,
        requiresOpenaiAuth: given.model_provider === undefined,
      };
    case "thread/start":
      return {
        isolatedDynamicTools: params.isolatedDynamicTools,
        thread: { id: "thread-1", environments: params.environments, ephemeral: params.ephemeral },
        instructionSources: [],
        runtimeWorkspaceRoots: [],
        approvalPolicy: params.approvalPolicy,
        sandbox: { type: "readOnly", networkAccess: false },
        model: params.model,
        modelProvider: given.model_provider ?? "openai",
      };
    default:
      return {};
  }
}

const said = (text) => ({
  method: "item/completed",
  params: { item: { type: "agentMessage", id: "m", text } },
});
const END = { method: "turn/completed", params: { turn: { status: "completed" } } };
const USED = {
  method: "thread/tokenUsage/updated",
  params: { tokenUsage: { total: { inputTokens: 10, cachedInputTokens: 4, outputTokens: 2 } } },
};

function serve() {
  const heard = [];
  let lines = [];
  // Prints what the test wants, up to the next question to the app. All of it belongs to this conversation,
  // unless the test says something else.
  const inThread = (line) =>
    line.method ? { ...line, params: { threadId: "thread-1", ...line.params } } : line;
  function goOn() {
    for (let line = lines.shift(); line !== undefined; line = lines.shift()) {
      if (line.long) print("x".repeat(line.long));
      else if (line.many) print(`${JSON.stringify(inThread(line.many[1]))}\n`.repeat(line.many[0]).trimEnd());
      else if (line.together) print(line.together.map((one) => JSON.stringify(inThread(one))).join("\n"));
      else if (line.call === undefined) print(inThread(line));
      else {
        const [tool, input] = line.call;
        const params = { threadId: "thread-1", callId: "c", namespace: null, tool, arguments: input };
        print({ id: 0, method: "item/tool/call", params });
        current = { tool, input };
        return;
      }
    }
  }
  let current;
  createInterface({ input: process.stdin })
    .on("line", (text) => {
      const message = JSON.parse(text);
      heard.push(message);
      if (message.result !== undefined) {
        if (current === undefined) return; // of a question the test wrote out by itself
        const { success, contentItems } = message.result;
        const item = {
          type: "dynamicToolCall",
          id: "c",
          tool: current.tool,
          arguments: current.input,
          success,
          contentItems,
        };
        current = undefined;
        news("item/completed", { item });
        goOn();
        return;
      }
      if (message.id === undefined) return;
      if (does.hang === message.method) return;
      if (message.method === "initialize" && does.remoteControl) {
        print({ method: "remoteControl/status/changed", params: { status: does.remoteControl } });
      }
      const changed = does.answers?.[message.method];
      if (changed?.error) print({ id: message.id, error: changed.error });
      else print({ id: message.id, result: { ...answerTo(message), ...changed } });
      if (message.method === "thread/start") news("thread/started", { thread: { id: "thread-1" } });
      if (message.method !== "turn/start") return;
      news("turn/started", { turn: { id: "turn-1" } });
      lines = does.lines ?? [
        { call: ["write_file", { path: "src/a.txt", content: "done\n" }] },
        USED,
        said("done"),
        END,
      ];
      goOn();
    })
    .on("close", () => {
      const isRun = heard.some(({ method }) => method === "turn/start");
      note({ step: isRun ? "run" : "proof", heard });
      if (isRun && does.hang === "end") setInterval(() => {}, 1000);
      else {
        if (isRun && does.stderr) process.stderr.write(does.stderr);
        process.exitCode = (isRun && does.exit) || 0;
      }
    });
}

const [first, second] = args;
if (first === "app-server") serve();
else if (first === "login" && second === "--help") print("Commands:\n  status  Show login status");
else if (first === "login" && second === "status") {
  note({ step: "login" });
  process.stderr.write(
    does.login ?? (isSignedIn() ? "Logged in using ChatGPT\n" : "WARNING: x\nNot logged in\n"),
  );
  process.exitCode = isSignedIn() ? 0 : 1;
} else if (first === "debug" && second === "models") {
  note({ step: "models" });
  print({ models: does.models ?? [{ slug: "gpt-5.5", visibility: "list" }] });
}
