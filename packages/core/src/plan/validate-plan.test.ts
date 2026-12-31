import { describe, expect, it } from "vitest";
import { CLAUDE_IDS } from "../agents/test-helpers.ts";
import { buildRoleIds } from "../templates/roles.ts";
import { filesOverlap } from "./files-overlap.ts";
import * as rules from "./validate-plan.ts";

// Most tests here are not about roles, so they all use the Custom template's only one.
const RULES = { roles: ["builder"], agents: CLAUDE_IDS };
const validatePlan = (value: unknown) => rules.validatePlan(value, RULES);
const parsePlanText = (text: string | null) => rules.parsePlanText(text, RULES);

const task = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  goal: `Do ${id}`,
  allowed_files: [`src/${id}.ts`],
  acceptance_test: "npm test",
  dependencies: [],
  role: "builder",
  assigned_agent: "claude-sonnet",
  assignment_reason: "normal work",
  ...over,
});
const plan = (...tasks: unknown[]) => ({ tasks });
const reason = (value: unknown) => {
  const check = validatePlan(value);
  return check.ok ? null : check.reason;
};

describe("validatePlan accepts", () => {
  it("a good plan with dependencies", () => {
    const check = validatePlan(plan(task("t1"), task("t2", { dependencies: ["t1"] })));
    expect(check.ok).toBe(true);
  });

  it("8 tasks", () => {
    const tasks = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => task(`t${n}`));
    expect(validatePlan(plan(...tasks)).ok).toBe(true);
  });

  it("dot-folders, dashes, underscores and ? wildcards", () => {
    const files = [".github/workflows/x.yml", "src/my_file-2.test.ts", "docs/v?.md", "a..b/c"];
    expect(validatePlan(plan(task("t1", { allowed_files: files }))).ok).toBe(true);
  });

  it.each([
    ["goal", "Password: at least 8 characters. Design tokens: background #0f172a"],
    ["acceptance_test", "node -e \"const STORAGE_KEY = 'todos'\""],
    ["assignment_reason", "Design tokens: a job for the designer"],
  ])("ordinary words in %s that only sound secret", (field, value) => {
    expect(reason(plan(task("t1", { [field]: value })))).toBeNull();
  });

  it("ordinary words in allowed_files and in a new agent's description", () => {
    const files = ["css/tokens.css", "src/password-strength.js", "src/secrets/**"];
    expect(reason(plan(task("t1", { allowed_files: files })))).toBeNull();
    const agent = { name: "Stylist", description: "Password: field styles. Design tokens: #0f172a" };
    const newAgents = { ids: ["new-1"], taken: [] };
    const value = { tasks: [task("t1", { role: "new-1" })], new_agents: [agent] };
    expect(rules.validatePlan(value, { ...RULES, newAgents }).ok).toBe(true);
  });

  it("a trailing slash for a directory and globs in separate folders", () => {
    const check = validatePlan(
      plan(task("t1", { allowed_files: ["docs/"] }), task("t2", { allowed_files: ["src/**/*.ts"] })),
    );
    expect(check.ok).toBe(true);
  });
});

describe("validatePlan rejects", () => {
  it("anything that is not the right shape", () => {
    for (const value of [null, [], "x", 5, {}, { tasks: [] }, { tasks: "x" }]) {
      expect(reason(value), JSON.stringify(value)).not.toBeNull();
    }
  });

  it("extra fields on the plan or on a task (strict), without echoing the field name", () => {
    expect(reason({ tasks: [task("t1")], note: "hi" })).toBe("plan is invalid: unexpected field");
    const onTask = reason(plan(task("t1", { run_this_now: "rm -rf /" })));
    expect(onTask).toBe("plan is invalid: tasks.0: unexpected field");
    expect(onTask).not.toContain("run_this_now");
  });

  it('a "__proto__" key from the agent JSON, at the top level or inside a task', () => {
    const top = parsePlanText(`{"__proto__":{"x":1},"tasks":${JSON.stringify([task("t1")])}}`);
    expect(top).toEqual({ ok: false, reason: "plan is invalid: unexpected field" });
    const inner = JSON.stringify(task("t1")).replace(/^\{/, '{"__proto__":{"isAdmin":true},');
    const inTask = parsePlanText(`{"tasks":[${inner}]}`);
    expect(inTask).toEqual({ ok: false, reason: "plan is invalid: tasks.0: unexpected field" });
  });

  it("the same file or dependency twice in one task", () => {
    expect(reason(plan(task("t1", { allowed_files: ["src/a.ts", "SRC/A.ts"] })))).toMatch(/file twice/);
    expect(reason(plan(task("t1", { allowed_files: ["docs", "docs/"] })))).toMatch(/file twice/);
    const deps = plan(task("t1"), task("t2", { dependencies: ["t1", "t1"] }));
    expect(reason(deps)).toMatch(/dependency twice/);
  });

  it("anything that looks like a secret in a task's text", () => {
    const secret = "sk-ant-api03-abcdefghijklmnop";
    for (const over of [
      { goal: `Use key ${secret}` },
      { acceptance_test: 'node -e "x" token=abc123' },
      { assignment_reason: `password: hunter22` },
      { allowed_files: ["src/a.ts", `${secret}.txt`] },
    ]) {
      const why = reason(plan(task("t1"), task("t2", over)));
      // Says where to look, and never what was found.
      expect(why, JSON.stringify(over)).toBe(
        `the plan contained something that looks like a secret (task t2, ${Object.keys(over)[0]})`,
      );
    }
  });

  it("a secret in a new agent's name or description, and says which", () => {
    const newAgents = { ids: ["new-1"], taken: [] };
    const secret = ["sk-", "ant-", "api03-abcdefghijklmnop"].join("");
    for (const field of ["name", "description"]) {
      const agent = { name: "Stylist", description: "Writes the styles of pages", [field]: `Key ${secret}` };
      const value = { tasks: [task("t1", { role: "new-1" })], new_agents: [agent] };
      expect(rules.validatePlan(value, { ...RULES, newAgents })).toEqual({
        ok: false,
        reason: `the plan contained something that looks like a secret (new agent 1, ${field})`,
      });
    }
  });

  it("9 tasks", () => {
    const tasks = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => task(`t${n}`));
    expect(reason(plan(...tasks))).not.toBeNull();
  });

  it("bad or duplicate ids", () => {
    expect(reason(plan(task("t9")))).toMatch(/id/);
    expect(reason(plan(task("x1")))).toMatch(/id/);
    expect(reason(plan(task("t1"), task("t1", { allowed_files: ["other.ts"] })))).toMatch(/unique/);
  });

  it("empty or too long text, and NUL", () => {
    expect(reason(plan(task("t1", { goal: "" })))).not.toBeNull();
    expect(reason(plan(task("t1", { goal: "a".repeat(8001) })))).not.toBeNull();
    expect(reason(plan(task("t1", { acceptance_test: "a".repeat(501) })))).not.toBeNull();
    expect(reason(plan(task("t1", { assignment_reason: "a".repeat(301) })))).not.toBeNull();
    expect(reason(plan(task("t1", { goal: "a\0b" })))).toMatch(/NUL/);
    expect(reason(plan(task("t1", { goal: "a".repeat(8000) })))).toBeNull();
  });

  it("an unknown agent", () => {
    expect(reason(plan(task("t1", { assigned_agent: "gpt" })))).not.toBeNull();
  });

  it("bad allowed_files lists", () => {
    expect(reason(plan(task("t1", { allowed_files: [] })))).not.toBeNull();
    const many = Array.from({ length: 21 }, (_, i) => `f${i}.ts`);
    expect(reason(plan(task("t1", { allowed_files: many })))).not.toBeNull();
    expect(reason(plan(task("t1", { allowed_files: ["a".repeat(201)] })))).not.toBeNull();
  });

  it("unsafe paths", () => {
    const bad = [
      "../x.ts",
      "src/../x.ts",
      "src/..",
      "/etc/passwd",
      "C:/Windows/x.ts",
      "c:x.ts",
      "src\\a.ts",
      "./src/a.ts",
      "src/./a.ts",
      "a\0b",
      "a\nb",
      "a\rb",
      "src//a.ts",
      "",
      // Allow-list: glob extensions, negation, Windows trailing dots and spaces, streams, short names.
      "@(src)/a.ts",
      "+(src)/a.ts",
      "!src/a.ts",
      "src/[ab].ts",
      "src/{a,b}.ts",
      "src./a.ts",
      "src/a.ts.",
      "src/a.ts ",
      "src/a b.ts",
      "src/a.ts::$DATA",
      "SOURCE~1/a.ts",
      // Invisible or look-alike characters: bidi override, zero-width space, DEL, a C1 control, non-ASCII.
      "a\u202Eb",
      "a\u200Bb",
      "a\u007Fb",
      "a\u0085b",
      "caf\u00E9.ts",
      "a\tb",
    ];
    for (const path of bad) {
      expect(reason(plan(task("t1", { allowed_files: [path] }))), JSON.stringify(path)).not.toBeNull();
    }
  });

  it("overlapping files between tasks", () => {
    const overlaps: [string, string][] = [
      ["src/a.ts", "src/a.ts"],
      ["src/a.ts", "SRC/A.ts"],
      ["src", "src/a.ts"],
      ["src/", "src/a.ts"],
      ["src/a.ts", "src/"],
      ["src/*.ts", "src/a.ts"],
      ["src/a.ts", "src/**"],
      ["**/*.ts", "docs/x.md"],
      ["src/a*", "src/ab/c.ts"],
    ];
    for (const [a, b] of overlaps) {
      const check = reason(plan(task("t1", { allowed_files: [a] }), task("t2", { allowed_files: [b] })));
      expect(check, `${a} vs ${b}`).toMatch(/overlap/);
    }
  });

  it("an unknown dependency, a self-dependency and a cycle", () => {
    expect(reason(plan(task("t1", { dependencies: ["t5"] })))).toMatch(/unknown/);
    expect(reason(plan(task("t1", { dependencies: ["t1"] })))).toMatch(/itself/);
    const two = plan(task("t1", { dependencies: ["t2"] }), task("t2", { dependencies: ["t1"] }));
    expect(reason(two)).toMatch(/cycle/);
    const three = plan(
      task("t1", { dependencies: ["t3"] }),
      task("t2", { dependencies: ["t1"] }),
      task("t3", { dependencies: ["t2"] }),
    );
    expect(reason(three)).toMatch(/cycle/);
  });
});

describe("where a problem is, for the screen that shows it at its field", () => {
  const problem = (...tasks: unknown[]) => {
    const check = validatePlan(plan(...tasks));
    return check.ok ? "none" : check.problem;
  };
  const files = "allowed_files";
  const waits = "dependencies";

  it.each<[string, Record<string, unknown>, object]>([
    ["no goal", { goal: "" }, { kind: "empty", field: "goal" }],
    ["a long goal", { goal: "x".repeat(8001) }, { kind: "too_long", field: "goal", max: 8000 }],
    ["no files", { allowed_files: [] }, { kind: "empty", field: files }],
    ["a bad file", { allowed_files: ["a.ts", "b\\c"] }, { kind: "bad_path", field: files, value: "b\\c" }],
    [
      "many files",
      { allowed_files: Array.from({ length: 21 }, (_, i) => `f${i}`) },
      { kind: "too_many", field: files, max: 20 },
    ],
    ["a file twice", { allowed_files: ["a", "A"] }, { kind: "twice", field: files, value: "A" }],
    ["a key", { goal: "sk-ant-api03-abcdefghijklmnop" }, { kind: "secret", field: "goal" }],
    ["a missing step", { dependencies: ["t7"] }, { kind: "waits_for_missing", field: waits }],
    ["itself", { dependencies: ["t2"] }, { kind: "waits_for_itself", field: waits }],
  ])("%s", (_, change, found) => {
    expect(problem(task("t1"), task("t2", change))).toEqual({ tasks: ["t2"], ...found });
  });

  it("names both steps that would change the same file", () => {
    const both = [task("t1", { allowed_files: ["x", "src/"] }), task("t2", { allowed_files: ["src/a.ts"] })];
    expect(problem(...both)).toEqual({ kind: "overlap", tasks: ["t1", "t2"], field: files, value: "src/" });
  });

  it("names only the steps that wait for each other, and not one that leads there", () => {
    const after = (id: string, ...ids: string[]) => task(id, { dependencies: ids });
    const found = { kind: "circle", tasks: ["t2", "t3"], field: waits };
    expect(problem(after("t1", "t2"), after("t2", "t3"), after("t3", "t2"))).toEqual(found);
  });

  it("no place for what no field of a step can hold", () => {
    expect(problem(task("t1", { extra: 1 }))).toBeUndefined();
    expect(problem(task("t9"))).toBeUndefined();
    expect(problem({ id: "t1" }, null)).not.toBe("none");
  });
});

describe("assigned agents", () => {
  const check = (agent: unknown, agents: string[]) =>
    rules.validatePlan(plan(task("t1", { assigned_agent: agent })), { roles: ["builder"], agents });

  it("accepts exactly the agents that are passed in", () => {
    expect(check("claude-haiku", ["claude-haiku", "scribe"]).ok).toBe(true);
    expect(check("scribe", ["claude-haiku", "scribe"]).ok).toBe(true);
    for (const agent of ["claude-opus", "Scribe", "codex", "", null, undefined, "__proto__"]) {
      expect(check(agent, ["claude-haiku", "scribe"]), String(agent)).toEqual({
        ok: false,
        reason:
          "plan is invalid: tasks.0.assigned_agent: must be an agent that is available now: claude-haiku, scribe",
        problem: { kind: "not_available", tasks: ["t1"], field: "assigned_agent" },
      });
    }
    expect(check("claude-haiku", []).ok).toBe(false);
  });
});

describe("task roles", () => {
  const check = (template: string | null, over: Record<string, unknown>) =>
    rules.validatePlan(plan(task("t1", over)), { roles: buildRoleIds(template), agents: CLAUDE_IDS });

  it.each([
    ["web-dev", ["frontend", "backend"]],
    ["data-science", ["pipeline", "analyst"]],
    ["security-tool", ["builder"]],
    ["mobile", ["app"]],
    ["custom", ["builder"]],
    [null, ["builder"]], // plans made before templates existed
  ])("template %s accepts exactly its edit roles", (template, valid) => {
    for (const role of valid) expect(check(template, { role }).ok, role).toBe(true);
    const others = ["frontend", "pipeline", "builder", "app"].filter((id) => !valid.includes(id));
    for (const role of [...others, "lead", "reviewer", "chat", "", "Frontend", "__proto__", null, 5]) {
      expect(check(template, { role }), String(role)).toEqual({
        ok: false,
        reason: `plan is invalid: tasks.0.role: must be one of this template's roles: ${valid.join(", ")}`,
      });
    }
  });

  it("a missing role is refused with the same reason", () => {
    expect(check("mobile", { role: undefined })).toEqual({
      ok: false,
      reason: "plan is invalid: tasks.0.role: must be one of this template's roles: app",
    });
  });

  it("a chat template has no role a task could use", () => {
    for (const role of ["chat", "builder"]) expect(check("just-chat", { role }).ok).toBe(false);
  });
});

describe("filesOverlap", () => {
  it("does not flag different files or sibling folders with the same start", () => {
    expect(filesOverlap("src/a.ts", "src/b.ts")).toBe(false);
    expect(filesOverlap("src", "src2/a.ts")).toBe(false);
    expect(filesOverlap("docs/*.md", "src/a.ts")).toBe(false);
    expect(filesOverlap("src/*.ts", "docs/*.md")).toBe(false);
    expect(filesOverlap("src/a?.ts", "docs/a.ts")).toBe(false);
  });

  it("treats ? as a wildcard", () => {
    expect(filesOverlap("src/a?.ts", "src/ab.ts")).toBe(true);
  });
});

describe("parsePlanText", () => {
  const json = JSON.stringify(plan(task("t1")));

  it("accepts bare JSON, with whitespace around it", () => {
    expect(parsePlanText(json).ok).toBe(true);
    expect(parsePlanText(`\n  ${json}  \n`).ok).toBe(true);
  });

  it("accepts one ```json fence with nothing else around it", () => {
    expect(parsePlanText(`\`\`\`json\n${json}\n\`\`\``).ok).toBe(true);
    expect(parsePlanText(`\n\`\`\`json\r\n${json}\r\n\`\`\`\n`).ok).toBe(true);
  });

  it("rejects prose around the JSON, in or out of a fence", () => {
    const bad = [
      `Here is the plan:\n${json}`,
      `${json}\nHope that helps`,
      `Sure!\n\`\`\`json\n${json}\n\`\`\``,
      `\`\`\`json\n${json}\n\`\`\`\nDone.`,
      `\`\`\`\n${json}\n\`\`\``,
      `${json}${json}`,
      `\`\`\`json\n${json}\n\`\`\`\n\`\`\`json\n${json}\n\`\`\``,
    ];
    for (const text of bad) expect(parsePlanText(text).ok, text).toBe(false);
  });

  it("rejects empty, null and invalid JSON", () => {
    for (const text of [null, "", "  ", "{nope", "[]", "null"]) expect(parsePlanText(text).ok).toBe(false);
  });

  it("keeps the failure reason short and free of secrets", () => {
    const check = parsePlanText(JSON.stringify({ tasks: [task("t1")], ["x".repeat(500)]: 1 }));
    expect(check.ok).toBe(false);
    if (!check.ok) expect(check.reason.length).toBeLessThanOrEqual(400);
  });
});
