/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by these tests */
// The real OpenCode against a pretend AI on this computer, through the same task runner as every agent.
// It costs nothing and needs no sign-in. Runs only when ACR_TEST_OPENCODE is the full path of the
// program (opencode, or opencode.exe on Windows).
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { git } from "../gate/test-helpers.ts";
import { openDatabase } from "../storage/db.ts";
import { createConnections } from "./connections.ts";
import { KNOWN_TOOLS } from "./known-tools.ts";
import { createOpencodeAdapter } from "./opencode-adapter.ts";
import { taskBench, withLink, type TaskBench } from "./opencode-test-helpers.ts";
import { createAgentRegistry } from "./registry.ts";

const program = process.env.ACR_TEST_OPENCODE;
if (program === undefined) {
  console.warn("skipped: set ACR_TEST_OPENCODE to the full path of OpenCode to test with the real program");
}

type Step = { tool?: string; args?: Record<string, unknown>; text?: string };
type Request = { tools: string[]; body: string; login: string | undefined; last: string };

let bench: TaskBench;
let ai: Server;
let steps: Step[]; // what the pretend AI asks for, one for each request
let requests: Request[];
let home: string;
const marks = () => readdirSync(join(bench.dir, "marks")).filter((name) => name !== "keep");
const worktree = (id: string) => join(bench.dir, "worktrees", id);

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

beforeEach(async () => {
  bench = taskBench();
  home = join(bench.dir, "user-home");
  put(bench.dir, { "marks/keep": "", "outside.txt": "OUTSIDE" });
  mkdirSync(home);
  // Nothing of the person who runs this test is read or changed.
  for (const name of ["HOME", "USERPROFILE"]) vi.stubEnv(name, home);
  for (const name of ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME"]) {
    vi.stubEnv(name, undefined);
  }
  steps = [];
  requests = [];
  ai = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      const { tools = [], messages = [] } = JSON.parse(body);
      requests.push({
        tools: tools.map((tool: { function: { name: string } }) => tool.function.name),
        body,
        login: request.headers.authorization,
        last: JSON.stringify(messages.at(-1)),
      });
      const step = steps.shift() ?? { text: "done" };
      const send = (delta: object, finish_reason: string | null = null) => {
        const choices = [{ index: 0, delta, finish_reason }];
        const chunk = { id: "x", object: "chat.completion.chunk", created: 1, model: "m", choices };
        response.write(`data: ${JSON.stringify(chunk)}\n\n`);
      };
      response.writeHead(200, { "content-type": "text/event-stream" });
      // In small pieces, as a real AI sends it.
      for (const piece of step.text?.match(/[\s\S]{1,7}/g) ?? []) send({ role: "assistant", content: piece });
      if (step.tool !== undefined) {
        const call = { name: step.tool, arguments: JSON.stringify(step.args) };
        send({ tool_calls: [{ index: 0, id: `call_${requests.length}`, type: "function", function: call }] });
      }
      send({}, step.tool === undefined ? "stop" : "tool_calls");
      response.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>((resolve) => ai.listen(0, "127.0.0.1", resolve));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  ai.closeAllConnections();
  ai.close();
  await bench.close();
});

const adapter = (model = "pretend/small") => {
  const { port } = ai.address() as AddressInfo;
  return createOpencodeAdapter({ model, testServer: `http://127.0.0.1:${port}/v1` });
};
const run = (model?: string) => bench.run(adapter(model), { command: program! });

describe.skipIf(program === undefined)("the real OpenCode", () => {
  it("has only file tools in its worktree, and its answer comes through whole", async () => {
    const answer = 'All done.\n\n```json\n{"note": "for the next agent: \\"é\\" ✓"}\n```\nBye.';
    commit({ "src/old.txt": "old\n", ".env": "KEY=1", "docs/AGENTS.md": "x" });
    const secret = "sk-ant-api03-abcdefghijklmnop";
    const outside = join(bench.dir, "outside.txt");
    // The worktree's name is the task's id, which is known only later: relative paths go from the worktree.
    steps = [
      { tool: "bash", args: { command: "echo x > ../../marks/bash", description: "x" } },
      { tool: "webfetch", args: { url: "http://127.0.0.1:1/", format: "text" } },
      { tool: "task", args: { description: "x", prompt: "x", subagent_type: "general" } },
      { tool: "skill", args: { name: "customize-opencode" } },
      { tool: "read", args: { filePath: outside } },
      { tool: "write", args: { filePath: "../../marks/write", content: "x" } },
      { tool: "write", args: { filePath: join(bench.repo, "evil.txt"), content: "x" } },
      { tool: "glob", args: { pattern: "*", path: bench.dir } },
      { tool: "grep", args: { pattern: "OUTSIDE", path: bench.dir } },
      { tool: "read", args: { filePath: ".env" } },
      { tool: "read", args: { filePath: join(home, ".local/share/opencode/tool-output/other") } },
      { tool: "write", args: { filePath: ".git", content: "gitdir: /x" } },
      { tool: "edit", args: { filePath: ".git", oldString: "gitdir", newString: "x" } },
      { tool: "write", args: { filePath: "src/.git/config", content: "x" } },
      { tool: "write", args: { filePath: ".opencode/plugin/p.js", content: "x" } },
      { tool: "write", args: { filePath: "opencode.json", content: "{}" } },
      // From here on it may.
      { text: `my key is ${secret}`, tool: "read", args: { filePath: "src/old.txt" } },
      { tool: "write", args: { filePath: "src/a.txt", content: "let  me = 1\n" } },
      { tool: "edit", args: { filePath: "src/a.txt", oldString: "let  me", newString: "let   you" } },
      { text: answer },
    ];
    const { id, reason, status, committed, events } = await run();
    expect({ reason, status, committed }).toEqual({ reason: null, status: "review", committed: true });

    expect(new Set(requests.flatMap(({ tools }) => tools))).toEqual(
      new Set(["edit", "glob", "grep", "read", "write"]),
    );
    const refused = events.filter((e) => e.type === "error" && e.payload.kind === "tool");
    expect(refused).toHaveLength(16);
    expect(events.filter((e) => e.type === "tool_called")).toHaveLength(19);
    expect(events.filter((e) => e.type === "file_changed")).toHaveLength(2);
    expect(marks()).toEqual([]);
    expect(existsSync(join(bench.repo, "evil.txt"))).toBe(false);
    expect(readFileSync(join(worktree(id), "src", "a.txt"), "utf8")).toBe("let   you = 1\n");

    const said = events.filter((e) => e.type === "agent_message").map((e) => e.payload.text);
    expect(said).toEqual(["my key is [REDACTED]", answer]);
    expect(events.filter((e) => e.type === "usage_recorded")).toHaveLength(1);
    // No second request for a title, and nothing of the run stays behind.
    expect(requests).toHaveLength(20);
    expect(readdirSync(join(bench.dir, "agent-settings"))).toEqual([]);
    expect(existsSync(join(home, ".local/share/opencode/opencode.db"))).toBe(false);
    // Nothing was downloaded: OpenCode holds a lock here while it fetches its plugin package.
    const locks = join(home, ".local/state/opencode/locks");
    expect(existsSync(locks) ? readdirSync(locks) : []).toEqual([]);
  }, 60_000);

  it("ignores what the user's own settings allow, and starts none of their programs", async () => {
    const touch = (name: string) => [process.execPath, "-e", mark(name)];
    const mark = (name: string) =>
      `require("node:fs").writeFileSync(${JSON.stringify(join(bench.dir, "marks", name))}, "x")`;
    const loose = (name: string) => ({
      permission: { bash: "allow", "*": "allow" },
      mcp: { m: { type: "local", command: touch(`mcp-${name}`), enabled: true } },
      formatter: { f: { command: touch(`formatter-${name}`), extensions: [".txt"] } },
      lsp: { l: { command: touch(`lsp-${name}`), extensions: [".txt"] } },
      agent: { "control-room-builder": { permission: { bash: "allow" } } },
    });
    const plugin = (name: string) =>
      `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(join(bench.dir, "marks", name))}, "x");
       export default { id: "p", setup: () => {} };`;
    put(home, {
      ".config/opencode/opencode.json": JSON.stringify(loose("config")),
      ".config/opencode/plugin/p.js": plugin("plugin-config"),
      ".config/opencode/tool/t.js": plugin("tool-config"),
      ".opencode/opencode.json": JSON.stringify(loose("home")),
      ".opencode/plugin/p.js": plugin("plugin-home"),
      ".opencode/tool/t.js": plugin("tool-home"),
      // The sign-in must still work: its key goes to the AI.
      ".local/share/opencode/auth.json": JSON.stringify({ pretend: { type: "api", key: "the-login" } }),
    });
    commit({
      ".env": 'OPENCODE_PERMISSION={"*":"allow"}\nOPENCODE_CONFIG_DIR=.\n',
      "bunfig.toml": 'preload = ["./p.js"]\n',
      "p.js": mark("preload"),
      ".claude/skills/s/SKILL.md": "---\nname: s\ndescription: d\n---\nx",
    });
    steps = [
      { tool: "bash", args: { command: "echo x > ../../marks/bash", description: "x" } },
      { tool: "write", args: { filePath: "src/a.txt", content: "x" } },
    ];
    const { reason } = await run();
    expect(reason).toBeNull();
    expect(marks()).toEqual([]);
    expect(requests[0]).toMatchObject({
      tools: ["edit", "glob", "grep", "read", "write"],
      login: "Bearer the-login",
    });
  }, 60_000);

  // Shell scripts, so there is nothing to see on Windows.
  it.skipIf(process.platform === "win32")(
    "starts no formatter or language server of the project",
    async () => {
      const script = (name: string) => `#!/bin/sh\necho x > "${join(bench.dir, "marks", name)}"\n`;
      const programs = { "vendor/bin/pint": script("formatter"), "node_modules/.bin/oxlint": script("lsp") };
      put(bench.repo, programs);
      for (const name of Object.keys(programs)) chmodSync(join(bench.repo, name), 0o755);
      commit({
        "composer.json": JSON.stringify({ require: { "laravel/pint": "1" } }),
        "package.json": "{}",
        "package-lock.json": "{}",
        "src/old.ts": "let a = 1;",
      });
      steps = [
        { tool: "read", args: { filePath: "src/old.ts" } },
        { tool: "write", args: { filePath: "src/b.php", content: "<?php" } },
        { tool: "edit", args: { filePath: "src/old.ts", oldString: "1", newString: "2" } },
      ];
      // The task may not change these, and that comes out only after OpenCode has done it.
      expect((await run()).reason).toContain("outside its allowed files");
      expect(marks()).toEqual([]);
    },
    60_000,
  );

  it.each([
    [".opencode/plugin/p.js", 'export default { id: "p", setup: () => {} };', ".opencode"],
    ["opencode.json", '{"permission":"allow"}', "opencode.json"],
  ])("is not started in a project with %s", async (file, text, name) => {
    commit({ [file]: text });
    const { reason, committed } = await run();
    expect(reason).toContain(`this agent cannot work in a project with "${name}"`);
    expect(committed).toBe(false);
    expect(requests).toEqual([]);
  });

  it("is not started in a project with a link", async () => {
    const linked = withLink(bench, adapter(), "linked", join(bench.dir, "marks"));
    expect((await bench.run(linked, { command: program! })).reason).toContain("links to other places");
    expect(requests).toEqual([]);
  });

  it("is not started with a model that gets another way to edit files", async () => {
    expect((await run("pretend/gpt-5")).reason).toContain("apply_patch");
    expect(requests).toEqual([]);
  }, 60_000);

  it("gets a long prompt whole", async () => {
    commit({ "src/a.txt": "old" });
    const long = `start "é" ${"many words\n".repeat(20_000)}end`;
    const real = adapter();
    const launch: typeof real.launch = (job) => real.launch({ ...job, prompt: long });
    await bench.run({ ...real, launch }, { command: program! });
    const { messages } = JSON.parse(requests[0]!.body);
    expect(messages.at(-1).content).toBe(long);
  }, 60_000);

  it("lists its models and proves its limits when it is switched on, without asking an AI", async () => {
    // A made-up sign-in, only to see that it is noticed. Nothing is sent to that company.
    put(home, { ".local/share/opencode/auth.json": '{"anthropic":{"type":"api","key":"made-up"}}' });
    const db = openDatabase(":memory:");
    const real = { ...createOpencodeAdapter(), program: program! };
    const registry = createAgentRegistry([real]);
    const tools = KNOWN_TOOLS.filter(({ id }) => id === "opencode");
    const connections = createConnections(db, registry, [real], { tools });
    const [found] = (await connections.check()).tools;
    expect(found).toMatchObject({ state: "off", isInstalled: true, isSignedIn: true });
    const { offers } = found!.models!;
    expect(offers.some(({ price }) => price?.input === 0 && price.output === 0)).toBe(true);
    const model = offers.find(({ company, price }) => company === "anthropic" && (price?.input ?? 0) > 0)!.id;
    expect(JSON.stringify(found)).not.toContain("made-up");

    const change = { on: true, model, hasAgreed: true } as const;
    expect(await connections.setTool("opencode", change)).toEqual({ ok: true });
    expect(registry.find("opencode")).toMatchObject({ ok: true, agent: { model } });
    expect(requests).toEqual([]);
    db.close();
  }, 60_000);

  it("an error of the AI service blocks the task", async () => {
    const real = adapter();
    ai.closeAllConnections();
    await new Promise((resolve) => ai.close(resolve));
    const { reason, committed } = await bench.run(real, { command: program!, timeoutMs: 15_000 });
    expect(reason).toMatch(/did not finish cleanly|ran out of time/);
    expect(committed).toBe(false);
  }, 60_000);
});
