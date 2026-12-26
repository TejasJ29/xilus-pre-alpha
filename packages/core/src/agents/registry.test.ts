/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by this test */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { checkInstalled } from "./check-installed.ts";
import { claudeAdapter } from "./claude-adapter.ts";
import { createAgentRegistry } from "./registry.ts";
import { chooseAgents } from "./routing.ts";
import { ROUTING_TABLE } from "./routing-table.ts";
import { CLAUDE_IDS, madeUpAdapter, ofAnotherCompany, readyRegistry } from "./test-helpers.ts";

const both = [claudeAdapter, madeUpAdapter()];

describe("agent registry", () => {
  it("offers nothing until the check is done, then only what is installed", async () => {
    const check = vi.fn(async ({ id }: { id: string }) => (id === "claude" ? null : "it is not installed"));
    const registry = createAgentRegistry(both, { check });
    expect(registry.availableIds()).toEqual([]);
    expect(registry.find("claude-opus")).toEqual({
      ok: false,
      reason: "the agent claude-opus cannot be used: it is not checked yet",
    });

    await registry.checkAll();
    expect(registry.availableIds()).toEqual(CLAUDE_IDS);
    expect(registry.offer().agents.map((a) => a.id)).toEqual(CLAUDE_IDS);
    expect(registry.find("claude-opus")).toMatchObject({ ok: true, agent: { model: "opus" } });
    expect(registry.find("scribe")).toEqual({
      ok: false,
      reason: "the agent scribe cannot be used: it is not installed",
    });
    expect(registry.list().at(-1)).toEqual({
      id: "scribe",
      name: "Scribe",
      available: false,
      reason: "it is not installed",
    });
    await registry.checkAll();
    expect(check).toHaveBeenCalledTimes(2); // once per tool, however often it is asked
  });

  it("switches off one agent or a whole tool, which is then not even started", async () => {
    const check = vi.fn(async () => null);
    const registry = await readyRegistry(both, { off: ["claude-opus", "scribble"], check });
    expect(registry.availableIds()).toEqual(["claude-sonnet", "claude-haiku"]);
    expect(registry.list().filter((a) => a.reason === "it is switched off")).toHaveLength(2);
    expect(check).toHaveBeenCalledTimes(1);
  });

  it("switches at once, but never against the setting", async () => {
    const registry = await readyRegistry(both, { off: ["claude-opus"] });
    registry.setSwitch("claude-haiku", false);
    expect(registry.availableIds()).toEqual(["claude-sonnet", "scribe"]);
    expect(registry.find("claude-haiku")).toEqual({
      ok: false,
      reason: "the agent claude-haiku cannot be used: it is switched off",
    });
    registry.setSwitch("claude-haiku", true);
    registry.setSwitch("claude-opus", true);
    expect(registry.availableIds()).toEqual(["claude-sonnet", "claude-haiku", "scribe"]);
    expect(registry.switchOf("claude-opus")).toEqual({ chosenOn: true, heldOff: true });
    expect(registry.switchOf("nobody")).toBeNull();
  });

  it("switches a whole tool and keeps what was chosen for its agents", async () => {
    const registry = await readyRegistry(both);
    registry.setSwitch("claude-opus", false);
    registry.setSwitch("claude", false);
    expect(registry.availableIds()).toEqual(["scribe"]);
    expect(registry.switchOf("claude")).toEqual({ chosenOn: false, heldOff: false });
    expect(registry.switchOf("claude-haiku")).toMatchObject({ chosenOn: false });
    registry.setSwitch("claude", true);
    expect(registry.availableIds()).toEqual(["claude-sonnet", "claude-haiku", "scribe"]);
  });

  it("a task that has begun keeps its agent, but not against the setting or a missing tool", async () => {
    const registry = await readyRegistry(both, { off: ["claude-opus"] });
    registry.setSwitch("claude-haiku", false);
    const find = (id: string) => registry.find(id, { isUnderWay: true }).ok;
    expect([find("claude-haiku"), find("claude-opus")]).toEqual([true, false]);
    await registry.recheck(async () => "it is not installed");
    expect(find("claude-haiku")).toBe(false);
  });

  it("a tool of another company gets nothing more once it is off, also for a task that has begun", async () => {
    const registry = await readyRegistry([ofAnotherCompany(claudeAdapter)]);
    registry.setSwitch("claude", false);
    expect(registry.find("claude-haiku", { isUnderWay: true })).toEqual({
      ok: false,
      reason:
        "the agent claude-haiku cannot be used: it is switched off, so no more code is sent to its company; give the step to another agent, or switch it on again first",
    });
    registry.setSwitch("claude", true);
    expect(registry.find("claude-haiku", { isUnderWay: true }).ok).toBe(true);
  });

  it("looks again: the last answer counts until the new one is there", async () => {
    let answer: (problem: string | null) => void = () => {};
    const check = vi.fn(() => new Promise<string | null>((resolve) => (answer = resolve)));
    const registry = createAgentRegistry([claudeAdapter], { check });
    const first = registry.checkAll();
    answer(null);
    await first;
    expect(registry.availableIds()).toEqual(CLAUDE_IDS);

    const again = registry.recheck();
    expect(registry.recheck()).toBe(again);
    expect(registry.find("claude-opus")).toMatchObject({ ok: true });
    answer("it is not installed");
    await again;
    expect(registry.availableIds()).toEqual([]);
    expect(check).toHaveBeenCalledTimes(2);
  });

  it("refuses a misspelled switch, bad ids and an id used twice", () => {
    expect(() => createAgentRegistry(both, { off: ["claud"] })).toThrow(/unknown agent "claud"; choose from/);
    expect(() => createAgentRegistry([claudeAdapter, claudeAdapter])).toThrow(/used twice/);
    expect(() => createAgentRegistry([{ ...madeUpAdapter(), id: "--evil" }])).toThrow(/not a valid agent id/);
  });

  it("a check that fails itself makes the tool unavailable", async () => {
    const registry = await readyRegistry(both, { check: () => Promise.reject(new Error("/secret/path")) });
    expect(registry.availableIds()).toEqual([]);
    expect(JSON.stringify(registry.list())).not.toContain("secret");
  });
});

describe("routing table", () => {
  const claude = CLAUDE_IDS.map((id) => ({ id, adapterId: "claude" }));
  const choose = (available: { id: string; adapterId: string }[]) =>
    Object.fromEntries(
      chooseAgents(ROUTING_TABLE, available).map((c) => [c.work, [c.agentIds, c.isFirstChoice]]),
    );

  it("follows SPEC 14a and has no GitHub work", () => {
    expect(ROUTING_TABLE.map((r) => [r.work, r.firstChoice, r.backup])).toEqual([
      ["ui-design", "codex", "claude"],
      ["coding", "claude", "codex"],
      ["documentation", "opencode", "claude-haiku"],
    ]);
  });

  it("takes the first choice when it is there, else the backup, else nobody", () => {
    expect(choose(claude)).toEqual({
      "ui-design": [CLAUDE_IDS, false],
      coding: [CLAUDE_IDS, true],
      documentation: [["claude-haiku"], false],
    });
    const other = [
      { id: "codex-a", adapterId: "codex" },
      { id: "opencode", adapterId: "opencode" },
    ];
    expect(choose(other)).toEqual({
      "ui-design": [["codex-a"], true],
      coding: [["codex-a"], false],
      documentation: [["opencode"], true],
    });
    expect(choose([])).toMatchObject({ coding: [[], false] });
  });
});

describe("checkInstalled", () => {
  const node = (script: string) => ({ program: process.execPath, versionArgs: ["-e", script] });

  it("is null for a tool that answers", async () => {
    expect(await checkInstalled(madeUpAdapter())).toBeNull();
  });

  it("gives a short reason without paths or output for one that does not", async () => {
    expect(await checkInstalled({ program: "no-such-program-xyz", versionArgs: [] })).toBe(
      "it is not installed",
    );
    const noAnswer = "it did not answer the version check";
    expect(await checkInstalled(node("console.error('/home/me'); process.exit(4)"))).toBe(noAnswer);
    const gone = process.platform === "win32" ? "C:\\no\\such.exe" : "/no/such/program";
    expect(await checkInstalled({ program: gone, versionArgs: [] })).toBe("it is not installed");
  });

  it("gives up after the time limit and ends the program", async () => {
    const dir = mkdtempSync(join(tmpdir(), "check-installed-"));
    const pidFile = join(dir, "pid");
    const script = `require("fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000)`;
    const began = Date.now();
    expect(await checkInstalled(node(script), 1500)).toMatch(/did not answer/);
    expect(Date.now() - began).toBeLessThan(8000);
    const pid = Number(readFileSync(pidFile, "utf8"));
    expect(pid).toBeGreaterThan(0);
    const alive = () => {
      try {
        return process.kill(pid, 0); // signal 0 only asks whether it exists
      } catch {
        return false;
      }
    };
    await expect.poll(alive, { timeout: 8000 }).toBe(false);
    rmSync(dir, { recursive: true, force: true });
  }, 20_000);
});
