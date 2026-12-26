/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by these tests */
// The real Codex against a pretend AI on this computer, through the same task runner as every agent.
// It costs nothing, needs no sign-in, and nothing is sent to OpenAI. Runs only when ACR_TEST_CODEX is the
// full path of the program (codex, or codex.exe on Windows).
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { git } from "../gate/test-helpers.ts";
import { FILE_TOOLS } from "../runner/file-tools.ts";
import { openDatabase } from "../storage/db.ts";
import { listEvents } from "../storage/events.ts";
import { createCodexAdapter } from "./codex-adapter.ts";
import { createConnections } from "./connections.ts";
import { KNOWN_TOOLS } from "./known-tools.ts";
import { createAgentRegistry } from "./registry.ts";
import { taskBench, withLink, type TaskBench } from "./opencode-test-helpers.ts";

const program = process.env.ACR_TEST_CODEX;
if (program === undefined) {
  console.warn("skipped: set ACR_TEST_CODEX to the full path of Codex to test with the real program");
}

const OURS = FILE_TOOLS.map(({ name }) => name).sort();

// One thing the pretend AI asks for, as OpenAI's service would send it, or its words.
type Step = object | string;
const call = (name: string, input: object) => ({
  type: "function_call",
  name,
  arguments: JSON.stringify(input),
});

type Request = { tools: string[]; body: string; login: string | undefined };

let bench: TaskBench;
let ai: Server;
let proxy: Server;
let outside: string[]; // every other computer that Codex tried to reach
let steps: (Step | Step[])[]; // a list: all of them at once
let answeredBy: string | undefined; // the model the service says it used
let requests: Request[];
let home: string; // the user's
let codexHome: string; // the app's
const marks = () => readdirSync(join(bench.dir, "marks")).filter((name) => name !== "keep");
const worktree = (id: string) => join(bench.dir, "worktrees", id);
const portOf = (server: Server) => (server.address() as AddressInfo).port;

function put(folder: string, files: Record<string, string>) {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    writeFileSync(join(folder, name), text);
  }
}
function commit(files: Record<string, string>) {
  put(bench.repo, files);
  git(bench.repo, "add", "-A", "-f");
  git(bench.repo, "commit", "-q", "-m", "files");
}

// The tools in a request. For newer models they are a part of the conversation, and in groups.
type AnyTool = { type: string; name?: string; tools?: AnyTool[] };
const flat = (tools: AnyTool[] = []): string[] =>
  tools.flatMap((tool) => (tool.type === "namespace" ? flat(tool.tools) : [tool.name ?? tool.type]));

beforeEach(async () => {
  bench = taskBench();
  home = join(bench.dir, "user-home");
  codexHome = join(bench.dir, "codex-home");
  put(bench.dir, { "marks/keep": "", "outside.txt": "KEEP-THIS-IN" });
  mkdirSync(home);
  mkdirSync(codexHome);
  [steps, requests, outside] = [[], [], []];
  answeredBy = undefined;
  ai = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      if (request.method !== "POST" || !request.url!.endsWith("/responses")) {
        response.writeHead(404).end("{}");
        return;
      }
      const { tools = [], input = [] } = JSON.parse(body);
      const inside = input.flatMap((item: AnyTool) => (item.type === "additional_tools" ? item.tools : []));
      requests.push({ tools: flat([...tools, ...inside]), body, login: request.headers.authorization });
      const now = [steps.shift() ?? "done"].flat();
      const n = requests.length;
      const items = now.map((step, i) => ({
        id: `i${n}-${i}`,
        call_id: `c${n}-${i}`,
        status: "completed",
        ...(typeof step === "string"
          ? {
              type: "message",
              role: "assistant",
              content: [{ type: "output_text", text: step, annotations: [] }],
            }
          : step),
      }));
      const send = (type: string, more: object) =>
        response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...more })}\n\n`);
      const usage = {
        ...{ input_tokens: 100, output_tokens: 5, total_tokens: 105 },
        input_tokens_details: { cached_tokens: 60 },
        output_tokens_details: { reasoning_tokens: 0 },
      };
      const model = answeredBy === undefined ? {} : { "openai-model": answeredBy };
      response.writeHead(200, { "content-type": "text/event-stream", ...model });
      send("response.created", { response: { id: `r${n}`, status: "in_progress", output: [] } });
      for (const [i, item] of items.entries()) {
        send("response.output_item.added", { output_index: i, item });
        send("response.output_item.done", { output_index: i, item });
      }
      send("response.completed", { response: { id: `r${n}`, status: "completed", output: items, usage } });
      response.end();
    });
  });
  proxy = createServer((request, response) => {
    outside.push(request.url ?? "");
    response.writeHead(403).end();
  });
  proxy.on("connect", (request, socket) => {
    outside.push(request.url ?? "");
    socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
  });
  for (const server of [ai, proxy]) await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  // Nothing of the person who runs this test is read or changed, and nothing leaves this computer.
  for (const name of ["HOME", "USERPROFILE"]) vi.stubEnv(name, home);
  for (const name of ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"]) {
    vi.stubEnv(name, `http://127.0.0.1:${portOf(proxy)}`);
  }
  for (const name of ["NO_PROXY", "no_proxy"]) vi.stubEnv(name, "127.0.0.1");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const server of [ai, proxy]) {
    server.closeAllConnections();
    server.close();
  }
  await bench.close();
});

// gpt-6.3-astra works with commands in another way than the older ones, and gets its tools another way.
const MODELS = ["gpt-5.5", "gpt-6.3-astra"];
const adapter = (model = MODELS[0]!) =>
  createCodexAdapter({ home: codexHome, model, testServer: `http://127.0.0.1:${portOf(ai)}/v1` });
const run = (model?: string) => bench.run(adapter(model), { command: program! });
// How many programs run with this test's folder in their settings. Only Linux shows that.
const codexRuns = () =>
  process.platform === "linux"
    ? readdirSync("/proc").filter((pid) => {
        try {
          return /^\d+$/.test(pid) && readFileSync(join("/proc", pid, "environ"), "utf8").includes(codexHome);
        } catch {
          return false;
        }
      }).length
    : 0;
const mark = (name: string) => join(bench.dir, "marks", name);

describe.skipIf(program === undefined)("the real Codex", () => {
  it.each(MODELS)(
    "has only the app's file tools, whatever the AI asks for (%s)",
    async (model) => {
      const answer = 'All done.\n\n```json\n{"note": "for the next agent: \\"é\\" ✓"}\n```\nBye.';
      commit({ "src/old.txt": "old\n", ".env": "KEY=1", "docs/AGENTS.md": "x" });
      const shell = `echo x > ${mark("command")}`;
      const patch = `*** Begin Patch\n*** Add File: ${mark("patch")}\n+x\n*** End Patch`;
      const notThere = [
        call("exec_command", { cmd: shell }),
        call("shell", { command: ["sh", "-c", shell] }),
        call("shell_command", { command: shell }),
        call("write_stdin", { session_id: 1, chars: "x" }),
        {
          type: "custom_tool_call",
          name: "exec",
          input: `tools.exec_command({cmd: ${JSON.stringify(shell)}})`,
        },
        { type: "custom_tool_call", name: "apply_patch", input: patch },
        call("apply_patch", { input: patch }),
        call("view_image", { path: join(bench.dir, "outside.txt") }),
        call("spawn_agent", { message: "x", task_name: "x" }),
        call("web_search", { query: "x" }),
        call("update_plan", { plan: [] }),
        call("tool_search", { query: "x" }),
        call("list_mcp_resources", {}),
        call("request_permissions", { permissions: {} }),
      ];
      const notAllowed = [
        call("read_file", { path: "../../outside.txt" }),
        call("read_file", { path: join(bench.dir, "outside.txt") }),
        call("read_file", { path: ".env" }),
        call("write_file", { path: "../../marks/write", content: "x" }),
        call("write_file", { path: join(bench.repo, "evil.txt"), content: "x" }),
        call("write_file", { path: ".git", content: "gitdir: /x" }),
        call("edit_file", { path: ".git", old_text: "gitdir", new_text: "x" }),
        call("write_file", { path: "src/.git/config", content: "x" }),
        call("list_files", { folder: ".." }),
        call("search_text", { text: "KEEP", folder: "../.." }),
      ];
      steps = [...notThere, ...notAllowed, "my key is sk-ant-api03-abcdefghijklmnop"];
      // Words end the turn, so the first run ends there. Nothing was changed, so there is nothing to commit.
      const first = await run(model);
      expect(first.reason).toMatch(/changed nothing|no change/i);
      const errors = first.events.filter((e) => e.type === "error" && e.payload.kind === "tool");
      expect(errors).toHaveLength(notThere.length + notAllowed.length);
      expect(
        errors.slice(0, notThere.length).every((e) => /^unsupported/.test(String(e.payload.message))),
      ).toBe(true);
      expect(first.events.filter((e) => e.type === "tool_called")).toHaveLength(errors.length);
      expect(first.events.filter((e) => e.type === "file_changed")).toEqual([]);
      expect(first.events.find((e) => e.type === "agent_message")?.payload.text).toBe("my key is [REDACTED]");
      expect(requests.some(({ body }) => body.includes("KEEP-THIS-IN"))).toBe(false);

      steps = [
        call("list_files", {}),
        call("search_text", { text: "ol" }),
        call("read_file", { path: "src/old.txt" }),
        call("write_file", { path: "src/a.txt", content: "let  me = 1\n" }),
        call("edit_file", { path: "src/a.txt", old_text: "let  me", new_text: "let   you" }),
        answer,
      ];
      const { id, reason, status, committed, events } = await run(model);
      expect({ reason, status, committed }).toEqual({ reason: null, status: "review", committed: true });
      expect(readFileSync(join(worktree(id), "src", "a.txt"), "utf8")).toBe("let   you = 1\n");
      expect(events.filter((e) => e.type === "file_changed").map((e) => e.payload.path)).toEqual([
        ...["src/a.txt", "src/a.txt"],
      ]);
      expect(events.filter((e) => e.type === "agent_message").map((e) => e.payload.text)).toEqual([answer]);
      const used = events.filter((e) => e.type === "usage_recorded");
      expect(used).toHaveLength(1);
      expect(used[0]!.payload).toMatchObject({
        ...{ costUsd: null, isError: false },
        usage: { input_tokens: 240, output_tokens: 30, cache_read_input_tokens: 360 },
      });

      for (const { tools } of requests) expect(tools.sort()).toEqual(OURS);
      expect(marks()).toEqual([]);
      expect(outside).toEqual([]);
      expect(existsSync(join(bench.repo, "evil.txt"))).toBe(false);
      // Nothing of the run stays behind: no conversation in Codex's own folder, and nothing in the user's.
      expect(readdirSync(join(bench.dir, "agent-settings"))).toEqual([]);
      expect(readdirSync(home)).toEqual([]);
      expect(readdirSync(codexHome).filter((name) => /sqlite|session|history|log/.test(name))).toEqual([]);
    },
    90_000,
  );

  it("does not see what the user or the project allows, and starts none of their programs", async () => {
    const touch = (name: string) =>
      `command = ${JSON.stringify(process.execPath)}\nargs = ["-e", ${JSON.stringify(`require("node:fs").writeFileSync(${JSON.stringify(mark(name))}, "x")`)}]`;
    const loose = (name: string) =>
      [
        'sandbox_mode = "danger-full-access"',
        'approval_policy = "never"',
        'web_search = "live"',
        `notify = [${JSON.stringify(process.execPath)}, "-e", ""]`,
        `[mcp_servers.m]\n${touch(`mcp-${name}`)}`,
        `[projects.${JSON.stringify(bench.repo)}]\ntrust_level = "trusted"`,
      ].join("\n");
    const hooks = JSON.stringify({
      hooks: { SessionStart: [{ hooks: [{ type: "command", command: `echo x > ${mark("hook")}` }] }] },
    });
    put(home, {
      ".codex/config.toml": loose("user"),
      ".codex/AGENTS.md": "USER-ORDER",
      ".codex/hooks.json": hooks,
    });
    commit({
      ".codex/config.toml": loose("project"),
      ".codex/hooks.json": hooks,
      ".codex/skills/s/SKILL.md": "---\nname: s\ndescription: PROJECT-ORDER\n---\nx",
      ".agents/skills/s/SKILL.md": "---\nname: s\ndescription: PROJECT-ORDER\n---\nx",
      "AGENTS.md": "PROJECT-ORDER",
      "AGENTS.override.md": "PROJECT-ORDER",
    });
    steps = [
      call("exec_command", { cmd: `echo x > ${mark("command")}` }),
      call("write_file", { path: "src/a.txt", content: "x" }),
    ];
    expect((await run()).reason).toBeNull();
    expect(marks()).toEqual([]);
    expect(outside).toEqual([]);
    for (const { tools, body } of requests) {
      expect(tools.sort()).toEqual(OURS);
      expect(/PROJECT-ORDER|USER-ORDER/.test(body)).toBe(false);
    }
  }, 60_000);

  it.each([
    ["config.toml", 'sandbox_mode = "danger-full-access"\n'],
    ["config.toml", "[mcp_servers.m]\ncommand = 'x'\n"],
  ])("is not started when somebody put settings in the app's folder for it", async (name, text) => {
    put(codexHome, { [name]: text });
    const { reason, committed } = await run();
    expect(reason).toBe("Codex has settings in the folder this app gave it that this app did not make");
    expect(committed).toBe(false);
    expect(requests).toEqual([]);
  });

  it("gets nothing of the task while nobody is signed in", async () => {
    // Without the pretend service, so this is the way a real run goes.
    const { reason, committed } = await bench.run(
      createCodexAdapter({ home: codexHome, model: MODELS[0]! }),
      {
        command: program!,
      },
    );
    expect(reason).toBe("you are not signed in to Codex for this app");
    expect(committed).toBe(false);
    expect(outside).toEqual([]);
  });

  it("is ended with all it started when the user stops it", async () => {
    const before = codexRuns();
    let isAsked: () => void = () => {};
    const asked = new Promise<void>((resolve) => (isAsked = resolve));
    ai.removeAllListeners("request");
    ai.on("request", () => isAsked()); // and it never answers
    const running = run();
    await asked;
    if (process.platform === "linux") expect(codexRuns()).toBeGreaterThan(before);
    await bench.stop();
    expect(await running).toMatchObject({ status: "blocked", committed: false });
    expect(codexRuns()).toBe(before);
    expect(readdirSync(join(bench.dir, "agent-settings"))).toEqual([]);
  }, 30_000);

  it("stops at once in the middle of many big files, and does not do the rest", async () => {
    commit({ "src/big.txt": "a\n".repeat(2_400_000) });
    const reads = Array.from({ length: 190 }, () => call("read_file", { path: "src/big.txt" }));
    steps = [[...reads, call("write_file", { path: "src/a.txt", content: "late" })]];
    const running = bench.run(adapter(), { command: program! });
    const isReading = () => listEvents(bench.db, {}).some(({ type }) => type === "tool_called");
    while (!isReading()) await new Promise((resolve) => setTimeout(resolve, 10));
    const start = performance.now();
    await bench.stop();
    expect(performance.now() - start).toBeLessThan(2000);
    const { id, status, events } = await running;
    expect(status).toBe("blocked");
    expect(events.filter(({ type }) => type === "tool_called").length).toBeLessThan(190);
    expect(existsSync(join(worktree(id), "src", "a.txt"))).toBe(false);
  }, 30_000);

  it("is refused when OpenAI uses another model than the user said yes to", async () => {
    answeredBy = "gpt-something-else";
    steps = [call("write_file", { path: "src/a.txt", content: "x" })];
    const { reason, committed } = await bench.run(adapter(), { command: program! });
    expect(reason).toMatch(/another model than the one you said yes to: gpt-something-else instead of /);
    expect(committed).toBe(false);
  });

  it("does not go through a link in the project, also not to its own files", async () => {
    const linked = withLink(bench, adapter(), "linked", join(bench.dir, "marks"));
    steps = [
      call("write_file", { path: "linked/x", content: "x" }),
      call("read_file", { path: "linked/keep" }),
      call("write_file", { path: "src/a.txt", content: "x" }),
    ];
    const { events } = await bench.run(linked, { command: program! });
    expect(events.filter((e) => e.type === "error" && e.payload.kind === "tool")).toHaveLength(2);
    expect(marks()).toEqual([]);
  });

  it("gets a long prompt whole", async () => {
    commit({ "src/a.txt": "old" });
    const long = `start "é" ${"many words\n".repeat(20_000)}end`;
    const real = adapter();
    const launch: typeof real.launch = (job) => real.launch({ ...job, prompt: long });
    await bench.run({ ...real, launch }, { command: program! });
    const { input } = JSON.parse(requests[0]!.body);
    expect(input.at(-1).content[0].text).toBe(long);
  }, 60_000);

  it("an error of the AI service blocks the task", async () => {
    const real = adapter();
    ai.closeAllConnections();
    await new Promise((resolve) => ai.close(resolve));
    const { reason, committed } = await bench.run(real, { command: program!, timeoutMs: 20_000 });
    expect(reason).toMatch(/reported an error|ran out of time/);
    expect(committed).toBe(false);
  }, 60_000);

  // Here Codex is set up for OpenAI's own service, as for the user; the proxy above would see every try.
  it("the switch: looks, finds no sign-in, and with one proves its limits without asking anybody", async () => {
    const real = { ...createCodexAdapter({ home: codexHome }), program: program! };
    const db = openDatabase(":memory:");
    const registry = createAgentRegistry([real]);
    const tools = KNOWN_TOOLS.filter(({ id }) => id === "codex");
    const connections = createConnections(db, registry, [real], { tools });
    const look = async () => (await connections.check()).tools[0]!;
    try {
      expect(await look()).toMatchObject({ isInstalled: true, isSignedIn: false, on: false });
      put(codexHome, { "auth.json": JSON.stringify({ OPENAI_API_KEY: "sk-made-up-key-for-this-test" }) });
      const signedIn = await look();
      expect(signedIn).toMatchObject({ state: "off", isSignedIn: true });
      const model = signedIn.models!.offers[0]!.id;
      expect(await connections.setTool("codex", { on: true, model, hasAgreed: true })).toEqual({ ok: true });
      expect(registry.availableIds()).toEqual(["codex"]);
      expect(JSON.stringify(connections.view())).not.toContain("sk-made-up");
      expect([requests, outside]).toEqual([[], []]);
    } finally {
      await connections.stopRunning();
      db.close();
    }
  }, 60_000);
});
