import { describe, expect, test } from "vitest";
import { listSkills } from "./skills.ts";
import { findTemplate, TEMPLATES, type Role, type Template } from "./templates.ts";
import { validateTemplate } from "./validate-template.ts";

const role = (over: Partial<Role> = {}): Role => ({
  id: "a",
  name: "A",
  description: "Does A.",
  model: "sonnet",
  cli: "claude",
  permissions: "edit",
  allowedFiles: ["src/a/**"],
  skills: ["writing-tests"],
  ...over,
});

const template = (roles: Role[], over: Partial<Template> = {}): Template => ({
  id: "test",
  name: "Test",
  description: "For tests",
  kind: "build",
  roles,
  ...over,
});

describe("built-in templates", () => {
  test("are the six expected ones, and only just-chat is a chat", () => {
    expect(TEMPLATES.map((t) => t.id)).toEqual([
      "web-dev",
      "data-science",
      "security-tool",
      "mobile",
      "custom",
      "just-chat",
    ]);
    expect(TEMPLATES.filter((t) => t.kind === "chat").map((t) => t.id)).toEqual(["just-chat"]);
  });

  test.each(TEMPLATES)("$id is valid", (builtIn) => {
    expect(validateTemplate(builtIn)).toEqual([]);
  });

  test("findTemplate returns null for an unknown id", () => {
    expect(findTemplate("web-dev")?.name).toBe("Web development");
    expect(findTemplate("nope")).toBeNull();
    expect(findTemplate("__proto__")).toBeNull();
  });
});

describe("validateTemplate", () => {
  const errors = (roles: Role[], over: Partial<Template> = {}) =>
    validateTemplate(template(roles, over)).join("; ");

  test("needs roles with unique ids", () => {
    expect(errors([])).toMatch(/at least one role/);
    expect(errors([role(), role({ allowedFiles: ["docs/**"] })])).toMatch(/unique/);
  });

  test("every role needs a description, a model, a cli, permissions and an allowed file", () => {
    const missing = undefined as never;
    expect(errors([role({ description: " " })])).toMatch(/needs a description/);
    expect(errors([role({ model: missing })])).toMatch(/role "a": needs a model/);
    expect(errors([role({ model: "gpt" as never })])).toMatch(/needs a model/);
    expect(errors([role({ cli: missing })])).toMatch(/needs a cli/);
    expect(errors([role({ permissions: "admin" as never })])).toMatch(/needs permissions/);
    expect(errors([role({ allowedFiles: [] })])).toMatch(/at least one allowed file/);
    expect(errors([role({ allowedFiles: missing })])).toMatch(/at least one allowed file/);
  });

  test("every role needs 1 to 8 unique skills that exist", () => {
    const skills = (ids: string[]) => errors([role({ skills: ids })]);
    expect(errors([role({ skills: undefined as never })])).toMatch(/needs 1 to 8 skills/);
    expect(skills([])).toMatch(/needs 1 to 8 skills/);
    const nine = listSkills().slice(0, 9);
    expect(skills(nine)).toMatch(/needs 1 to 8 skills/);
    expect(skills(nine.slice(0, 8))).toBe("");
    expect(skills(["bug-review", "bug-review"])).toMatch(/skills must be unique/);
    expect(skills(["no-such-skill"])).toMatch(/unknown skill "no-such-skill"/);
    expect(skills(["../skills/bug-review"])).toMatch(/unknown skill/);
  });

  test("refuses unsafe or unsupported file patterns", () => {
    for (const bad of ["", "../x", "/etc", "C:/x", "src\\a", "src/{a,b}"]) {
      expect(errors([role({ allowedFiles: [bad] })]), bad).toMatch(/allowed file/);
    }
  });

  test("two edit roles may not claim overlapping files", () => {
    const second = (allowedFiles: string[]) => role({ id: "b", allowedFiles });
    for (const path of ["src/a/**", "src/a/x.ts", "src/**", "SRC/A/**", "**"]) {
      expect(errors([role(), second([path])]), path).toMatch(/"a" and "b" may both edit/);
    }
    expect(errors([role(), second(["src/b/**"])])).toBe("");
  });

  test("read-only roles may overlap with anyone", () => {
    const reader = (id: string) => role({ id, permissions: "read-only", allowedFiles: ["**"] });
    expect(errors([role(), reader("r1"), reader("r2")])).toBe("");
  });

  test("the custom template must be all read-only", () => {
    expect(errors([role()], { id: "custom" })).toMatch(/custom template must be read-only/);
  });

  test("a chat template must have no edit roles", () => {
    expect(errors([role()], { kind: "chat" })).toMatch(/chat template must not have/);
  });
});
