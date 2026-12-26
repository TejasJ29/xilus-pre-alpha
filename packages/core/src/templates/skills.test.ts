import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  formatSkills,
  listSkills,
  loadSkill,
  MAX_SKILL_CHARS,
  MAX_SKILLS_PER_ROLE,
  parseSkill,
  skillVersion,
} from "./skills.ts";
import { TEMPLATES } from "./templates.ts";

const roles = TEMPLATES.flatMap((template) => template.roles);
const used = new Set(roles.flatMap((role) => role.skills));
const good = "# Name\nUse when testing.\n\n- Do the thing.\n";

describe("shipped skills", () => {
  test("every file in the folder is listed, so a badly named one cannot hide", () => {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed folder
    const files = readdirSync(new URL("./skills/", import.meta.url)).sort();
    expect(listSkills().map((id) => `${id}.md`)).toEqual(files);
  });

  test.each(listSkills())("%s loads and passes the rules", (id) => {
    const skill = loadSkill(id);
    expect(skill.id).toBe(id);
    expect(skill.name).not.toBe("");
    expect(skill.description).toMatch(/^Use when .*\.$/);
    expect(skill.advice).not.toBe("");
    // Plain ASCII: no emoji or look-alike characters can slip into an agent's instructions.
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a listed file name
    const text = readFileSync(new URL(`./skills/${id}.md`, import.meta.url), "utf8");
    expect(text.replaceAll("\r\n", "\n")).toMatch(/^[\n\x20-\x7e]*$/);
  });

  test("names and descriptions are unique, so the shadow agent can tell them apart", () => {
    const all = listSkills().map(loadSkill);
    expect(new Set(all.map((s) => s.name.toLowerCase())).size).toBe(all.length);
    expect(new Set(all.map((s) => s.description.toLowerCase())).size).toBe(all.length);
  });

  test("every role's skills exist and no skill is unused", () => {
    expect([...used].sort()).toEqual(listSkills());
  });

  test.each(roles)("$id has 2 to 8 skills", (role) => {
    expect(MAX_SKILLS_PER_ROLE).toBe(8);
    expect(role.skills.length).toBeGreaterThanOrEqual(2);
    expect(role.skills.length).toBeLessThanOrEqual(MAX_SKILLS_PER_ROLE);
  });
});

describe("loadSkill", () => {
  test.each([
    "../x",
    "../skills/bug-review",
    "/etc/passwd",
    "C:\\x",
    "Bug-Review",
    "bug-review.md",
    "bug-review\0",
    "",
    "a".repeat(41),
    "no-such-skill",
  ])("refuses %j", (id) => {
    expect(() => loadSkill(id)).toThrow(/unknown skill/);
  });
});

describe("parseSkill", () => {
  const parse = (text: string) => () => parseSkill("x", text);

  test("reads the name, description and advice, with either line ending", () => {
    const expected = { id: "x", name: "Name", description: "Use when testing.", advice: "- Do the thing." };
    expect(parseSkill("x", good)).toEqual(expected);
    expect(parseSkill("x", good.replaceAll("\n", "\r\n"))).toEqual(expected);
  });

  test("refuses a file that is too long", () => {
    const full = good + "a".repeat(MAX_SKILL_CHARS - good.length);
    expect(parse(full)).not.toThrow();
    expect(parse(`${full}a`)).toThrow(/longer than/);
  });

  test("refuses control and hidden characters", () => {
    for (const bad of ["\0", "\x1b", "\r", "\u200b", "\u202e"]) {
      expect(parse(`${good}a${bad}b`), JSON.stringify(bad)).toThrow(/control characters/);
    }
  });

  test("refuses malformed files", () => {
    expect(parse("")).toThrow(/# Name/);
    expect(parse("Name\nUse it.\n- x")).toThrow(/# Name/);
    expect(parse("## Name\nUse it.\n- x")).toThrow(/# Name/);
    expect(parse("# Name\n\n")).toThrow(/description/);
    expect(parse("# Name\n## Heading\n- x")).toThrow(/description/);
    expect(parse("# Name\nUse it.\n\n")).toThrow(/no advice/);
  });
});

describe("formatSkills", () => {
  test("builds one advice block where the task rules win", () => {
    const block = formatSkills(["bug-review", "security-review"]);
    expect(block).toMatch(/^## Skills \(advice only\)/);
    expect(block).toMatch(/task rules win/);
    expect(block.indexOf("### Bug review")).toBeGreaterThan(0);
    expect(block.indexOf("### Security review")).toBeGreaterThan(block.indexOf("### Bug review"));
    expect(block).toContain(loadSkill("bug-review").advice);
  });

  test("is empty for no skills", () => {
    expect(formatSkills([])).toBe("");
  });

  test("allows three, and refuses more, duplicates and unknown ids", () => {
    const three = ["bug-review", "security-review", "writing-tests"];
    expect(() => formatSkills(three)).not.toThrow();
    expect(() => formatSkills([...three, "api-errors"])).toThrow(/at most 3/);
    expect(() => formatSkills(["bug-review", "bug-review"])).toThrow(/twice/);
    expect(() => formatSkills(["bug-review", "no-such-skill"])).toThrow(/unknown skill "no-such-skill"/);
    expect(() => formatSkills(["../x"])).toThrow(/unknown skill/);
  });
});

describe("skillVersion", () => {
  test("is a short hash of the skill's name, description and advice", () => {
    const { name, description, advice } = loadSkill("bug-review");
    const hash = createHash("sha256").update(`${name}\n\n${description}\n\n${advice}`).digest("hex");
    expect(skillVersion("bug-review")).toBe(hash.slice(0, 12));
  });

  test("differs per skill, and refuses an unknown one", () => {
    expect(new Set(listSkills().map(skillVersion)).size).toBe(listSkills().length);
    expect(() => skillVersion("../x")).toThrow(/unknown skill/);
  });
});
