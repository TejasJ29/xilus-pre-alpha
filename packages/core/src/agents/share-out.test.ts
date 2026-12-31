import { describe, expect, it } from "vitest";
import { shareOut } from "./share-out.ts";
import type { Size } from "./size-table.ts";

const CLAUDE = ["claude-opus", "claude-sonnet", "claude-haiku"].map((id) => ({ id, tool: "claude" }));
const CODEX = { id: "codex", tool: "codex" };
const OPENCODE = { id: "opencode", tool: "opencode" };
const step = (
  id: string,
  { on = [] as string[], by = "claude-sonnet", size = "normal" as Size | undefined } = {},
) => ({
  ...{ id, dependencies: on, assigned_agent: by },
  ...(size === undefined ? {} : { size }),
});
const shared = (...args: Parameters<typeof shareOut>) => Object.fromEntries(shareOut(...args));

describe("sharing the steps out between the companies", () => {
  it("gives an idle tool a step that fits it and runs beside others", () => {
    expect(shared([step("t1"), step("t2"), step("t3")], [...CLAUDE, CODEX])).toEqual({ t3: "codex" });
  });

  it("keeps every tool busy when there are three", () => {
    const steps = [step("t1"), step("t2"), step("t3", { by: "claude-haiku", size: "small" })];
    expect(shared(steps, [...CLAUDE, CODEX, OPENCODE])).toEqual({ t2: "codex", t3: "opencode" });
  });

  it("changes nothing where steps wait for each other, also through another one", () => {
    const steps = [step("t1"), step("t2", { on: ["t1"] }), step("t3", { on: ["t2"] })];
    expect(shared(steps, [...CLAUDE, CODEX])).toEqual({});
  });

  it("leaves what the Lead has shared out already", () => {
    const steps = [step("t1"), step("t2", { by: "codex" }), step("t3")];
    expect(shared(steps, [...CLAUDE, CODEX])).toEqual({});
  });

  it("never picks a tool that does not fit the size, nor one that is not there", () => {
    expect(shared([step("t1"), step("t2")], [...CLAUDE, OPENCODE])).toEqual({});
    expect(shared([step("t1"), step("t2")], CLAUDE)).toEqual({});
  });

  it("leaves steps without a size, and a single step", () => {
    const plain = { ...step("t1"), size: undefined };
    const steps = [plain, { ...plain, id: "t2" }].map(({ size, ...rest }) => (void size, rest));
    expect(shared(steps, [...CLAUDE, CODEX])).toEqual({});
    expect(shared([step("t1")], [...CLAUDE, CODEX])).toEqual({});
  });
});
