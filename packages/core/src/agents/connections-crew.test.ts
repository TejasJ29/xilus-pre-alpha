/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by this test */
// Choosing who leads, reviews and chats, with a pretend Codex and with this Node program as Claude.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { removeFolder } from "../remove-folder.ts";
import { openDatabase, type Database } from "../storage/db.ts";
import type { AgentAdapter } from "./adapter.ts";
import { claudeAdapter } from "./claude-adapter.ts";
import { createCodexAdapter } from "./codex-adapter.ts";
import { fakeCodexArgs, type FakeCodex } from "./codex-test-helpers.ts";
import { createConnections, type RunningConnections } from "./connections.ts";
import { createCrew } from "./crew.ts";
import { KNOWN_TOOLS } from "./known-tools.ts";
import { createAgentRegistry } from "./registry.ts";

const ASTRA = { tool: "codex", model: "gpt-6-astra" };
const models = ["gpt-6-astra", "gpt-5.5"].map((slug) => ({ slug, visibility: "list" }));

let dir: string;
let home: string;
let db: Database;
const open: RunningConnections[] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "connect-crew-"));
  home = join(dir, "codex-home");
  for (const name of ["tmp", "user", "codex-home"]) mkdirSync(join(dir, name));
  writeFileSync(join(home, "auth.json"), "made up");
  db = openDatabase(":memory:");
  for (const name of ["TMPDIR", "TMP", "TEMP"]) vi.stubEnv(name, join(dir, "tmp"));
  for (const name of ["HOME", "USERPROFILE"]) vi.stubEnv(name, join(dir, "user"));
});
afterEach(async () => {
  for (const connections of open.splice(0)) await connections.stopRunning();
  vi.unstubAllEnvs();
  db.close();
  removeFolder(dir);
});

async function setup({ hasClaude = false, off = [] as string[], does = {} as FakeCodex } = {}) {
  const here = (version: string) => ({
    program: process.execPath,
    versionArgs: ["-e", `console.log('${version}')`],
  });
  const claude: AgentAdapter = {
    ...claudeAdapter,
    ...(hasClaude ? here("2.1.0") : { program: "no-such-program-here" }),
  };
  const codex: AgentAdapter = { ...createCodexAdapter({ home }), ...here("codex-cli 0.180.0") };
  const adapters = [claude, codex];
  const registry = createAgentRegistry(adapters, { off });
  const crew = createCrew(db, adapters, registry);
  const known = (id: string) => KNOWN_TOOLS.find((tool) => tool.id === id)!;
  const connections = createConnections(db, registry, adapters, {
    crew,
    tools: [{ ...known("claude"), signIn: undefined }, known("codex")],
    extras: { prefixArgs: fakeCodexArgs({ models, ...does }) },
  });
  open.push(connections);
  await connections.check();
  const tool = (id: string) => connections.view().tools.find((one) => one.id === id)!;
  return { registry, crew, connections, tool, who: () => connections.view().crew! };
}

describe("with only Codex on the computer", () => {
  it("one choice of the Lead is enough for all the work", async () => {
    const { connections, registry, tool, who } = await setup();
    expect(who().lead).toMatchObject({ tool: "claude", isChosen: false });
    expect(tool("codex").leadModels).toEqual(
      models.map(({ slug }) => ({ id: slug, name: slug, isAgreed: false })),
    );

    expect(await connections.setMember("lead", ASTRA)).toMatchObject({
      ok: false,
      reason: expect.stringContaining("needs your OK"),
    });
    expect(who().lead.isChosen).toBe(false);

    expect(await connections.setMember("lead", { ...ASTRA, hasAgreed: true })).toEqual({ ok: true });
    expect(who()).toMatchObject({
      lead: { ...ASTRA, isChosen: true },
      reviewer: { ...ASTRA, isChosen: false },
      chat: { ...ASTRA, isChosen: false },
    });
    expect(registry.availableIds()).toEqual(["codex"]);
    expect(tool("codex").models?.agreed).toBe(ASTRA.model);
  });

  it("chooses nothing when Codex does not show its limits", async () => {
    const { connections, who, registry } = await setup({
      does: { answers: { "thread/start": { model: "x" } } },
    });
    expect(await connections.setMember("lead", { ...ASTRA, hasAgreed: true })).toMatchObject({
      ok: false,
      reason: expect.stringContaining("did not prove its limits"),
    });
    expect(who().lead.isChosen).toBe(false);
    expect(registry.availableIds()).toEqual([]);
  });

  it("another model for the reviewer needs its own yes, and leaves the builder's model alone", async () => {
    const { connections, tool, who } = await setup();
    await connections.setMember("lead", { ...ASTRA, hasAgreed: true });
    const other = { tool: "codex", model: "gpt-5.5" };
    expect(await connections.setMember("reviewer", other)).toMatchObject({ ok: false });
    expect(await connections.setMember("reviewer", { ...other, hasAgreed: true })).toEqual({ ok: true });
    expect(who()).toMatchObject({ lead: ASTRA, reviewer: other, chat: ASTRA });
    expect(tool("codex").models?.agreed).toBe(ASTRA.model);
    expect(tool("codex").leadModels.every(({ isAgreed }) => isAgreed)).toBe(true);

    expect(await connections.setMember("reviewer", null)).toEqual({ ok: true });
    expect(who().reviewer).toMatchObject({ ...ASTRA, isChosen: false });
    expect(await connections.setMember("lead", null)).toMatchObject({ ok: false });
  });

  it("can be switched off while it leads: then the Lead says so", async () => {
    const { connections, crew } = await setup();
    await connections.setMember("lead", { ...ASTRA, hasAgreed: true });
    expect(crew.thinkerFor("lead")!.problem()).toBeNull();
    expect(await connections.setTool("codex", { on: false })).toEqual({ ok: true });
    expect(crew.thinkerFor("lead")!.problem()).toContain("switched off");
  });

  it("Claude cannot be chosen when it is not there", async () => {
    const { connections, who } = await setup();
    const result = await connections.setMember("lead", { tool: "claude", model: "opus" });
    expect(result).toMatchObject({ ok: false, reason: expect.stringContaining("cannot be used now") });
    expect(who().lead.isChosen).toBe(false);
  });
});

describe("with both", () => {
  it("all of Claude's agents may be off only while it does not lead, and one comes back with it", async () => {
    const { connections, registry } = await setup({ hasClaude: true });
    const ids = claudeAdapter.agents.map(({ id }) => id);
    const switchAllOff = () => ids.map((id) => connections.setAgent(id, false).ok);
    expect(switchAllOff()).toEqual([true, true, false]);
    await connections.setMember("lead", { ...ASTRA, hasAgreed: true });
    expect(switchAllOff()).toEqual([true, true, true]);
    expect(registry.availableIds()).toEqual(["codex"]);
    expect(await connections.setMember("lead", { tool: "claude", model: "sonnet" })).toEqual({ ok: true });
    expect(registry.availableIds()).toEqual(["claude-sonnet", "codex"]);
  });

  it("refuses unknown tools and models, and what the setting holds off", async () => {
    const { connections } = await setup({ hasClaude: true, off: ["codex"] });
    const lead = (tool: string, model: string) =>
      connections.setMember("lead", { tool, model, hasAgreed: true });
    expect(await lead("nothing", "x")).toMatchObject({ kind: "not_found" });
    expect(await lead("claude", "gpt-5.5")).toMatchObject({ kind: "refused" });
    expect(await lead("codex", ASTRA.model)).toMatchObject({
      reason: expect.stringContaining("ACR_AGENTS_OFF"),
    });
  });
});
