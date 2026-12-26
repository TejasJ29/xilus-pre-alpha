import { describe, expect, test } from "vitest";
import { changeText, giveBody, giveFirst, giveView, stopFirst } from "./give-step.ts";
import type { PlanChoices } from "./plan-facts.ts";
import type { LiveTask } from "./runs.ts";

const task = (change: Partial<LiveTask> = {}): LiveTask => ({
  ...{ id: "a", goal: "g", role: "backend", assignedAgent: "claude-haiku", status: "todo" },
  ...{ dependencies: [], waitingFor: [], blockedReason: null, paused: null, review: null },
  ...{ failedReviews: 0, submittedCommit: null, checkFiles: [] },
  ...change,
});
const agent = (id: string, name: string, tool: string, model: string) => ({
  ...{ id, name, tool, model, bestFor: "small steps", preferredFor: [] },
});
const choices: PlanChoices = {
  agents: [
    agent("claude-haiku", "Claude Haiku", "Claude Code", "haiku"),
    agent("claude-sonnet", "Claude Sonnet", "Claude Code", "sonnet"),
    agent("opencode", "OpenCode", "OpenCode", "acme/big"),
  ],
  unavailable: [{ id: "claude-opus", name: "Claude Opus", reason: "it is switched off" }],
  ...{ roles: [], maxSkills: 3, minutes: 30, readers: { lead: "Claude Sonnet", reviewer: "Claude Sonnet" } },
};

describe("giving a step to another agent", () => {
  test("only agents that can be used now, and not the one it has", () => {
    const { options, button } = giveView(task(), choices, null);
    expect(options.map(({ id }) => id)).toEqual(["claude-sonnet", "opencode"]);
    expect(button).toBeNull();
    // One that is gone meanwhile cannot be sent.
    expect(giveView(task(), choices, "claude-opus").button).toBeNull();
    expect(giveView(task(), choices, "claude-haiku").button).toBeNull();
    const none = { ...choices, agents: choices.agents.slice(0, 1) };
    expect(giveView(task(), none, null).options).toEqual([]);
  });

  test("another company is named before the change", () => {
    expect(giveView(task(), choices, "opencode")).toMatchObject({
      button: "Give it to OpenCode",
      company: expect.stringMatching(/^Your code goes to another company: OpenCode sends .*"acme"/) as string,
    });
    expect(giveView(task(), choices, "claude-sonnet").company).toBeNull();
    const text = giveView(task(), choices, null).options.at(1)?.text;
    expect(text).toMatch(/Your project's code goes to another company/);
  });

  test("what happens to work that exists", () => {
    expect(giveView(task(), choices, null).happens).toMatch(/has not begun, so no work is lost/);
    const again = giveView(task({ status: "blocked" }), choices, null).happens;
    expect(again).toMatch(/starts from the beginning, in a folder of its own.* every check is done anew/);
    const done = task({ status: "review", review: "waiting_for_approval" });
    expect(giveView(done, choices, null).happens).toMatch(/finished work is kept, but not used/);
  });

  test("why its agent cannot go on", () => {
    const agentProblem = "the agent claude-haiku cannot be used: it is switched off";
    expect(giveView(task({ agentProblem }), choices, null).why).toBe(
      "The agent claude-haiku cannot be used: it is switched off.",
    );
    expect(giveView(task(), choices, null).why).toBeNull();
  });

  test.each([
    ["claimed", null],
    ["working", null],
    ["review", "checking"],
    ["review", "reviewing"],
    ["review", "lead_deciding"],
  ])("%s %s: it has to be stopped first", (status, review) => {
    expect(giveFirst(task({ status, review }))).toMatch(/Stop it first/);
    expect(stopFirst(task({ status, review }))).toMatch(/Stop the step first/);
  });

  test.each([
    ["todo", null, null],
    ["blocked", null, null],
    ["review", "waiting_for_approval", null],
    ["review", "needs_check", null],
    ["review", "approved", /approved already/],
    ["done", null, /is done/],
    ["cancelled", null, /was cancelled/],
  ])("%s %s: %s", (status, review, said) => {
    const first = giveFirst(task({ status, review }));
    if (said === null) expect(first).toBeNull();
    else expect(first).toMatch(said);
    expect(stopFirst(task({ status, review }))).toBeNull();
  });

  test("what was on the screen is sent with it", () => {
    const seen = task({ status: "review", submittedCommit: "abc" });
    expect(giveBody(seen, "opencode")).toEqual({
      agent: "opencode",
      seen: { agent: "claude-haiku", status: "review", commit: "abc" },
    });
  });

  test("a changed agent is explained by its name", () => {
    const change = { from: "opencode", to: "claude-sonnet", at: "2026-01-01T00:00:00Z", hasBegun: false };
    expect(changeText(change)).toBe("You gave this step to Claude Sonnet. Before that, OpenCode had it.");
    expect(changeText({ ...change, from: null })).toBe("You gave this step to Claude Sonnet.");
    expect(changeText(null)).toBeNull();
  });
});
