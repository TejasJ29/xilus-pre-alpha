import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { addSettings, cleanEnv, startProgram, type ToolSettings } from "./claude.ts";

const ownDir = resolve("own");
const settings = (values: Record<string, string>, toolId = "scribble"): ToolSettings => ({
  toolId,
  ownDir,
  values,
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("addSettings", () => {
  it("adds the tool's own variables and keeps the rest", () => {
    const cleaned = cleanEnv({ PATH: "/bin", GH_TOKEN: "x" });
    expect(addSettings(cleaned, settings({ SCRIBBLE_MODE: "safe" }))).toEqual({
      PATH: "/bin",
      NoDefaultCurrentDirectoryInExePath: "1",
      SCRIBBLE_MODE: "safe",
    });
  });

  it("points the settings folder of the user at the app's own, whatever its case", () => {
    const own = join(ownDir, "config");
    const env = addSettings({ Xdg_Config_Home: "/home/user/.config" }, settings({ XDG_CONFIG_HOME: own }));
    expect(env).toEqual({ XDG_CONFIG_HOME: own });
  });

  it.each([
    ["PATH", "x"],
    ["Path", "x"],
    ["HOME", "x"],
    ["GH_TOKEN", "x"],
    ["NODE_OPTIONS", "x"],
    ["LD_PRELOAD", "x"],
    ["HTTPS_PROXY", "x"],
    ["XDG_DATA_HOME", join(ownDir, "data")],
    ["OTHER_MODE", "x"],
    ["SCRIBBLE", "x"],
    ["scribble_mode", "x"],
    ["SCRIBBLE_A=B", "x"],
    ["SCRIBBLE_MODE", "a\0b"],
    ["SCRIBBLE_MODE", undefined as unknown as string],
    ["XDG_CONFIG_HOME", resolve("elsewhere")],
    ["XDG_CONFIG_HOME", join(ownDir, "..", "elsewhere")],
    ["XDG_CONFIG_HOME", ownDir],
    ["XDG_CONFIG_HOME", "own/config"],
  ])("refuses %s = %j, and everything that came with it", (name, value) => {
    const values = { SCRIBBLE_OK: "x", [name]: value };
    expect(() => addSettings({}, settings(values))).toThrow("the adapter may not set this variable");
  });

  it.each(["node", "git", "claude", "anthropic", "aws", "npm", "bun", "ld", "xdg", ""])(
    "a tool called %j gets no variables of others",
    (toolId) => {
      const name = `${toolId.toUpperCase()}_OPTIONS`;
      expect(() => addSettings({}, settings({ [name]: "x" }, toolId))).toThrow("may not set");
    },
  );
});

describe("startProgram", () => {
  const show =
    "console.log(JSON.stringify({ names: Object.keys(process.env), mode: process.env.SCRIBBLE_MODE }))";
  async function envOf(given?: ToolSettings) {
    const seen: Record<string, unknown>[] = [];
    const spec = { cwd: ".", launch: () => ({ args: ["-e", show] }), settings: given };
    const { done } = startProgram(spec, process.execPath, { onEvent: (event) => seen.push(event) });
    expect((await done).code).toBe(0);
    return seen[0]!;
  }

  it("adds settings to the cleaned environment only when there are some", async () => {
    vi.stubEnv("GH_TOKEN", "not-real");
    vi.stubEnv("SCRIBBLE_MODE", "loose"); // the user's own: never passed on
    const without = await envOf();
    expect(without.mode).toBeUndefined();
    const added = await envOf(settings({ SCRIBBLE_MODE: "safe" }));
    expect(added.mode).toBe("safe");
    for (const { names } of [without, added]) expect(names).not.toContain("GH_TOKEN");
  });

  it("does not start with a variable that is not allowed, and does not name it", () => {
    const spec = { cwd: ".", launch: () => ({ args: [] }), settings: settings({ GH_TOKEN: "hunter2" }) };
    expect(() => startProgram(spec, process.execPath)).toThrow(/^could not start [\w.]+: unknown error$/);
  });

  it("tells whether a line was not JSON", async () => {
    const start = (text: string) =>
      startProgram(
        { cwd: ".", launch: () => ({ args: ["-e", `console.log(${JSON.stringify(text)})`] }) },
        process.execPath,
      );
    const good = start('{"a":1}');
    await good.done;
    expect(good.printedOther()).toBe(false);
    const other = start("hello");
    await other.done;
    expect(other.printedOther()).toBe(true);
  });
});
