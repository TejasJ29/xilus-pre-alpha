/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by this test */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { saveAgentSwitch } from "../storage/agent-switches.ts";
import { openDatabase, type Database } from "../storage/db.ts";
import { listEvents } from "../storage/events.ts";
import type { AgentAdapter } from "./adapter.ts";
import { claudeAdapter } from "./claude-adapter.ts";
import { createConnections, type ConnectionsOptions } from "./connections.ts";
import { KNOWN_TOOLS, type KnownTool } from "./known-tools.ts";
import { createAgentRegistry } from "./registry.ts";
import { CLAUDE_IDS } from "./test-helpers.ts";

let dir: string;
beforeAll(() => (dir = mkdtempSync(join(tmpdir(), "connections-"))));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => vi.unstubAllEnvs());

// Each made-up tool is this Node program running a small script.
const script = (code: string) => ["-e", code];
const prints = (text: string) => script(`console.log(${JSON.stringify(text)})`);
const HANGS = script("setInterval(() => {}, 1000)");
const SECRET = "someone@example.com";
const SECRET_PATH = "/home/someone/private";

// The sign-in questions, answered by one script that looks at what it was asked.
function signInScript(status: string, help = "Usage: fake auth status"): KnownTool["signIn"] {
  const code = `console.log(process.argv.includes("--help") ? ${JSON.stringify(help)} : ${JSON.stringify(status)})`;
  const helpArgs = ["-e", code, "--", "--help"];
  const ask = { helpArgs, helpSays: "Usage: fake auth status", statusArgs: ["-e", code] };
  return { command: "fake login", ask };
}

function tool(id: string, changes: Partial<KnownTool> = {}): KnownTool {
  const base = KNOWN_TOOLS.find((known) => known.id === "claude")!;
  return {
    ...base,
    id,
    program: process.execPath,
    versionArgs: prints("v1.2.3"),
    signIn: undefined,
    ...changes,
  };
}

// An adapter for the made-up tool "claude", with Claude's agents.
const adapterFor = ({ program, versionArgs }: KnownTool): AgentAdapter => ({
  ...claudeAdapter,
  program,
  versionArgs,
});

function setup(
  tools: KnownTool[],
  {
    db = openDatabase(":memory:"),
    off = [] as string[],
    ...options
  }: ConnectionsOptions & { db?: Database; off?: string[] } = {},
) {
  const adapters = tools.filter((t) => t.id === "claude").map(adapterFor);
  const registry = createAgentRegistry(adapters, { off });
  const connections = createConnections(db, registry, adapters, { tools, ...options });
  return { db, registry, connections };
}

// An ended program can stay in the list for a moment on Linux: dead, but signal 0 still finds it.
function isAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return process.platform !== "linux" || !/^\d+ \(.*\) Z/.test(readFileSync(`/proc/${pid}/stat`, "utf8"));
  } catch {
    return false;
  }
}

const one = async (made: KnownTool, options: ConnectionsOptions = {}) =>
  (await setup([made], options).connections.check()).tools[0]!;

// Somewhere to put programs that are not on PATH.
function home(name: string, ...files: string[]) {
  const folder = join(dir, name);
  for (const file of files) {
    const full = join(folder, file);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, "never started");
  }
  return { HOME: folder, USERPROFILE: folder, APPDATA: join(folder, "AppData") };
}

describe("connections", () => {
  it("is checking until the first check is done", async () => {
    const { connections } = setup([tool("claude"), tool("codex")]);
    expect(connections.view()).toMatchObject({
      checkedAt: null,
      tools: [{ state: "checking" }, { state: "checking" }],
    });
    const done = await connections.check();
    expect(done.checkedAt).not.toBeNull();
    expect(done.tools.map((t) => [t.state, t.version])).toEqual([
      ["ready", "1.2.3"],
      ["coming_later", "1.2.3"],
    ]);
    expect(done.tools[0]!.agents).toEqual(
      claudeAdapter.agents.map(({ id, name }) => ({ id, name, on: true, available: true, reason: null })),
    );
    expect(done.tools[0]).toMatchObject({ installCommand: null, installUrl: null, signInCommand: null });
  });

  it("never gives a tool without an adapter any agent", async () => {
    const { connections, registry } = setup([tool("codex")]);
    expect((await connections.check()).tools[0]).toMatchObject({ state: "coming_later", agents: [] });
    expect(registry.availableIds()).toEqual([]);
    expect(registry.find("codex")).toMatchObject({ ok: false });
    expect(connections.setAgent("codex", true)).toMatchObject({ ok: false, kind: "not_found" });
  });

  it("says when a tool is not there, with the way to install it", async () => {
    const found = await one(tool("claude", { program: "no-such-tool-xyz" }), {
      env: home("empty"),
      platform: "linux",
    });
    expect(found).toMatchObject({
      state: "not_found",
      version: null,
      installCommand: "curl -fsSL https://claude.ai/install.sh | bash",
      installUrl: "https://code.claude.com/docs/en/setup",
    });
    expect(found.agents[0]).toMatchObject({ available: false, reason: "it is not installed" });
  });

  it("finds a tool outside PATH without starting it", async () => {
    const env = home("local", ".local/bin/no-such-tool-xyz");
    const found = await one(tool("codex", { program: "no-such-tool-xyz" }), { env, platform: "linux" });
    expect(found.state).toBe("cannot_start");
    expect(found.why).toMatch(/not on PATH/);
    expect(JSON.stringify(found)).not.toContain(dir);
  });

  it("on Windows, tells an npm script from a program that is only off PATH", async () => {
    const npm = home("npm", "AppData/npm/no-such-tool-xyz.cmd");
    const made = tool("claude", { program: "no-such-tool-xyz" });
    const script = await one(made, { env: npm, platform: "win32" });
    expect(script.state).toBe("cannot_start");
    expect(script.why).toMatch(/npm.*native installer/);
    expect(script.installCommand).toBe("irm https://claude.ai/install.ps1 | iex");

    const native = home("native", ".local/bin/no-such-tool-xyz.exe");
    expect((await one(made, { env: native, platform: "win32" })).why).toMatch(/not on PATH/);
  });

  it("does not trust an adapter that is not in the list of tools more than the others", async () => {
    const check = async (program: string, code: string) => {
      const adapter = { ...claudeAdapter, program, versionArgs: script(code) };
      const registry = createAgentRegistry([adapter]);
      await createConnections(openDatabase(":memory:"), registry, [adapter], { tools: [] }).check();
      return registry.list()[0]!.reason;
    };
    expect(await check(process.execPath, "process.exit(0)")).toBeNull();
    expect(await check(process.execPath, "process.exit(1)")).toMatch(/did not answer/);
    expect(await check("no-such-tool-xyz", "")).toBe("it is not installed");
  });

  it("ends a program that hangs", async () => {
    const hanging = tool("claude", { versionArgs: HANGS });
    const found = await one(hanging, { timeLimitMs: 1500 });
    expect(found).toMatchObject({ state: "cannot_start", version: null });
    expect(found.why).toMatch(/did not answer/);
    const later = await one(tool("codex", { versionArgs: HANGS }), { timeLimitMs: 1500 });
    expect(later).toMatchObject({ state: "coming_later", version: null });
  }, 20_000);

  it("ends a check that is running when the app closes, and starts nothing after that", async () => {
    const log = join(dir, "started.txt");
    const versionArgs = script(
      `require("fs").appendFileSync(${JSON.stringify(log)}, process.pid + " "); setInterval(() => {}, 1000)`,
    );
    const started = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split(" ").map(Number) : []);
    const { connections } = setup([tool("claude", { versionArgs }), tool("codex", { versionArgs })]);
    const check = connections.check();
    await expect.poll(() => started().length, { timeout: 5_000 }).toBe(2);
    await connections.stopRunning();
    await check;
    for (const pid of started()) await expect.poll(() => isAlive(pid)).toBe(false);
    await connections.check();
    expect(started()).toHaveLength(2);
  });

  it("passes on nothing a program prints but the version", async () => {
    const noisy = script(
      `console.log("${SECRET} ${SECRET_PATH} 4.5.6 " + "Z".repeat(1024 * 1024)); console.error("${SECRET}")`,
    );
    const status = JSON.stringify({ loggedIn: true, email: SECRET, configDirectory: SECRET_PATH });
    const failing = script(`console.error("${SECRET}"); process.exit(2)`);
    const logged = vi.spyOn(console, "log");
    const errors = vi.spyOn(console, "error");
    const { db, connections } = setup([
      tool("claude", { versionArgs: noisy, signIn: signInScript(status) }),
      tool("codex", { versionArgs: noisy }),
      tool("opencode", { versionArgs: failing }),
    ]);
    const answer = await connections.check();
    expect(answer.tools.map((t) => t.version)).toEqual(["4.5.6", "4.5.6", null]);
    const everything = JSON.stringify([answer, listEvents(db), logged.mock.calls, errors.mock.calls]);
    for (const secret of [SECRET, SECRET_PATH, "ZZZZ"]) expect(everything).not.toContain(secret);
  });

  it("knows yes and no from the sign-in command, and calls anything else unknown", async () => {
    const no = await one(tool("claude", { signIn: signInScript('{"loggedIn":false}') }));
    expect(no).toMatchObject({ state: "needs_sign_in", signInCommand: "fake login" });
    expect(no.agents[0]).toMatchObject({ available: false, reason: "you are not signed in to it" });

    const yes = await one(tool("claude", { signIn: signInScript('{"loggedIn":true}') }));
    expect(yes).toMatchObject({ state: "ready", why: null, signInCommand: null });

    for (const signIn of [
      signInScript("something else"),
      // A version without the command: the status question must not be asked at all.
      signInScript('{"loggedIn":false}', "Usage: fake [prompt]"),
    ]) {
      const unknown = await one(tool("claude", { signIn }));
      expect(unknown).toMatchObject({ state: "ready", signInCommand: "fake login" });
      expect(unknown.why).toMatch(/could not be checked/);
    }
  });

  it("sees a tool that was installed between two checks", async () => {
    const folder = join(dir, "bin");
    mkdirSync(folder);
    vi.stubEnv("PATH", [folder, process.env.PATH].join(delimiter));
    const made = tool("claude", { program: "made-up-tool-xyz", versionArgs: ["--version"] });
    const { connections, registry } = setup([made], { env: home("none") });
    expect((await connections.check()).tools[0]!.state).toBe("not_found");

    const name = process.platform === "win32" ? "made-up-tool-xyz.exe" : "made-up-tool-xyz";
    copyFileSync(process.execPath, join(folder, name));
    expect((await connections.check()).tools[0]).toMatchObject({
      state: "ready",
      version: process.versions.node,
    });
    expect(registry.availableIds()).toEqual(CLAUDE_IDS);
  }, 30_000);

  it("shares one check between two calls", async () => {
    const count = join(dir, "starts");
    const counting = script(
      `require("fs").appendFileSync(${JSON.stringify(count)}, "x"); console.log("1.0.0")`,
    );
    const { connections } = setup([
      tool("claude", { versionArgs: counting }),
      tool("codex", { versionArgs: counting }),
    ]);
    const first = connections.check();
    const second = connections.check();
    expect(connections.view().tools[0]!.state).toBe("checking");
    expect(await first).toBe(await second);
    expect(readFileSync(count, "utf8")).toBe("xx"); // once for each tool
  });

  it("switches agents at once and keeps the choice after a restart", async () => {
    const tools = [tool("claude")];
    const { db, connections, registry } = setup(tools);
    await connections.check();
    expect(connections.setAgent("claude-opus", false)).toEqual({ ok: true });
    expect(registry.find("claude-opus")).toMatchObject({ ok: false });

    const again = setup(tools, { db });
    const view = await again.connections.check();
    expect(view.tools[0]!.agents[0]).toMatchObject({
      on: false,
      available: false,
      reason: "it is switched off",
    });
    expect(again.registry.availableIds()).toEqual(["claude-sonnet", "claude-haiku"]);
  });

  it("keeps at least one agent for the Lead, also when two pages switch at the same time", async () => {
    const { db, connections, registry } = setup([tool("claude")]);
    await connections.check();
    connections.setAgent("claude-opus", false);
    // Both pages still show two agents that are on.
    const pages = [connections.setAgent("claude-sonnet", false), connections.setAgent("claude-haiku", false)];
    expect(pages[0]).toEqual({ ok: true });
    expect(pages[1]).toMatchObject({ ok: false, kind: "refused" });
    expect(!pages[1]!.ok && pages[1]!.reason).toMatch(/the Lead.*at least one/);
    expect(await connections.setTool("claude", { on: false })).toMatchObject({ kind: "refused" });
    expect(registry.availableIds()).toEqual(["claude-haiku"]);
    expect(connections.view().tools[0]).toMatchObject({ state: "ready", on: null });
    expect(listEvents(db)).toHaveLength(2);
  });

  it("an earlier version may have left all agents off: then each can be switched on again", async () => {
    const db = openDatabase(":memory:");
    for (const id of CLAUDE_IDS) saveAgentSwitch(db, id, false);
    const { connections, registry } = setup([tool("claude")], { db });
    await connections.check();
    expect(connections.view().tools[0]).toMatchObject({ state: "off", why: "You switched it off." });
    expect(connections.setAgent("claude-haiku", true)).toEqual({ ok: true });
    expect(registry.availableIds()).toEqual(["claude-haiku"]);
  });

  it("lets the setting win over a switch, and says so", async () => {
    const { db, connections } = setup([tool("claude")], { off: ["claude"] });
    // Not even started, so it is "off" before and after the check.
    expect(connections.view().tools[0]!.state).toBe("off");
    const view = await connections.check();
    expect(view.tools[0]).toMatchObject({ state: "off", version: null });
    expect(view.tools[0]!.why).toMatch(/ACR_AGENTS_OFF/);
    expect(view.tools[0]!.agents[0]!.reason).toMatch(/ACR_AGENTS_OFF/);
    const result = connections.setAgent("claude-opus", true);
    expect(result).toMatchObject({ ok: false, kind: "refused" });
    expect(!result.ok && result.reason).toMatch(/ACR_AGENTS_OFF/);
    expect(listEvents(db)).toEqual([]);
  });
});
