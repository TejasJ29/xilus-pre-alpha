/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by this test */
// Looking at Codex and switching it on, with the pretend one (fixtures/fake-codex.mjs) and the real adapter.
// What every tool that needs a yes has in common is in connections-tool.test.ts.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { removeFolder } from "../remove-folder.ts";
import { openDatabase, type Database } from "../storage/db.ts";
import { createCodexAdapter } from "./codex-adapter.ts";
import { fakeCodexArgs, type FakeCodex } from "./codex-test-helpers.ts";
import { createConnections, signInCommand, type RunningConnections } from "./connections.ts";
import { KNOWN_TOOLS } from "./known-tools.ts";
import { createAgentRegistry } from "./registry.ts";

const YES = { on: true, model: "gpt-5.5", hasAgreed: true } as const;

let dir: string;
let home: string;
let db: Database;
let recordFile: string;
const open: RunningConnections[] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "connect-codex-"));
  home = join(dir, "codex-home");
  for (const name of ["tmp", "user", "codex-home"]) mkdirSync(join(dir, name));
  recordFile = join(dir, "record.jsonl");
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

const signIn = () => writeFileSync(join(home, "auth.json"), "SECRET-LOGIN");
async function setup(does: FakeCodex = {}) {
  const versionArgs = ["-e", "console.log('codex-cli 0.180.0')"];
  const adapter = { ...createCodexAdapter({ home }), program: process.execPath, versionArgs };
  const registry = createAgentRegistry([adapter]);
  const connections = createConnections(db, registry, [adapter], {
    tools: KNOWN_TOOLS.filter(({ id }) => id === "codex"),
    extras: { prefixArgs: fakeCodexArgs({ recordFile, ...does }) },
  });
  open.push(connections);
  await connections.check();
  return {
    registry,
    connections,
    view: () => connections.view().tools[0]!,
    isOn: () => registry.availableIds().includes("codex"),
  };
}
const records = () =>
  existsSync(recordFile)
    ? readFileSync(recordFile, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { step: string; cwd: string; own: Record<string, string> })
    : [];

describe("Codex on the page of the AI tools", () => {
  it("asks for a sign-in in the app's own folder, and cannot be switched on without it", async () => {
    // The sign-in the user has for their own work does not count, and is not looked at.
    mkdirSync(join(dir, "user", ".codex"));
    writeFileSync(join(dir, "user", ".codex", "auth.json"), "{}");
    const { view, connections, isOn } = await setup();
    expect(view()).toMatchObject({
      ...{
        state: "off",
        isSupported: true,
        isInstalled: true,
        isSignedIn: false,
        on: false,
        version: "0.180.0",
      },
      signInCommand: expect.stringContaining(home),
    });
    expect(await connections.setTool("codex", YES)).toMatchObject({
      ok: false,
      reason: "Codex cannot be used now: you are not signed in to it",
    });
    expect(isOn()).toBe(false);
    for (const { own } of records()) expect(own.CODEX_HOME).toBe(home);
  });

  it("is switched on with a sign-in, a model, a yes and a proof, and never got a task for that", async () => {
    signIn();
    const { view, connections, isOn, registry } = await setup();
    expect(view()).toMatchObject({ state: "off", isSignedIn: true, signInCommand: null, on: false });
    expect(view().models).toMatchObject({ offers: [{ id: "gpt-5.5", company: "OpenAI", price: null }] });
    expect(await connections.setTool("codex", { on: true, model: "gpt-5.5" })).toMatchObject({ ok: false });
    expect(await connections.setTool("codex", { ...YES, model: "gpt-9" })).toMatchObject({ ok: false });
    expect(isOn()).toBe(false);
    expect(await connections.setTool("codex", YES)).toEqual({ ok: true });
    expect(registry.find("codex")).toMatchObject({ ok: true, agent: { model: "gpt-5.5" } });
    expect(view()).toMatchObject({ state: "ready", on: true });
    expect(records().map(({ step }) => step)).toEqual(["login", "models", "proof"]);
    expect(JSON.stringify(connections.view())).not.toContain("SECRET-LOGIN");
    expect(readdirSync(join(dir, "tmp"))).toEqual([]);
    expect(readdirSync(home)).toEqual(["auth.json"]);
  });

  it("stays off when it does not show its limits", async () => {
    signIn();
    const { connections, isOn } = await setup({
      answers: { "thread/start": { isolatedDynamicTools: null } },
    });
    expect(await connections.setTool("codex", YES)).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/did not prove its limits: this version of Codex cannot work/),
    });
    expect(isOn()).toBe(false);
  });

  it("says when it cannot tell whether the user is signed in", async () => {
    const { view } = await setup({ login: "Error checking login status: SECRET\n" });
    expect(view()).toMatchObject({
      isSignedIn: null,
      why: "Whether you are signed in could not be checked.",
    });
    expect(view().signInCommand).toContain("codex login");
    expect(JSON.stringify(view())).not.toContain("SECRET");
  });
});

describe("the sign-in command", () => {
  it("puts the folder in quotes that hold, and leaves nothing behind in the window", () => {
    const folder = (path: string) => ({ variable: "CODEX_HOME", path });
    expect(signInCommand("codex login", folder("D:\\it's ’ $x\\h"), true)).toBe(
      "$env:CODEX_HOME = 'D:\\it''s ’’ $x\\h'; codex login; Remove-Item Env:CODEX_HOME",
    );
    expect(signInCommand("codex login", folder("/it's $x/h"), false)).toBe(
      "CODEX_HOME='/it'\\''s $x/h' codex login",
    );
    expect(signInCommand("claude auth login", undefined, true)).toBe("claude auth login");
  });
});
