import { describe, expect, test } from "vitest";
import { agentOptions, factsOf, goodFor, othersOf, startNote, type PlanChoices } from "./plan-facts.ts";
import type { PlanTask } from "./runs.ts";

const agent = (id: string, preferredFor: string[] = []) => ({
  ...{ id: `claude-${id}`, name: `Claude ${id}`, tool: "Claude Code", model: id },
  ...{ bestFor: "normal building", preferredFor },
});
const opencode = (model: string) => ({
  ...{
    id: "opencode",
    name: "OpenCode",
    tool: "OpenCode",
    model,
    bestFor: "documentation",
    preferredFor: [],
  },
});
const choices = (change: Partial<PlanChoices> = {}): PlanChoices => ({
  agents: [agent("opus"), agent("haiku", ["README files"])],
  unavailable: [{ id: "claude-sonnet", name: "Claude Sonnet", reason: "it is switched off" }],
  roles: [
    { id: "frontend", name: "Frontend", description: "Pages.", isAdded: false, skills: ["A", "B", "C", "D"] },
    { id: "added-1", name: "Writer", description: "Texts.", isAdded: true, skills: ["A"] },
    { id: "builder", name: "Builder", description: "All.", isAdded: false, skills: [] },
  ],
  ...{ maxSkills: 3, minutes: 30, readers: { lead: "Claude Sonnet", reviewer: "Claude Sonnet" } },
  ...change,
});
const task = (change: Partial<PlanTask> = {}): PlanTask => ({
  ...{ id: "t1", goal: "g", allowed_files: ["src/a.ts"], acceptance_test: "works", dependencies: [] },
  ...{ role: "frontend", assigned_agent: "claude-opus", assignment_reason: "fits" },
  ...change,
});
const fact = (label: string, change: Partial<PlanTask> = {}) =>
  factsOf(task(change), choices()).find((one) => one.label === label);

describe("who does a step and what it may do", () => {
  test("the agent with its model, and its files", () => {
    expect(fact("Agent")?.text).toBe(
      "Claude opus. It runs in Claude Code, with the model opus. Good for normal building.",
    );
    expect(fact("Cannot")?.text).toMatch(/Run commands or use the internet/);
  });

  test("files that are usually another builder's get a word, others do not", () => {
    const role = (id: string, usualFiles: string[]) => ({
      ...{ id, name: `${id} builder`, description: "d", isAdded: false, skills: [], usualFiles },
    });
    const roles = [role("Page", ["src/web/**"]), role("Server", ["src/server/**"])];
    const noteFor = (allowed_files: string[], by = "Server") =>
      factsOf(task({ role: by, allowed_files }), choices({ roles })).find(
        ({ label }) => label === "Look at this",
      );
    expect(noteFor(["src/web/a.css", "src/server/b.ts", "menu.html"])).toMatchObject({
      text: expect.stringContaining("not the Server builder's"),
      items: ["src/web/a.css (Page builder)"],
    });
    expect(noteFor(["src/server/b.ts", "menu.html"])).toBeUndefined();
    expect(noteFor(["src/**"])).toBeUndefined(); // its own files are among them
    // An added agent has no usual files.
    const added = { ...role("Writer", []), isAdded: true };
    const facts = factsOf(task({ role: "Writer" }), choices({ roles: [...roles, added] }));
    expect(facts.some(({ label }) => label === "Look at this")).toBe(false);
  });

  test("a step of OpenCode: the code goes to another company, and nothing is said that is only true for Claude", () => {
    const factsWith = (model: string) =>
      factsOf(task({ assigned_agent: "opencode" }), choices({ agents: [opencode(model)] }));
    const textOf = (label: string, model = "acme/Some-model:v1") =>
      factsWith(model).find((one) => one.label === label)?.text;
    expect(textOf("Agent")).toBe("OpenCode, with the model acme/Some-model:v1. Good for documentation.");
    expect(textOf("Your code")).toBe(
      'Goes to another company: OpenCode sends the files it works on to "acme", the company behind this model.',
    );
    expect(textOf("Your code", "opencode/free")).toMatch(
      /OpenCode's own service and the maker of this model\.$/,
    );
    expect(textOf("Cannot")).toMatch(/Before every run/);
    expect(fact("Your code")).toBeUndefined();
  });

  test("a step of Codex: the code goes to OpenAI", () => {
    const codex = { ...opencode("gpt-5.5"), id: "codex", name: "Codex", tool: "Codex" };
    const facts = factsOf(task({ assigned_agent: "codex" }), choices({ agents: [codex] }));
    const textOf = (label: string) => facts.find((one) => one.label === label)?.text;
    expect(textOf("Your code")).toBe(
      'Goes to another company: Codex sends the files it works on to "OpenAI", the company behind this model.',
    );
    expect(textOf("Cannot")).toMatch(/Before every run Codex has to show/);
  });

  test("the time and the files, exactly as the app holds an agent to them", () => {
    expect(fact("Time")?.text).toMatch(/^Each run is stopped after 30 minutes\./);
    expect(fact("May change")?.text).toMatch(
      /all its work is refused\. .*\.gitignore.* never go into your project/,
    );
  });

  test("before Start: whose allowance and whose computers", () => {
    const note = (...agents: string[]) => startNote(agents.map((id) => ({ assigned_agent: id })));
    expect(note("claude-opus")).toBe("Starting lets agents work, which uses your Claude allowance.");
    const mixed = note("claude-opus", "opencode", "opencode");
    expect(mixed).toMatch(/project's code to another company/);
    expect(mixed).toMatch(/costs go through your own OpenCode account/);
    expect(mixed.match(/The steps of OpenCode/g)).toHaveLength(1);
  });

  test("before Start with a Codex Lead: nothing is said about Claude", () => {
    const tasks = [{ assigned_agent: "codex" }];
    const codex = "Codex (gpt-5.5)";
    const all = startNote(tasks, { lead: codex, reviewer: codex });
    expect(all).toMatch(/The steps of Codex, the Lead and the reviewer send .* your own Codex account\.$/);
    expect(
      startNote([{ assigned_agent: "claude-opus" }], { lead: codex, reviewer: "Claude Sonnet" }),
    ).toMatch(/The Lead sends .* Everything else uses your Claude allowance\.$/);
  });

  test("an agent that is gone says so, and what to do", () => {
    expect(fact("Agent", { assigned_agent: "claude-sonnet" })?.text).toMatch(
      /^Claude Sonnet cannot be used now: it is switched off. Pick another one/,
    );
    expect(fact("Agent", { assigned_agent: "old" })?.text).toMatch(/^old cannot be used now. Pick/);
  });

  test("skills: the list it is picked from, and nothing promised for an added agent", () => {
    expect(fact("Skills")?.text).toMatch(/^Up to 3 short guides.*: A, B, C, D\.$/);
    expect(fact("Skills", { role: "added-1" })?.text).toMatch(/if some fit/);
    expect(fact("Skills", { role: "builder" })?.text).toMatch(/^None/);
    expect(fact("Role", { role: "unknown" })).toBeUndefined();
  });

  test("the last OK is the user's", () => {
    expect(othersOf(choices()).map(({ label }) => label)).toEqual([
      "Your project's checks",
      "Reviewer",
      "Lead",
    ]);
  });
});

describe("the agents to pick from", () => {
  test("only those that can be used, with a word on each", () => {
    const options = agentOptions(choices(), "claude-opus");
    expect(options.map(({ id }) => id)).toEqual(["claude-opus", "claude-haiku"]);
    expect(goodFor(agent("haiku", ["README files"]))).toMatch(/usual pick for README files/);
  });

  test("what it means to pick one of another company", () => {
    const [option] = agentOptions(choices({ agents: [opencode("acme/x")] }), "opencode");
    expect(option?.text).toMatch(/^Good for documentation\. Your project's code goes to another company/);
  });

  test("the present one stays in sight when it cannot be used, but is no choice", () => {
    expect(agentOptions(choices(), "claude-sonnet")[0]).toMatchObject({
      ...{ id: "claude-sonnet", isOff: true },
      text: "Cannot be used now: it is switched off. Pick another one.",
    });
    expect(agentOptions(choices(), "old")[0]).toMatchObject({ name: "old", isOff: true });
  });
});
