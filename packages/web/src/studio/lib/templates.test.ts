import { expect, test } from "vitest";
import { TEMPLATES } from "../../../../core/src/templates/templates.ts";
import { roleName, withRoleNames } from "./roles.ts";
import { wordsFor } from "./templates.ts";

test("every template of the server has words of its own here", () => {
  for (const template of TEMPLATES) expect(wordsFor(template).examples).toHaveLength(3);
});
test("one that is new is shown with the server's words", () => {
  expect(wordsFor({ id: "games", name: "Games", description: "A game." })).toEqual({
    ...{ id: "games", name: "Games", hint: "A game.", examples: [] },
  });
});

test("agents are named in plain words, and the user's own by the name they gave", () => {
  const known = TEMPLATES.map((template) => ({ ...template, roles: [...template.roles] }));
  expect(roleName("frontend", "frontend", "web-dev", known)).toBe("Front-end developer");
  expect(roleName("added-1", "Form tester", "web-dev", known)).toBe("Form tester");
  expect(roleName("frontend", "frontend", null, null)).toBe("frontend");
  expect(roleName("builder", "builder", null, known)).toBe("Builder");
});

test("the facts about a step use the same name for its agent", () => {
  const known = TEMPLATES.map((template) => ({ ...template, roles: [...template.roles] }));
  const role = { description: "", isAdded: false, skills: [] };
  const choices = {
    ...{ agents: [], unavailable: [], maxSkills: 3, minutes: 30, readers: { lead: "", reviewer: "" } },
    roles: [
      { id: "frontend", name: "Frontend builder", ...role },
      { id: "added-1", name: "Form tester", ...role },
    ],
  };
  const { roles } = withRoleNames(choices, "web-dev", known);
  expect(roles.map(({ name }) => name)).toEqual(["Front-end developer", "Form tester"]);
});
