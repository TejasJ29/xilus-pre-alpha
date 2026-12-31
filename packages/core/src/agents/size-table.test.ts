import { describe, expect, it } from "vitest";
import { pickForSize, strongerThan } from "./size-table.ts";

const claude = ["claude-opus", "claude-sonnet", "claude-haiku"];

describe("who fits a size", () => {
  it("gives small steps to a small one and heavy ones to a strong one", () => {
    expect(pickForSize("small", "claude-opus", claude)).toBe("claude-haiku");
    expect(pickForSize("heavy", "claude-haiku", claude)).toBe("claude-opus");
    expect(pickForSize("normal", "claude-sonnet", claude)).toBe("claude-sonnet");
  });

  it("keeps a choice that fits, such as another company's tool the Lead picked", () => {
    expect(pickForSize("heavy", "codex", [...claude, "codex"])).toBe("codex");
    expect(pickForSize("small", "claude-haiku", [...claude, "opencode"])).toBe("claude-haiku");
  });

  it("only ever takes one that can be used now, and is content with a single one", () => {
    expect(pickForSize("heavy", "claude-haiku", ["claude-sonnet", "claude-haiku"])).toBe("claude-sonnet");
    expect(pickForSize("heavy", "codex", ["codex"])).toBe("codex");
    expect(pickForSize("small", "claude-opus", ["claude-opus"])).toBe("claude-opus");
    expect(pickForSize("small", "scribe", ["scribe"])).toBe("scribe");
  });
});

describe("who is stronger", () => {
  it("goes one step up, and then has nobody", () => {
    expect(strongerThan("claude-haiku", "small", claude)).toBe("claude-sonnet");
    expect(strongerThan("claude-sonnet", "normal", claude)).toBe("claude-opus");
    expect(strongerThan("claude-opus", "heavy", claude)).toBeNull();
    expect(strongerThan("claude-haiku", "small", ["claude-haiku"])).toBeNull();
  });

  it("takes one as strong only when the agent cannot be used at all", () => {
    const usable = ["codex", "claude-sonnet"];
    expect(strongerThan("claude-opus", "heavy", usable)).toBeNull();
    expect(strongerThan("claude-opus", "heavy", usable, { isUnusable: true })).toBe("codex");
    expect(strongerThan("opencode", "small", ["claude-haiku"], { isUnusable: true })).toBe("claude-haiku");
  });
});
