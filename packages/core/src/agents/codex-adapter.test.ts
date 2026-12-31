/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by these tests */
// With a pretend Codex (fixtures/fake-codex.mjs). codex-real.test.ts uses the real one.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { git } from "../gate/test-helpers.ts";
import { createCodexAdapter, readCodexModels } from "./codex-adapter.ts";
import {
  checkProofTalk,
  checkSettings,
  checkThread,
  NOBODY,
  serverArgs,
  THREAD_ANSWER,
} from "./codex-proof.ts";
import { fakeCodexArgs, type FakeCodex } from "./codex-test-helpers.ts";
import { taskBench, withLink, type TaskBench } from "./opencode-test-helpers.ts";
import { createAgentRegistry } from "./registry.ts";
import { readyRegistry } from "./test-helpers.ts";

const model = "gpt-5.5";

let bench: TaskBench;
let recordFile: string;
let home: string;
beforeEach(() => {
  bench = taskBench();
  recordFile = join(bench.dir, "record.jsonl");
  home = join(bench.dir, "codex-home");
  put(home, "auth.json", "made up, and nobody reads it");
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await bench.close();
});

function put(folder: string, name: string, text: string) {
  mkdirSync(dirname(join(folder, name)), { recursive: true });
  writeFileSync(join(folder, name), text);
}
const adapter = () => createCodexAdapter({ home, model });
const run = (does: FakeCodex = {}, using = adapter(), more: object = {}) =>
  bench.run(using, {
    command: process.execPath,
    extras: { prefixArgs: fakeCodexArgs({ recordFile, ...does }) },
    ...more,
  });
const records = () =>
  existsSync(recordFile)
    ? readFileSync(recordFile, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
    : [];
const stepsDone = () => records().map(({ step }) => step);

describe("createCodexAdapter", () => {
  it("refuses what is no name of a model, and a test server elsewhere", () => {
    for (const bad of ["", "-m", "a b", "a\nb", "maker/x", 'x"', "x".repeat(70)]) {
      expect(() => createCodexAdapter({ home, model: bad }), bad).toThrow("not the name");
    }
    const elsewhere = { home, model, testServer: "http://example.com:80/v1" };
    expect(() => createCodexAdapter(elsewhere)).toThrow("on this computer");
  });

  it("without a model it is not offered", async () => {
    const registry = createAgentRegistry([createCodexAdapter({ home })], { check: async () => null });
    await registry.checkAll();
    expect(registry.find("codex")).toMatchObject({ ok: false });
    registry.setModel("codex", model);
    expect(registry.find("codex")).toMatchObject({ ok: true, agent: { model } });
  });

  // Written out in full on purpose: any change to how Codex is started must show here.
  it("starts Codex with exactly these arguments and settings, and without the task", () => {
    const { args, stdin } = adapter().launch({ prompt: "the task", cwd: ".", model });
    expect(args).toEqual([
      "app-server",
      ...[
        "features.plugins=false",
        "features.apps=false",
        "features.remote_plugin=false",
        "features.statsig_gates=false",
        "features.hooks=false",
        "features.shell_tool=false",
        "check_for_update_on_startup=false",
        "analytics.enabled=false",
        "skills.bundled.enabled=false",
        'web_search="disabled"',
        'approval_policy="never"',
        'sandbox_mode="read-only"',
        'history.persistence="none"',
        "project_root_markers=[]",
        "project_doc_max_bytes=0",
      ].flatMap((setting) => ["-c", setting]),
    ]);
    expect(stdin).toBeUndefined();
    const ownDir = join(bench.dir, "own");
    expect(adapter().proof!.settings({ cwd: ".", ownDir, model })).toEqual({
      CODEX_HOME: home,
      CODEX_SQLITE_HOME: join(ownDir, "state"),
    });
  });

  it("reads the models it may offer, also from a broken answer", () => {
    const models = [
      { slug: "gpt-6-astra", visibility: "list" },
      { slug: "hidden", visibility: "hide" },
      { slug: "--bad", visibility: "list" },
      { slug: "gpt-5.5", visibility: "list" },
      { slug: "gpt-5.5", visibility: "list" },
      { slug: 7, visibility: "list" },
      null,
    ];
    expect(readCodexModels(JSON.stringify({ models }))).toEqual([
      { id: "gpt-6-astra", price: null },
      { id: "gpt-5.5", price: null },
    ]);
    for (const text of ["", "null", "[]", "{", '{"models":5}']) expect(readCodexModels(text)).toEqual([]);
    const many = Array.from({ length: 999 }, (_, i) => ({ slug: `m${i}`, visibility: "list" }));
    expect(readCodexModels(JSON.stringify({ models: many }))).toHaveLength(200);
  });
});

describe("a task for Codex", () => {
  it("shows its limits twice, and gets the task only after that, far from the project", async () => {
    vi.stubEnv("OPENAI_API_KEY", "not-real");
    vi.stubEnv("CODEX_API_KEY", "not-real");
    vi.stubEnv("CODEX_HOME", "/somewhere/else");
    const { id, reason, status, committed, events } = await run();
    expect({ reason, status, committed }).toEqual({ reason: null, status: "review", committed: true });
    const [proof, real] = records();
    expect(stepsDone()).toEqual(["proof", "run"]);
    for (const { cwd, folder, own, names } of [proof, real]) {
      expect(cwd).toContain(join("agent-settings", id, "work"));
      expect(folder).toEqual([]);
      expect(own).toEqual({
        CODEX_HOME: home,
        CODEX_SQLITE_HOME: expect.stringContaining(join(id, "state")),
      });
      expect(names).toContain("PATH");
    }
    const methods = (heard: { method: string }[]) => heard.flatMap(({ method }) => method ?? []);
    const looks = [
      "initialize",
      "initialized",
      "config/read",
      "configRequirements/read",
      "account/read",
      "thread/start",
    ];
    expect(methods(proof.heard)).toEqual(looks);
    expect(methods(real.heard)).toEqual([...looks, "turn/start"]);
    // The question goes nowhere: another service, where nobody listens.
    expect(proof.args).toContain(`model_provider="${NOBODY.id}"`);
    expect(real.args.join()).not.toContain("model_provider");
    expect(JSON.stringify(proof.heard)).not.toContain("Write a");
    expect(JSON.stringify(real.heard.at(-2))).toContain("Write a");
    // Its folder is gone, and nobody touched the sign-in.
    expect(readdirSync(join(bench.dir, "agent-settings"))).toEqual([]);
    expect(readFileSync(join(home, "auth.json"), "utf8")).toBe("made up, and nobody reads it");
    expect(readdirSync(home)).toEqual(["auth.json"]);
    // Its answers hold the user's address.
    expect(JSON.stringify(events)).not.toContain("somebody@example.com");
  });

  const news = (method: string, params: object = {}) => ({ method, params });
  const GOOD = { call: ["write_file", { path: "src/a.txt", content: "good\n" }] };
  // A question to the app, after which the pretend Codex does not wait for the answer.
  const askApp = (more: object = {}) => ({
    id: 50,
    ...news("item/tool/call", {
      ...{ callId: "c50", namespace: null, tool: "write_file" },
      ...{ arguments: { path: "src/a.txt", content: "BAD\n" }, ...more },
    }),
  });
  const calls = (...asked: [string, object][]) => [
    ...asked.map((call) => ({ call })),
    { method: "item/completed", params: { item: { type: "agentMessage", text: "done" } } },
    { method: "turn/completed", params: { turn: { status: "completed" } } },
  ];

  it("does its work with files through the app", async () => {
    git(bench.repo, "config", "core.autocrlf", "false"); // Git for Windows would change the files
    put(bench.repo, "src/a.txt", "old text\n");
    git(bench.repo, "add", "-A");
    git(bench.repo, "commit", "-q", "-m", "a");
    const lines = calls(
      ["read_file", { path: "src/a.txt" }],
      ["edit_file", { path: "src/a.txt", old_text: "old", new_text: "new" }],
      ["read_file", { path: "../../outside" }],
    );
    const { id, reason, committed, events } = await run({ lines });
    expect({ reason, committed }).toEqual({ reason: null, committed: true });
    expect(readFileSync(join(bench.dir, "worktrees", id, "src", "a.txt"), "utf8")).toBe("new text\n");
    const answers = records()[1].heard.flatMap(({ result }: { result?: object }) => result ?? []);
    expect(answers).toMatchObject([
      { success: true, contentItems: [{ type: "inputText", text: "old text\n" }] },
      { success: true },
      { success: false },
    ]);
    const log = events.map(
      ({ type, payload }) => `${type} ${payload.tool ?? payload.kind ?? payload.path ?? ""}`,
    );
    expect(log.filter((line) => /tool|file_/.test(line))).toEqual([
      "tool_called read_file",
      "tool_called edit_file",
      "file_changed edit_file",
      "tool_called read_file",
      "error tool",
    ]);
  });

  it("may work in a project with settings for Codex and with links, and gets nothing of them", async () => {
    put(bench.repo, ".codex/config.toml", "x = 1");
    put(bench.repo, "AGENTS.md", "x");
    git(bench.repo, "add", "-A", "-f");
    git(bench.repo, "commit", "-q", "-m", "a");
    const linked = withLink(bench, adapter(), "link", home);
    const { events } = await run({ lines: calls(["read_file", { path: "link/auth.json" }]) }, linked);
    expect(stepsDone()).toEqual(["proof", "run"]);
    expect(records()[1].folder).toEqual([]);
    expect(events.find(({ type }) => type === "error")?.payload.message).toMatch(/link/);
    expect(JSON.stringify(records()[1].heard)).not.toContain("made up, and nobody");
  });

  const unclear = "Codex did not say what it can do in a way this app understands";
  const noAnswer = "Codex could not answer; check the internet and your sign-in, then try again";
  const others = "Codex would work with other limits than this app asked for";
  const extras = "Codex would bring folders or instructions of its own";
  const thread = (more: object) => ({ answers: { "thread/start": more as Record<string, unknown> } });
  const bad: [string, FakeCodex, string][] = [
    [
      "an old version, which does not know such a conversation",
      thread({ isolatedDynamicTools: null }),
      "this version of Codex cannot work with only the tools of this app",
    ],
    ["a folder", thread({ thread: { id: "t", environments: ["local"], ephemeral: true } }), extras],
    ["a saved conversation", thread({ thread: { id: "t", environments: [], ephemeral: false } }), extras],
    ["instructions", thread({ instructionSources: ["/home/me/AGENTS.md"] }), extras],
    ["more folders", thread({ runtimeWorkspaceRoots: ["/"] }), extras],
    ["questions to the user", thread({ approvalPolicy: "on-request" }), others],
    ["the right to write", thread({ sandbox: { type: "workspaceWrite", networkAccess: false } }), others],
    ["the internet", thread({ sandbox: { type: "readOnly", networkAccess: true } }), others],
    ["another model", thread({ model: "other" }), "Codex would use another model than this app asked for"],
    [
      "another service",
      thread({ modelProvider: "other" }),
      "Codex would use another model than this app asked for",
    ],
    ["no thread", thread({ thread: null }), unclear],
    ["an error", { answers: { "thread/start": { error: { message: "secret words" } } } }, noAnswer],
    ["no settings", { answers: { "config/read": { layers: null } } }, unclear],
    ["no word about rules", { answers: { "configRequirements/read": { error: {} } } }, noAnswer],
    [
      "somebody else at the controls",
      { remoteControl: "connecting" },
      "Codex can be controlled from another computer now, which this app never asks for",
    ],
    [
      "rules of a company",
      { answers: { "configRequirements/read": { requirements: { hooks: {} } } } },
      "Codex has rules of your company on this computer, and this app cannot tell what they start",
    ],
    [
      "settings of a company",
      { layers: [{ name: { type: "enterpriseManaged" }, config: { "b <i>": 1 } }] },
      "Codex has settings of this computer or your company that this app did not make",
    ],
  ];
  it.each(bad)("never gets the task with %s", async (_name, does, why) => {
    const { reason, committed } = await run(does);
    expect({ reason, committed }).toEqual({ reason: why, committed: false });
    expect(stepsDone()).toEqual(["proof"]);
    expect(readdirSync(join(bench.dir, "agent-settings"))).toEqual([]);
  });

  it("never gets it with settings in the app's own folder", async () => {
    put(home, "config.toml", "x = 1");
    expect((await run()).reason).toBe(
      "Codex has settings in the folder this app gave it that this app did not make",
    );
  });

  it("never gets it with a file of variables in that folder, which Codex does not tell about", async () => {
    put(home, ".env", "OPENAI_BASE_URL=http://example.com");
    const { reason, committed } = await run();
    expect(reason).toMatch(/^there is a file \.env in the folder codex-home .* remove it, then try again$/);
    expect(committed).toBe(false);
    expect(stepsDone()).toEqual([]); // nothing of it was started
  });

  // Something that changes after the question before the run, when the run has already shown its limits.
  const justBefore = (change: () => void) => {
    const one = adapter();
    let threads = 0;
    const createReader: typeof one.createReader = () => {
      const reader = one.createReader();
      return {
        ...reader,
        read(line) {
          if (line.id === THREAD_ANSWER && ++threads === 1) change();
          return reader.read(line);
        },
      };
    };
    return { ...one, createReader };
  };
  it("never gets it when it was switched off a moment ago", async () => {
    let isOff = false;
    const using = justBefore(() => (isOff = true));
    const agents = await readyRegistry([using]);
    const find: typeof agents.find = (...asked) =>
      isOff ? { ok: false, reason: "it is switched off" } : agents.find(...asked);
    const { reason, committed } = await run({}, using, { agents: { ...agents, find } });
    expect({ reason, committed }).toEqual({ reason: "it is switched off", committed: false });
    expect(stepsDone()).toEqual(["proof", "proof"]); // the second one is the run, without a task
  });

  it("never gets it when the file of variables came a moment ago", async () => {
    const { reason } = await run(
      {},
      justBefore(() => put(home, ".env", "x")),
    );
    expect(reason).toMatch(/a file \.env/);
    expect(stepsDone()).toEqual(["proof", "proof"]);
  });

  // The run shows the limits again: it could differ from the question just before it.
  it.each([
    ["is not signed in", "account/read", { account: null }, "you are not signed in to Codex for this app"],
    ["shows other limits now", "thread/start", { modelProvider: "openai", approvalPolicy: "x" }, others],
  ])("never gets it when the run itself %s", async (_name, method, answer, why) => {
    // Only the run goes to OpenAI, so only there does the sign-in count.
    const one = adapter();
    const kept = {
      ...one.proof!,
      questions: [{ ...one.proof!.questions[0]!, check: () => ({ kind: "kept" as const }) }],
    };
    const { reason, committed } = await run({ answers: { [method]: answer } }, { ...one, proof: kept });
    expect({ reason, committed }).toEqual({ reason: why, committed: false });
    expect(stepsDone()).toEqual(["proof", "proof"]); // it was started, and got no task
  });

  const lost = "part of the builder's output was lost, so its limits are not proven";
  const OTHER = "the builder used something it must not have: another conversation";
  const used = (what: string) => `the builder used something it must not have: ${what}`;
  const item = (type: string) => ({ method: "item/started", params: { item: { type } } });
  const after: [string, FakeCodex, string | RegExp][] = [
    ["a command", { lines: [item("commandExecution"), ...calls()] }, used("commandExecution")],
    ["a line that is not JSON", { lines: ["{oops", ...calls()] }, lost],
    ["a line that is too long", { lines: [{ long: 1024 * 1024 + 1 }, ...calls()] }, lost],
    ["no answer", { lines: [calls()[1]] }, "the builder gave no final answer"],
    [
      "a failed end",
      { lines: [calls()[0], { method: "turn/completed", params: { turn: { status: "failed" } } }] },
      "the builder reported an error",
    ],
    ["a bad exit", { exit: 3 }, /did not finish cleanly/],
    [
      "a question for a permission",
      { lines: [{ id: 9, method: "item/commandExecution/requestApproval", params: {} }, ...calls()] },
      used("requestApproval"),
    ],
    ["a tool the app does not have", { lines: calls(["exec_command", { cmd: "x" }]) }, used("exec_command")],
    [
      "a call for another program",
      { lines: [GOOD, askApp({ namespace: "mcp__m" }), ...calls()] },
      used("mcp__m.write_file"),
    ],
    [
      "an answer to nothing",
      { lines: [GOOD, { id: 77, result: {} }, ...calls()] },
      "Codex answered something this app never asked",
    ],
    ["a call of another conversation", { lines: [GOOD, askApp({ threadId: "x" }), ...calls()] }, OTHER],
    [
      "the end of another conversation",
      { lines: [GOOD, calls()[0], news("turn/completed", { threadId: "x", turn: { status: "completed" } })] },
      OTHER,
    ],
    [
      "an end while it waits for files",
      // In one piece: on a slow computer the app could else have done the files before it hears of the end.
      { lines: [GOOD, { together: [askApp(), askApp(), ...calls()] }] },
      "the builder ended before it had got all the files it asked for",
    ],
    [
      "a call after its end",
      { lines: [GOOD, ...calls(), askApp()] },
      "the builder went on after it had said that it was done",
    ],
    [
      "very many calls at once",
      { lines: [GOOD, { many: [1000, askApp()] }] },
      "the builder asked for more than 200 files at once",
    ],
    [
      "work the app did not do",
      {
        lines: [
          GOOD,
          news("item/completed", {
            item: { type: "dynamicToolCall", id: "z", tool: "write_file", success: true },
          }),
          ...calls(),
        ],
      },
      "the builder says it did work that this app did not do: write_file",
    ],
    [
      "another model",
      { lines: [GOOD, news("model/rerouted", { fromModel: "gpt-5.5", toModel: "gpt-other" }), ...calls()] },
      "the work went to another model than the one you said yes to: gpt-other instead of gpt-5.5",
    ],
    [
      "a change to another model",
      { lines: [GOOD, news("thread/settings/updated", { threadSettings: { model: "x" } }), ...calls()] },
      "the work went to another model than the one you said yes to: x instead of gpt-5.5",
    ],
    [
      "somebody else at the controls",
      { lines: [GOOD, news("remoteControl/status/changed", { status: "connected" }), ...calls()] },
      "Codex can be controlled from another computer now, which this app never asks for",
    ],
  ];
  it.each(after)("is refused after a run with %s", async (_name, does, why) => {
    const { reason, committed } = await run(does);
    expect(committed).toBe(false);
    expect(reason).toEqual(typeof why === "string" ? why : expect.stringMatching(why));
  });

  it("does nothing for the calls it refuses", async () => {
    const lines = [GOOD, askApp({ threadId: "x" }), askApp(), ...calls()];
    const { id, events } = await run({ lines });
    expect(readFileSync(join(bench.dir, "worktrees", id, "src", "a.txt"), "utf8")).toBe("good\n");
    expect(events.filter(({ type }) => type === "file_changed")).toHaveLength(1);
  });

  it("saves its own messages without the account of the user", async () => {
    const message = "Usage limit for somebody@example.com (org-abc) in /home/somebody/.codex";
    const lines = [
      news("error", { error: { message } }),
      news("turn/completed", { turn: { status: "failed", error: { message } } }),
    ];
    const { events } = await run({ lines, stderr: `${message}\n`, exit: 1 });
    const saved = events.filter(({ type }) => type === "error").map(({ payload }) => payload);
    expect(saved).toMatchObject([
      { kind: "result", message: "Usage limit for [e-mail] ([id]) in [home]/.codex" },
      { kind: "process", stderr: "Usage limit for [e-mail] ([id]) in [home]/.codex\n" },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/somebody|org-abc/);
  });

  it("is stopped when it says nothing more, or goes on after the end", async () => {
    for (const hang of ["turn/start", "end"]) {
      const { reason, committed } = await run({ hang }, adapter(), { timeoutMs: 3000 });
      expect(reason).toMatch(/ran out of time/);
      expect(committed).toBe(false);
    }
  });
});

describe("the checks of Codex's answers", () => {
  const service = { model, provider: NOBODY };
  it("want exactly our settings, and nothing else in any layer", () => {
    const config: Record<string, unknown> = {};
    for (const arg of serverArgs(service)) {
      if (!arg.includes("=")) continue;
      const [names, value] = [arg.slice(0, arg.indexOf("=")).split("."), arg.slice(arg.indexOf("=") + 1)];
      let at = config;
      for (const name of names.slice(0, -1)) at = (at[name] ??= {}) as Record<string, unknown>;
      at[names.at(-1)!] = JSON.parse(value);
    }
    const ours = { name: { type: "sessionFlags" }, config };
    const empty = { name: { type: "user" }, config: {} };
    const check = (...layers: unknown[]) => checkSettings({ layers }, service).kind;
    expect(check(ours, empty)).toBe("kept");
    expect(check(empty)).toBe("missing");
    expect(check()).toBe("missing");
    expect(check({ ...ours, config: { ...config, web_search: "live" } })).toBe("broken");
    expect(check({ ...ours, config: { ...config, more: 1 } })).toBe("broken");
    expect(check(ours, { ...empty, config: { a: 1 } })).toBe("broken");
    expect(check(ours, { ...empty, config: null })).toBe("missing");
    expect(check(ours, null)).toBe("missing");
  });

  it("find nothing in an answer that is none", () => {
    for (const text of ["", "null", "{}", '{"id":1,"error":{}}', '{"id":1,"method":"x","result":{}}']) {
      expect(checkProofTalk(text, service).kind).toBe("missing");
    }
    const remote = { method: "remoteControl/status/changed", params: { status: "connected" } };
    expect(checkProofTalk(JSON.stringify(remote), service).kind).toBe("broken");
    for (const value of [undefined, null, [], "x", {}]) expect(checkThread(value).kind).toBe("missing");
  });
});
