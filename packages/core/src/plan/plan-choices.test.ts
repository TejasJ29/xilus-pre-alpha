import { describe, expect, test } from "vitest";
import { claudeAdapter } from "../agents/claude-adapter.ts";
import { madeUpAdapter, readyRegistry } from "../agents/test-helpers.ts";
import { planChoices } from "./plan-choices.ts";

const webDev = { template: "web-dev", team: null };

describe("what the user sees about a plan before it starts", () => {
  test("the agents that can be used, each with its model and what it is good for", async () => {
    const { agents, unavailable } = planChoices(webDev, await readyRegistry());
    expect(agents.map(({ id, tool, model }) => [id, tool, model])).toEqual([
      ["claude-opus", "Claude Code", "opus"],
      ["claude-sonnet", "Claude Code", "sonnet"],
      ["claude-haiku", "Claude Code", "haiku"],
    ]);
    expect(agents[1]).toMatchObject({ bestFor: "normal building", preferredFor: [] });
    // From the who-gets-what table: the backup for documentation is this one agent only.
    expect(agents[2]?.preferredFor).toEqual(["README files, guides and comments"]);
    expect(unavailable).toEqual([]);
  });

  test("one that cannot be used now is no choice, and it says why", async () => {
    const registry = await readyRegistry([claudeAdapter, madeUpAdapter()], { off: ["claude-opus"] });
    const { agents, unavailable } = planChoices(webDev, registry);
    expect(agents.map(({ id }) => id)).toEqual(registry.availableIds());
    expect(unavailable).toEqual([{ id: "claude-opus", name: "Claude Opus", reason: "it is switched off" }]);
  });

  test("the roles of this plan's own team, with the names of their skills", async () => {
    const team = {
      removedRoles: ["backend"],
      addedRoles: [{ name: "Text writer", description: "Writes friendly texts." }],
    };
    const { roles, maxSkills } = planChoices({ template: "web-dev", team }, await readyRegistry());
    expect(roles.map(({ id, name, isAdded }) => [id, name, isAdded])).toEqual([
      ["frontend", "Frontend builder", false],
      ["added-1", "Text writer", true],
    ]);
    expect(roles[0]?.skills).toHaveLength(8);
    expect(roles[1]?.skills.length).toBeGreaterThan(8);
    expect(maxSkills).toBe(3);
    expect(roles.map(({ usualFiles }) => usualFiles)).toEqual([
      ["src/web/**", "public/**", "tests/web/**"],
      [],
    ]);
  });

  test("the general builder has no skills", async () => {
    const { roles } = planChoices({ template: null, team: null }, await readyRegistry());
    expect(roles).toMatchObject([{ id: "builder", skills: [] }]);
  });

  test("who only reads", async () => {
    const { readers, minutes } = planChoices(webDev, await readyRegistry());
    expect(readers).toEqual({ lead: "Claude Sonnet", reviewer: "Claude Sonnet" });
    expect(minutes).toBe(30);
  });
});
