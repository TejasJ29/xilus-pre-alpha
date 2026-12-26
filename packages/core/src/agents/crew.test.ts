// Who leads, reviews and chats: what is chosen, what follows from it, and what a restart remembers.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Job } from "../runner/run-reader.ts";
import { openDatabase, type Database } from "../storage/db.ts";
import { listEvents, saveEvent } from "../storage/events.ts";
import { claudeAdapter } from "./claude-adapter.ts";
import { createCodexAdapter } from "./codex-adapter.ts";
import { createCrew } from "./crew.ts";
import { createOpencodeAdapter } from "./opencode-adapter.ts";
import { createAgentRegistry } from "./registry.ts";

const adapters = [claudeAdapter, createOpencodeAdapter(), createCodexAdapter({ home: "/nowhere" })];
const CODEX = { tool: "codex", model: "gpt-5.5" };
const JOBS: Job[] = ["lead", "reviewer", "chat", "helper"];

let db: Database;
beforeEach(() => (db = openDatabase(":memory:")));
afterEach(() => db.close());

function setup(off?: string[]) {
  const registry = createAgentRegistry(adapters, { off });
  const crew = createCrew(db, adapters, registry);
  // What each job runs with; null: Claude with its usual model.
  const models = () =>
    JOBS.map((job) => {
      const thinker = crew.thinkerFor(job);
      return thinker === null ? null : `${thinker.adapter.id} ${thinker.model}`;
    });
  return { registry, crew, models };
}

describe("createCrew", () => {
  it("is Claude, as before, until the user chooses", () => {
    const { crew, models } = setup();
    expect(models()).toEqual([null, null, null, null]);
    expect(crew.view()).toEqual({
      lead: { tool: "claude", model: "opus", name: "Claude Opus", isChosen: false },
      reviewer: { tool: "claude", model: "sonnet", name: "Claude Sonnet", isChosen: false },
      chat: { tool: "claude", model: "sonnet", name: "Claude Sonnet", isChosen: false },
    });
    expect(crew.uses("claude")).toEqual(["lead", "reviewer", "chat"]);
    expect(crew.uses("codex")).toEqual([]);
  });

  it("gives every job to Codex when it leads, so that nothing needs Claude", () => {
    const { crew, models } = setup();
    crew.set("lead", CODEX);
    expect(models()).toEqual(Array(4).fill("codex gpt-5.5"));
    expect(crew.view()).toMatchObject({
      lead: { ...CODEX, name: "Codex (gpt-5.5)", isChosen: true },
      reviewer: { ...CODEX, isChosen: false },
      chat: { ...CODEX, isChosen: false },
    });
    expect(crew.uses("claude")).toEqual([]);
  });

  it("leaves the smaller jobs with the smaller models when one of Claude's leads", () => {
    const { crew, models } = setup();
    crew.set("lead", { tool: "claude", model: "opus" });
    expect(models()).toEqual(["claude opus", null, null, null]);
    expect(crew.view().reviewer).toMatchObject({ model: "sonnet", isChosen: false });
  });

  it("lets a choice of its own win over the Lead, until it is taken back", () => {
    const { crew, models } = setup();
    crew.set("lead", CODEX);
    crew.set("reviewer", { tool: "claude", model: "haiku" });
    expect(models()).toEqual(["codex gpt-5.5", "claude haiku", "codex gpt-5.5", "codex gpt-5.5"]);
    crew.set("reviewer", null);
    expect(models()).toEqual(Array(4).fill("codex gpt-5.5"));
    expect(crew.view().reviewer.isChosen).toBe(false);
  });

  it("remembers the newest choices after a restart, and what the user agreed to", () => {
    const { crew } = setup();
    crew.set("lead", { tool: "claude", model: "sonnet" });
    crew.set("lead", CODEX);
    crew.set("chat", { tool: "claude", model: "opus" });
    crew.set("chat", null);
    const again = setup();
    expect(again.crew.view()).toEqual(crew.view());
    expect(again.models()).toEqual(Array(4).fill("codex gpt-5.5"));
    expect(again.crew.hasYes("codex", "gpt-5.5")).toBe(true);
    expect(again.crew.hasYes("codex", "another")).toBe(false);
  });

  it("does not take who cannot do it, and saves nothing then", () => {
    const { crew } = setup();
    for (const member of [
      { tool: "opencode", model: "maker/model" }, // builds, but cannot lead
      { tool: "nobody", model: "opus" },
      { tool: "claude", model: "gpt-5.5" },
      { tool: "codex", model: "--bad" },
    ]) {
      expect(() => crew.set("lead", member), member.tool).toThrow("cannot do that");
    }
    expect(listEvents(db)).toEqual([]);
  });

  it("ignores what it does not know in the log", () => {
    const save = (payload: Record<string, unknown>) => saveEvent(db, { type: "crew_chosen", payload });
    save({ role: "lead", ...CODEX });
    save({ role: "lead", tool: "newer-tool", model: "x" }); // chosen in a newer version of the app
    save({ role: "cook", ...CODEX });
    save({ role: "chat", tool: "claude", model: "gone" });
    save({ role: "reviewer" });
    const { crew, models } = setup();
    expect(models()).toEqual([null, null, null, null]);
    expect(crew.view().lead.isChosen).toBe(false);
  });

  it("does not work with a Codex that is switched off or held off, whoever leads", () => {
    const { crew, registry } = setup();
    crew.set("lead", CODEX);
    const problem = () => crew.thinkerFor("reviewer")!.problem();
    expect(problem()).toBeNull();
    registry.setSwitch("codex", false);
    expect(problem()).toBe("Codex is switched off, so nothing is sent to its company");
    registry.setSwitch("codex", true);
    expect(problem()).toBeNull();
    expect(setup(["codex"]).crew.thinkerFor("lead")!.problem()).toMatch(/switched off/);
  });

  it("asks no switch of Claude: those are about who builds", () => {
    const { crew, registry } = setup();
    crew.set("lead", { tool: "claude", model: "opus" });
    registry.setSwitch("claude", false);
    expect(crew.thinkerFor("lead")!.problem()).toBeNull();
  });
});
