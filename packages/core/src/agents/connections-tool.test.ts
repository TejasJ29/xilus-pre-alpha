/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by this test */
// Switching on a tool that needs the user's yes, a model and a proof of its limits. With a pretend
// OpenCode (fixtures/fake-opencode.mjs) and the real adapter.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { removeFolder } from "../remove-folder.ts";
import { saveAgentSwitch } from "../storage/agent-switches.ts";
import { openDatabase, type Database } from "../storage/db.ts";
import { listEvents } from "../storage/events.ts";
import type { AgentAdapter } from "./adapter.ts";
import { claudeAdapter } from "./claude-adapter.ts";
import { createConnections, type RunningConnections, type ToolChange } from "./connections.ts";
import { KNOWN_TOOLS } from "./known-tools.ts";
import { createOpencodeAdapter } from "./opencode-adapter.ts";
import { fakeOpencodeArgs, type FakeOpencode } from "./opencode-test-helpers.ts";
import { createAgentRegistry } from "./registry.ts";

const MODELS = {
  "opencode/small-free": { cost: { input: 0, output: 0 } },
  "maker/good": { cost: { input: 3, output: 15 } },
  "maker/gpt-5": {},
};
const YES: ToolChange = { on: true, model: "maker/good", hasAgreed: true };

let dir: string;
let db: Database;
let recordFile: string;
const open: RunningConnections[] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "connect-tool-"));
  mkdirSync(join(dir, "home"));
  mkdirSync(join(dir, "tmp"));
  recordFile = join(dir, "record.jsonl");
  db = openDatabase(join(dir, "app.db"));
  for (const name of ["HOME", "USERPROFILE"]) vi.stubEnv(name, join(dir, "home"));
  for (const name of ["TMPDIR", "TMP", "TEMP"]) vi.stubEnv(name, join(dir, "tmp"));
  for (const name of ["XDG_CONFIG_HOME", "XDG_DATA_HOME"]) vi.stubEnv(name, undefined);
});
afterEach(async () => {
  for (const connections of open.splice(0)) await connections.stopRunning();
  vi.unstubAllEnvs();
  db.close();
  removeFolder(dir);
});

const version = ["-e", "console.log('1.19.6')"];
async function setup(does: FakeOpencode = {}, { off = [] as string[], proofLimitMs = 20_000 } = {}) {
  const program = { program: process.execPath, versionArgs: version };
  const opencode: AgentAdapter = { ...createOpencodeAdapter(), ...program };
  const adapters = [{ ...claudeAdapter, ...program }, opencode];
  const registry = createAgentRegistry(adapters, { off });
  const prefixArgs = fakeOpencodeArgs({ models: MODELS, recordFile, ...does });
  const tools = KNOWN_TOOLS.filter(({ id }) => id === "opencode");
  const connections = createConnections(db, registry, adapters, {
    tools,
    proofLimitMs,
    extras: { prefixArgs },
  });
  open.push(connections);
  await connections.check();
  const view = () => connections.view().tools[0]!;
  const set = (change: ToolChange) => connections.setTool("opencode", change);
  const isOn = () => registry.availableIds().includes("opencode");
  return { registry, connections, view, set, isOn };
}
const steps = () =>
  existsSync(recordFile)
    ? readFileSync(recordFile, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { step: string; cwd: string; names: string[] })
    : [];
const reasonOf = (result: Awaited<ReturnType<RunningConnections["setTool"]>>) =>
  result.ok ? null : result.reason;

describe("a tool that needs the user's yes", () => {
  it("is off at first, and shows its models and prices", async () => {
    vi.stubEnv("GH_TOKEN", "not-real");
    const { view, isOn } = await setup();
    expect(isOn()).toBe(false);
    expect(view()).toMatchObject({
      state: "off",
      on: false,
      isInstalled: true,
      isSignedIn: true, // it offers models of another company
      version: "1.19.6",
      why: "It stays off until you switch it on here.",
      signInCommand: null,
      models: { agreed: null, ownCompany: "opencode", isProving: false },
    });
    expect(view().models!.offers).toEqual([
      { id: "opencode/small-free", company: "opencode", price: { input: 0, output: 0 } },
      { id: "maker/good", company: "maker", price: { input: 3, output: 15 } },
      { id: "maker/gpt-5", company: "maker", price: null },
    ]);
    const [asked, ...more] = steps();
    expect(more).toEqual([]);
    expect(asked!.step).toBe("models");
    expect(asked!.cwd).toContain("control-room-"); // no project's folder
    expect(asked!.names).not.toContain("GH_TOKEN");
    expect(readdirSync(join(dir, "tmp"))).toEqual([]);
  });

  it("cannot tell whether the user is signed in when there are only its own models", async () => {
    const { view } = await setup({ models: { "opencode/small-free": {} } });
    expect(view()).toMatchObject({ isSignedIn: null, signInCommand: "opencode auth login" });
  });

  it("is switched on only with a yes, a model it has, and a proof", async () => {
    const { set, isOn, view, registry, connections } = await setup();
    expect(reasonOf(await set({ on: true }))).toMatch(/choose one of the models/);
    expect(reasonOf(await set({ on: true, model: "maker/good" }))).toMatch(/needs your OK/);
    const invented = { ...YES, model: "maker/invented" } as ToolChange;
    expect(reasonOf(await set(invented))).toMatch(/choose one of the models/);
    // Not past it by the switch for one agent either.
    expect(connections.setAgent("opencode", true)).toMatchObject({ ok: false, kind: "refused" });
    expect(isOn()).toBe(false);
    expect(listEvents(db)).toEqual([]);
    expect(steps().map(({ step }) => step)).toEqual(["models"]);

    expect(await set(YES)).toEqual({ ok: true });
    expect(isOn()).toBe(true);
    expect(registry.find("opencode")).toMatchObject({ ok: true, agent: { model: "maker/good" } });
    expect(view()).toMatchObject({ state: "ready", on: true, models: { agreed: "maker/good" } });
    // Asked for its limits, but never run.
    expect(steps().map(({ step }) => step)).toEqual(["models", "paths", "config", "agent"]);
    expect(readdirSync(join(dir, "tmp"))).toEqual([]);
  });

  it("keeps the choice and the yes after a restart, but proves its limits again when switched on", async () => {
    const first = await setup();
    await first.set(YES);
    expect((await setup()).isOn()).toBe(true);

    expect(await first.set({ on: false })).toEqual({ ok: true });
    const again = await setup();
    expect(again.isOn()).toBe(false);
    expect(again.view()).toMatchObject({ why: "You switched it off.", models: { agreed: "maker/good" } });
    const before = steps().length;
    expect(await again.set({ on: true })).toEqual({ ok: true });
    expect(steps()).toHaveLength(before + 3);
    // Another model can mean another company and other costs.
    expect(reasonOf(await again.set({ on: true, model: "opencode/small-free" }))).toMatch(/needs your OK/);
    expect(again.registry.find("opencode")).toMatchObject({ agent: { model: "maker/good" } });
  });

  it("a saved switch without a yes counts for nothing", async () => {
    saveAgentSwitch(db, "opencode", true);
    expect((await setup()).isOn()).toBe(false);
  });

  const failures: [string, FakeOpencode, RegExp][] = [
    ["settings of somebody else", { managed: { permission: { bash: "allow" } } }, /other settings/],
    ["one answer missing", { exit: { agent: 1 } }, /did not say what it can do/],
    ["a strange answer", { answers: { paths: "\u001b[31mhello" } }, /did not say what it can do/],
  ];
  it.each(failures)("stays off with %s, and says why", async (_name, does, why) => {
    const { set, isOn } = await setup(does);
    const reason = reasonOf(await set(YES));
    expect(reason).toMatch(/was not switched on, because it did not prove its limits/);
    expect(reason).toMatch(why);
    expect(isOn()).toBe(false);
    expect(listEvents(db)).toEqual([]);
  });

  it("stays off with a model that cannot be limited", async () => {
    const { set, isOn } = await setup();
    const change: ToolChange = { on: true, model: "maker/gpt-5", hasAgreed: true };
    expect(reasonOf(await set(change))).toContain("apply_patch");
    expect(isOn()).toBe(false);
  });

  it("stays off when it hangs, and nothing of it is left running", async () => {
    const { set, isOn } = await setup({ hang: "config" }, { proofLimitMs: 1500 });
    expect(reasonOf(await set(YES))).toMatch(/took too long/);
    expect(isOn()).toBe(false);
    expect(readdirSync(join(dir, "tmp"))).toEqual([]);
  }, 20_000);

  it("two pages: one proof at a time, and a switch off meanwhile counts", async () => {
    const { set, isOn, view } = await setup({ hang: "config" });
    const first = set(YES);
    expect(view().models!.isProving).toBe(true);
    expect(reasonOf(await set(YES))).toMatch(/already being switched on/);
    expect(await set({ on: false })).toEqual({ ok: true });
    expect(reasonOf(await first)).toMatch(/stopped/);
    expect(isOn()).toBe(false);
    expect(view().models!.isProving).toBe(false);
  });

  it("switching off its agent meanwhile counts just the same", async () => {
    const { set, isOn, view, connections } = await setup({ hang: "config" });
    const change = set(YES);
    expect(connections.setAgent("opencode", false)).toEqual({ ok: true });
    expect(reasonOf(await change)).toMatch(/stopped/);
    expect(isOn()).toBe(false);
    expect(view().models!.isProving).toBe(false);
    expect((await setup()).isOn()).toBe(false); // nothing was saved either
  });

  it("the end of the app ends a proof", async () => {
    const { set, connections } = await setup({ hang: "config" });
    const change = set(YES);
    await connections.stopRunning();
    expect(reasonOf(await change)).toMatch(/stopped/);
    expect(reasonOf(await set(YES))).toMatch(/closing/);
  });

  it("shows nothing of a hostile list of models", async () => {
    const answers = {
      models: `\u001b[2J<img src=x>/a\n--auto/x\nmaker/sk-ant-api03-${"a".repeat(30)}\n{}\n`,
    };
    const { view, set } = await setup({ answers });
    expect(view()).toMatchObject({ state: "off", why: expect.stringMatching(/did not say which models/) });
    expect(view().models!.offers).toEqual([]);
    expect(reasonOf(await set(YES))).toMatch(/choose one of the models/);
  });

  it("the setting wins over the switch", async () => {
    await (await setup()).set(YES);
    const { set, isOn, view } = await setup({}, { off: ["opencode"] });
    expect(isOn()).toBe(false);
    expect(view()).toMatchObject({ state: "off", on: false, isHeldOff: true });
    expect(reasonOf(await set({ on: true }))).toMatch(/ACR_AGENTS_OFF/);
    expect((await setup()).isOn()).toBe(true); // the choice is kept for when the setting is gone
  });
});
