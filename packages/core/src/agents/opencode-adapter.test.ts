/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by these tests */
// With a pretend OpenCode (fixtures/fake-opencode.mjs). opencode-real.test.ts uses the real one.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { git } from "../gate/test-helpers.ts";
import {
  checkAgent,
  checkConfig,
  checkPaths,
  createOpencodeAdapter,
  readModels,
} from "./opencode-adapter.ts";
import {
  fakeOpencodeArgs,
  taskBench,
  withLink,
  type FakeOpencode,
  type TaskBench,
} from "./opencode-test-helpers.ts";
import { createAgentRegistry } from "./registry.ts";

const model = "maker/some-model";
const adapter = createOpencodeAdapter({ model });

describe("createOpencodeAdapter", () => {
  it("refuses a model that is not provider/model", () => {
    expect(adapter.agents).toMatchObject([{ id: "opencode", model }]);
    for (const bad of ["", "model", "--auto/x", "a/--b", "a/b c", "a/b\nc", "/x"]) {
      expect(() => createOpencodeAdapter({ model: bad }), bad).toThrow("provider/model");
    }
    expect(createOpencodeAdapter({ model: "openrouter/maker/model:free" }).agents).toHaveLength(1);
  });

  it("without a model it is not offered", async () => {
    const registry = createAgentRegistry([createOpencodeAdapter()], { check: async () => null });
    await registry.checkAll();
    expect(registry.availableIds()).toEqual([]);
    expect(registry.find("opencode")).toMatchObject({ ok: false });
    registry.setModel("opencode", model);
    expect(registry.find("opencode")).toMatchObject({ ok: true, agent: { model } });
  });

  it("reads the models and their prices, also from a broken answer", () => {
    const about = (cost: unknown, toolcall = true) =>
      JSON.stringify({ id: "x", cost, capabilities: { toolcall } }, null, 2);
    const answer = [
      "free/a",
      about({ input: 0, output: 0 }),
      "maker/b:c",
      about({ input: 3, output: 15 }),
      "maker/no-tools",
      about({ input: 1, output: 1 }, false),
      "maker/odd",
      about({ input: "3; rm", output: -1 }),
      "--auto/x",
      "maker/cut",
      '{ "cost": { "input"',
    ].join("\r\n");
    expect(readModels(answer)).toEqual([
      { id: "free/a", price: { input: 0, output: 0 } },
      { id: "maker/b:c", price: { input: 3, output: 15 } },
      { id: "maker/odd", price: null },
      { id: "maker/cut", price: null },
    ]);
    for (const text of ["", "null", "Error: no", "\u001b[31mx/y"]) expect(readModels(text)).toEqual([]);
    const many = Array.from({ length: 5000 }, (_, i) => `maker/m${i}`).join("\n");
    expect(readModels(many)).toHaveLength(1000);
  });

  it("starts OpenCode with exactly these arguments, and the prompt on stdin", () => {
    expect(adapter.launch({ prompt: "--auto", cwd: ".", model })).toEqual({
      args: [
        "run",
        "--pure",
        "--format",
        "json",
        "--agent",
        "control-room-builder",
        "--model",
        model,
        "--title",
        "Task",
      ],
      stdin: "--auto",
    });
  });

  it("gives OpenCode exactly these settings", () => {
    const ownDir = resolve("own");
    const { OPENCODE_CONFIG_CONTENT, ...rest } = adapter.proof!.settings({ cwd: ".", ownDir, model });
    expect(rest).toEqual({
      XDG_CONFIG_HOME: join(ownDir, "config"),
      OPENCODE_TEST_HOME: join(ownDir, "home"),
      OPENCODE_DB: join(ownDir, "sessions.db"),
      OPENCODE_DISABLE_PROJECT_CONFIG: "1",
      OPENCODE_DISABLE_EXTERNAL_SKILLS: "1",
      OPENCODE_DISABLE_CLAUDE_CODE: "1",
      OPENCODE_DISABLE_AUTOUPDATE: "1",
      OPENCODE_DISABLE_LSP_DOWNLOAD: "1",
      OPENCODE_DISABLE_MODELS_FETCH: "1",
    });
    const config = JSON.parse(OPENCODE_CONFIG_CONTENT!);
    expect(config).toMatchObject({
      model,
      share: "disabled",
      autoupdate: false,
      formatter: false,
      lsp: false,
    });
    // Written out in full on purpose: any change to what this builder may do must show here.
    const permission = config.agent["control-room-builder"].permission;
    expect(permission).toEqual(config.permission);
    expect(Object.keys(permission)).toEqual(["*", "read", "glob", "grep", "edit", "external_directory"]);
    expect(permission["*"]).toBe("deny");
    const { "*": outside, ...toolOutput } = permission.external_directory;
    expect([outside, ...Object.values(toolOutput)]).toEqual(["deny", "deny"]);
    expect(Object.entries(permission.edit).filter(([, action]) => action === "allow")).toEqual([
      ["*", "allow"],
    ]);
  });

  it("the test server can only be on this computer", () => {
    const { proof } = createOpencodeAdapter({ model, testServer: "http://example.com:80/v1" });
    expect(() => proof!.settings({ cwd: ".", ownDir: ".", model })).toThrow("on this computer");
  });
});

let bench: TaskBench;
let recordFile: string;
let home: string;
beforeEach(() => {
  bench = taskBench();
  recordFile = join(bench.dir, "record.jsonl");
  home = join(bench.dir, "user-home");
  mkdirSync(home);
  for (const name of ["HOME", "USERPROFILE"]) vi.stubEnv(name, home);
  for (const name of ["XDG_CONFIG_HOME", "XDG_DATA_HOME"]) vi.stubEnv(name, undefined);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await bench.close();
});

const GOOD: FakeOpencode = { write: { "src/a.txt": "done\n" } };
const run = (does: FakeOpencode = {}, using = adapter) =>
  bench.run(using, {
    command: process.execPath,
    extras: { prefixArgs: fakeOpencodeArgs({ ...GOOD, recordFile, ...does }) },
  });
const records = () =>
  existsSync(recordFile)
    ? readFileSync(recordFile, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
    : [];
const stepsDone = () => records().map(({ step }) => step);

function put(folder: string, name: string, content: unknown) {
  const path = join(folder, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content));
}
function commit(name: string, content: unknown) {
  put(bench.repo, name, content);
  git(bench.repo, "add", "-A", "-f");
  git(bench.repo, "commit", "-q", "-m", "file");
}

describe("a task for OpenCode", () => {
  it("asks for its limits first, in the same folder and with the same settings as the run", async () => {
    vi.stubEnv("GH_TOKEN", "not-real");
    vi.stubEnv("OPENCODE_PERMISSION", '{"*":"allow"}');
    vi.stubEnv("OPENCODE_CONFIG", join(home, "loose.json"));
    const { id, reason, status, committed } = await run();
    expect({ reason, status, committed }).toEqual({ reason: null, status: "review", committed: true });
    expect(stepsDone()).toEqual(["paths", "config", "agent", "run"]);
    const [first, ...others] = records();
    for (const other of others) {
      expect(other.cwd).toBe(first.cwd);
      expect(other.own).toEqual(first.own);
      expect(other.names).toEqual(first.names);
    }
    expect(first.cwd).toContain(id);
    expect(first.names).toContain("PATH");
    for (const name of ["GH_TOKEN", "OPENCODE_PERMISSION", "OPENCODE_CONFIG"]) {
      expect(first.names).not.toContain(name);
    }
    expect(others.at(-1).prompt).toContain("Write a");
    // The settings, and the conversation in them, are gone.
    expect(first.own.OPENCODE_DB).toContain(join("agent-settings", id));
    expect(readdirSync(join(bench.dir, "agent-settings"))).toEqual([]);
  });

  it("passes the whole final answer on, and hides a secret that came in pieces", async () => {
    const answer = 'Done.\n\n```json\n{"note":"for the next agent"}\n```\n';
    const text = (value: string) => ({ type: "text", part: { text: value } });
    const lines = [
      { type: "step_start", part: {} },
      text("the key is sk-ant-api03-abcd"),
      text("efghijklmnop"),
      { type: "step_finish", part: { reason: "tool-calls" } },
      { type: "step_start", part: {} },
      text(answer),
      { type: "step_finish", part: { reason: "stop" } },
    ];
    const { reason, events } = await run({ lines });
    expect(reason).toBeNull();
    const said = events.filter((e) => e.type === "agent_message").map((e) => e.payload.text);
    expect(said).toEqual(["the key is [REDACTED]", answer]);
    expect(JSON.stringify(events)).not.toContain("efghijklmnop");
  });

  it("does not see what the user's own settings allow", async () => {
    const loose = { permission: { "*": "x", bash: "allow" }, mcp: { m: { command: ["x"] } } };
    put(home, ".config/opencode/opencode.json", loose);
    put(home, ".opencode/opencode.json", loose);
    expect((await run()).reason).toBeNull();
  });

  // Never started, and nothing committed.
  async function refused(does: FakeOpencode, using = adapter) {
    const { reason, committed, status } = await run(does, using);
    expect({ committed, status }).toEqual({ committed: false, status: "blocked" });
    expect(stepsDone()).not.toContain("run");
    expect(readdirSync(join(bench.dir, "agent-settings"))).toEqual([]);
    return reason;
  }

  it.each(["opencode.json", "opencode.jsonc", "OpenCode.JSON", ".opencode/plugin/p.js", ".opencode"])(
    "is refused before it starts in a project with %s",
    async (file) => {
      commit(file, "{}");
      mkdirSync(join(bench.dir, "agent-settings"));
      expect(await refused({})).toMatch(/^this agent cannot work in a project with "\.?opencode/i);
      expect(stepsDone()).toEqual([]);
    },
  );

  it("does not mind those names deeper in the project", async () => {
    commit("docs/opencode.json", "{}");
    expect((await run()).reason).toBeNull();
  });

  it("is refused before it starts in a folder with a link, also deep inside", async () => {
    const path = join("deep", "er", "out");
    mkdirSync(join(bench.dir, "agent-settings"));
    expect(await refused({}, withLink(bench, adapter, path, home))).toBe(
      `this agent cannot work in a project with links to other places: ${JSON.stringify(path)}`,
    );
    expect(stepsDone()).toEqual([]);
  });

  // A link as the project's history holds it. Made without the disk, so it is the same on Windows.
  function commitLink(path: string, target: string) {
    writeFileSync(join(bench.dir, "target"), target);
    const blob = git(bench.repo, "hash-object", "-w", join(bench.dir, "target")).trim();
    git(bench.repo, "update-index", "--add", "--cacheinfo", `120000,${blob},${path}`);
    git(bench.repo, "commit", "-q", "-m", "link");
  }

  // What Git for Windows does unless the user has asked for links. The setting does it everywhere.
  it("may work where git wrote the project's link as a small text file, which leads nowhere", async () => {
    commitLink("deep/out", "../..");
    git(bench.repo, "config", "core.symlinks", "false");
    const { id, reason, status, committed } = await run();
    expect({ reason, status, committed }).toEqual({ reason: null, status: "review", committed: true });
    const written = join(bench.dir, "worktrees", id, "deep", "out");
    expect(lstatSync(written).isFile()).toBe(true);
    expect(readFileSync(written, "utf8")).toBe("../..");
    // The history still holds a link, and not a file.
    expect(git(bench.repo, "ls-tree", `task/${id}`, "deep/out")).toMatch(/^120000 /);
  });

  // Making a real link needs a special right on Windows. There the test above covers what git does.
  it.skipIf(process.platform === "win32")("is refused where git wrote it as a real link", async () => {
    commitLink("deep/out", "../..");
    mkdirSync(join(bench.dir, "agent-settings"));
    expect(await refused({})).toMatch(/links to other places: "deep\/out"$/);
  });

  const other = "OpenCode has other settings than this app gave it: ";
  const unclear = "OpenCode did not say what it can do in a way this app understands";
  const silent = "the builder's tool did not say what it can do";
  const failures: [string, FakeOpencode, string][] = [
    ["a command allowed from above", { managed: { permission: { bash: "allow" } } }, `${other}permission`],
    ["an MCP server from above", { managed: { mcp: { m: { command: ["x"] } } } }, `${other}mcp`],
    ["a plugin from above", { managed: { plugin: ["x"] } }, `${other}plugin`],
    ["a formatter from above", { managed: { formatter: true } }, `${other}formatter`],
    ["a kind of setting nobody knows", { managed: { "new thing <b>": 1 } }, `${other}unknown`],
    [
      "a changed agent",
      { managed: { agent: { "control-room-builder": { permission: { bash: "allow" } } } } },
      `${other}agent`,
    ],
    ["a second agent", { managed: { agent: { mine: { mode: "primary" } } } }, `${other}agent`],
    [
      "an extra tool",
      { agent: { tools: { read: true, bash: true } } },
      "the builder would have tools it must not have: bash",
    ],
    [
      "other rules",
      { agent: { permission: [] } },
      "OpenCode has other rules for its tools than this app gave it",
    ],
    [
      "another agent",
      { agent: { name: "build" } },
      "OpenCode would use another agent or model than this app asked for",
    ],
    ["no tools", { agent: { tools: {} } }, unclear],
    ["tools it does not explain", { agent: { tools: { read: "ask" } } }, unclear],
    ["no list of tools", { agent: { tools: null } }, unclear],
    ["an unreadable config", { answers: { config: "{" } }, unclear],
    ["an unreadable agent", { answers: { agent: "not json" } }, unclear],
    ["an empty answer", { answers: { agent: "" } }, unclear],
    ["no folders", { answers: { paths: "home\n" } }, unclear],
    [
      "the user's own folders",
      { answers: { paths: "home  /home/me\nconfig  /x\n" } },
      "OpenCode uses a home folder of its own",
    ],
    ["a failed question, whatever it printed", { exit: { agent: 1 } }, silent],
    ["a crash at the first question", { exit: { paths: 3 } }, silent],
  ];
  it.each(failures)("is refused with %s", async (_name, does, why) => {
    expect(await refused(does)).toBe(why);
  });

  it("is refused with a model that can only edit in a way without limits", async () => {
    expect(await refused({}, createOpencodeAdapter({ model: "maker/gpt-5" }))).toContain("apply_patch");
  });

  const step = [{ type: "step_start", part: {} }];
  const done = [
    { type: "text", part: { text: "ok" } },
    { type: "step_finish", part: { reason: "stop" } },
  ];
  const tool = (name: string) => ({ type: "tool_use", part: { tool: name, state: { status: "completed" } } });
  const lost = "part of the builder's output was lost, so its limits are not proven";
  const bad: [string, unknown[], string][] = [
    [
      "a tool it must not have",
      [...step, tool("bash"), ...done],
      "the builder used a tool it must not have: bash",
    ],
    ["a line that is not JSON", [...step, '{"type":"tool_use","part":{"tool":"ba', ...done], lost],
    ["a line that is too long", [...step, "x".repeat(1024 * 1024 + 1), ...done], lost],
    ["no output", [], "the builder did not report its work"],
    ["no end", [...step, done[0]], "the builder gave no final answer"],
    [
      "a cut answer",
      [...step, done[0], { type: "step_finish", part: { reason: "length" } }],
      "the builder reported an error",
    ],
  ];
  it.each(bad)("is blocked after a run with %s", async (_name, lines, why) => {
    // The lines of the long case do not fit on a command line, so the program makes them itself.
    const short = lines.map((line) =>
      typeof line === "string" && line.length > 1000 ? { long: line.length } : line,
    );
    const { reason, committed } = await run({ lines: short });
    expect({ reason, committed }).toEqual({ reason: why, committed: false });
  });
});

describe("the checks of OpenCode's answers", () => {
  it("compares folders, not spellings", () => {
    const ownDir = resolve("own");
    const answer = `home       ${join(ownDir, "home")}\r\nconfig     ${join(ownDir, "config", "opencode")}\r\n`;
    expect(checkPaths(answer, { ownDir })).toEqual({ kind: "kept" });
    expect(checkPaths(answer.replace("home  ", "house "), { ownDir }).kind).toBe("missing");
  });

  it("accepts empty extras but not a changed order of the rules", () => {
    const { settings } = adapter.proof!;
    const ours = JSON.parse(settings({ cwd: ".", ownDir: ".", model }).OPENCODE_CONFIG_CONTENT!);
    const check = (change: object) => checkConfig(JSON.stringify({ ...ours, ...change }), { model });
    expect(check({ username: "me", $schema: "x", mode: {}, plugin: [] })).toEqual({ kind: "kept" });
    const { "*": all, ...rest } = ours.permission;
    expect(check({ permission: { ...rest, "*": all } }).kind).toBe("broken");
    expect(check({ share: undefined }).kind).toBe("broken");
    for (const text of ["null", "[]", "5", ""]) expect(checkConfig(text, { model }).kind).toBe("missing");
  });

  it("denies every edit when it only reads, and takes the settings of a builder for that no more", () => {
    const { settings } = adapter.proof!;
    const given = (readOnly: boolean) =>
      settings({ cwd: ".", ownDir: ".", model, readOnly }).OPENCODE_CONFIG_CONTENT!;
    expect(JSON.parse(given(true)).permission).toMatchObject({ "*": "deny", edit: "deny", glob: "allow" });
    expect(checkConfig(given(true), { model, readOnly: true })).toEqual({ kind: "kept" });
    expect(checkConfig(given(false), { model, readOnly: true }).kind).toBe("broken");
    expect(checkConfig(given(true), { model }).kind).toBe("broken");
  });

  it("wants our rules at the very end", () => {
    const { settings } = adapter.proof!;
    const { permission } = JSON.parse(settings({ cwd: ".", ownDir: ".", model }).OPENCODE_CONFIG_CONTENT!);
    const rules = Object.entries(permission as Record<string, string | object>).flatMap(([name, value]) =>
      Object.entries(typeof value === "string" ? { "*": value } : value).map(([pattern, action]) => ({
        permission: name,
        pattern,
        action,
      })),
    );
    const [providerID, modelID] = model.split("/");
    const agent = {
      name: "control-room-builder",
      mode: "primary",
      model: { providerID, modelID },
      tools: { read: true },
    };
    const check = (list: unknown[]) => checkAgent(JSON.stringify({ ...agent, permission: list }), { model });
    const loose = { permission: "bash", pattern: "*", action: "allow" };
    expect(check([loose, ...rules])).toEqual({ kind: "kept" });
    expect(check([...rules, loose]).kind).toBe("broken");
    expect(check(rules.slice(1)).kind).toBe("broken");
    expect(check([null, ...rules.slice(1)]).kind).toBe("broken");
  });
});
