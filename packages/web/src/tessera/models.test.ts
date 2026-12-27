import { describe, expect, test } from "vitest";
import { chatItems, withPending } from "./chat.ts";
import type { ConnectorsView, Tool } from "./connectors.ts";
import { modelGroups, modelLabel, searchGroups, sizeText } from "./models.ts";

const tool = (change: Partial<Tool>): Tool => ({
  ...{ id: "claude", name: "Claude Code", maker: "Anthropic", state: "ready", isSupported: true },
  ...{
    isInstalled: true,
    isSignedIn: true,
    on: null,
    isHeldOff: false,
    version: null,
    why: null,
    note: null,
  },
  ...{ installCommand: null, installUrl: null, signInCommand: null, agents: [], models: null },
  leadModels: [{ id: "opus", name: "Claude Opus", isAgreed: true }],
  ...change,
});
const CODEX = tool({
  ...{ id: "codex", name: "Codex", maker: "OpenAI", on: true },
  leadModels: [{ id: "gpt-x", name: "GPT X", isAgreed: false }],
});
const OPENCODE = tool({ id: "opencode", name: "OpenCode", state: "not_found", on: false, leadModels: [] });
const member = { tool: "claude", model: "opus", name: "Claude Opus", isChosen: true };
const view = (...tools: Tool[]): ConnectorsView => ({
  ...{ checkedAt: null, isChecking: false, isWindows: false, tools },
  crew: { lead: member, reviewer: member, chat: { ...member, tool: "codex", model: "gpt-x", name: "GPT X" } },
});

describe("the menu of models", () => {
  test("groups by company, marks the one in use, and says who asks first", () => {
    const groups = modelGroups(view(tool({}), CODEX, OPENCODE), "lead");
    expect(groups.map(({ title }) => title)).toEqual(["Claude", "OpenAI (Codex)", "OpenCode"]);
    expect(groups[0]!.rows).toMatchObject([{ model: "opus", isNow: true, asksFirst: false }]);
    expect(groups[1]!.rows).toMatchObject([{ model: "gpt-x", isNow: false, asksFirst: true }]);
    expect(modelGroups(view(CODEX), "chat")[0]!.rows[0]!.isNow).toBe(true);
  });

  test("says why there is nothing to choose", () => {
    const [group] = modelGroups(view(OPENCODE), "lead");
    expect(group).toMatchObject({ rows: [], problem: "OpenCode is not on this computer" });
    expect(modelGroups(view(tool({ isSupported: false })), "lead")).toEqual([]);
    expect(modelGroups({ tools: [CODEX], crew: null }, "lead")).toEqual([]);
  });

  test("finds by name or id", () => {
    const groups = modelGroups(view(tool({}), CODEX, OPENCODE), "lead");
    expect(searchGroups(groups, " GPT x ").map(({ id }) => id)).toEqual(["codex"]);
    expect(searchGroups(groups, "nothing")).toEqual([]);
    expect(searchGroups(groups, "")).toEqual(groups);
  });

  test("puts who answers on the button, and that it cannot now", () => {
    expect(modelLabel(null, "lead")).toEqual({ text: "Model", problem: null });
    expect(modelLabel(view(tool({})), "lead")).toEqual({ text: "Claude Opus", problem: null });
    expect(modelLabel(view(tool({ state: "not_found" })), "lead").problem).toMatch(/not on this computer/);
  });
});

test("a size in words", () => {
  expect([10, 2048, 3 * 1024 * 1024].map(sizeText)).toEqual(["10 B", "2 KB", "3.0 MB"]);
});

test("a message on its way stands where it will be", () => {
  const chat = { id: "c", state: "ready", turns: [] } as unknown as Parameters<typeof chatItems>[0];
  const items = withPending(chatItems(chat, []), 0, { text: "hi", files: [] });
  expect(items).toEqual([
    { kind: "user", key: "0-user", text: "hi", files: [] },
    { kind: "answering", key: "0-answering" },
  ]);
  expect(withPending([], 0, null)).toEqual([]);
});
