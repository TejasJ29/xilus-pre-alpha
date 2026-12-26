import { describe, expect, test } from "vitest";
import { TEMPLATES } from "../../../../core/src/templates/templates.ts";
import {
  activeMembers,
  addAgent,
  createTeam,
  MAX_AGENTS,
  MAX_JOB,
  MAX_NAME,
  putBack,
  removeAgent,
  setAutoAgents,
  teamResult,
  whyLocked,
  type Change,
  type Team,
} from "./team.ts";

const teamOf = (id: string) => createTeam(TEMPLATES.find((t) => t.id === id)!);
const names = (team: Team) => activeMembers(team).map((m) => m.name);
const JOB = "Writes the texts on the pages.";

function done(change: Change): Team {
  if (!change.ok) throw new Error(change.error);
  return change.team;
}

describe("a new team", () => {
  test("has the template's builders between the Lead and the Reviewer", () => {
    expect(names(teamOf("web-dev"))).toEqual([
      "Lead",
      "Front-end developer",
      "Back-end developer",
      "Reviewer",
    ]);
  });

  test("has a builder also when the template names none", () => {
    expect(names(teamOf("custom"))).toEqual(["Lead", "Builder", "Reviewer"]);
  });

  test.each(TEMPLATES.filter((t) => t.kind === "build").map((t) => t.id))(
    "%s: every role has plain words",
    (id) => {
      const template = TEMPLATES.find((t) => t.id === id)!;
      const fromServer = new Set(template.roles.map((role) => role.description));
      for (const m of createTeam(template).members) expect(fromServer.has(m.job)).toBe(false);
    },
  );

  test("a role without plain words shows what the server says", () => {
    const role = { id: "new-role", name: "Painter", description: "Paints.", permissions: "edit" };
    const team = createTeam({ id: "x", name: "X", description: "", kind: "build", roles: [role] });
    expect(team.members[1]).toMatchObject({ name: "Painter", job: "Paints.", roleId: "new-role" });
  });
});

describe("adding", () => {
  test("puts the agent before the Reviewer, with tidy text", () => {
    const team = done(addAgent(teamOf("web-dev"), "  Text   writer ", `${JOB}\n`));
    expect(names(team).slice(-2)).toEqual(["Text writer", "Reviewer"]);
    expect(teamResult(team)).toEqual({
      template: "web-dev",
      removedRoles: [],
      autoAgents: false,
      addedRoles: [{ name: "Text writer", description: JOB }],
    });
  });

  test.each([
    ["", JOB, "name"],
    ["123", JOB, "name"],
    ["x".repeat(MAX_NAME + 1), JOB, "name"],
    ["lead", JOB, "name"],
    ["Wri\u202eter", JOB, "name"],
    ["Writer", "text", "job"],
    ["Writer", "x".repeat(MAX_JOB + 1), "job"],
    ["Writer", "Writes the\u0000 texts of the page", "job"],
  ])("refuses %j with %j", (name, job, field) => {
    expect(addAgent(teamOf("web-dev"), name, job)).toMatchObject({ ok: false, field });
  });

  test("refuses the name of a removed agent, which can be put back", () => {
    const team = done(removeAgent(teamOf("web-dev"), "backend"));
    expect(addAgent(team, "Back-end developer", JOB)).toMatchObject({
      ok: false,
      error: expect.stringContaining("Put back") as string,
    });
  });

  test("stops at the limit, also for putting back", () => {
    let team = done(removeAgent(teamOf("web-dev"), "backend"));
    for (let i = 1; activeMembers(team).length < MAX_AGENTS; i++) {
      team = done(addAgent(team, `Helper ${i}`, JOB));
    }
    expect(addAgent(team, "One more", JOB)).toMatchObject({ ok: false, field: null });
    expect(putBack(team, "backend").ok).toBe(false);
  });
});

describe("removing", () => {
  test("the Lead and the Reviewer stay", () => {
    expect(removeAgent(teamOf("web-dev"), "lead").ok).toBe(false);
    expect(removeAgent(teamOf("web-dev"), "reviewer").ok).toBe(false);
  });

  test("the last builder stays until there is another one", () => {
    const one = done(removeAgent(teamOf("web-dev"), "frontend"));
    expect(removeAgent(one, "backend")).toMatchObject({ ok: false });
    expect(
      whyLocked(
        one,
        one.members.find((m) => m.key === "backend")!,
      ),
    ).toMatch(/last one/);
    const two = done(addAgent(one, "Helper", JOB));
    const helperOnly = done(removeAgent(two, "backend"));
    expect(teamResult(helperOnly).removedRoles).toEqual(["frontend", "backend"]);
    expect(removeAgent(helperOnly, "added-1").ok).toBe(false);
  });

  test("putting back gives the first team again; an added agent is gone for good", () => {
    const start = teamOf("web-dev");
    expect(done(putBack(done(removeAgent(start, "backend")), "backend"))).toEqual(start);
    const added = done(addAgent(start, "Helper", JOB));
    const without = done(removeAgent(added, "added-1"));
    expect(without.members).toEqual(start.members);
    // A key is never used twice, so a late click cannot hit another agent.
    expect(done(addAgent(without, "Helper", JOB)).members.at(-2)!.key).toBe("added-2");
  });

  test("an unknown agent changes nothing", () => {
    expect(removeAgent(teamOf("web-dev"), "nobody").ok).toBe(false);
    expect(putBack(teamOf("web-dev"), "frontend").ok).toBe(false);
  });
});

test("automatic agents can be switched on and off, and need a free place", () => {
  const team = createTeam({ id: "custom", name: "Custom", description: "", kind: "build", roles: [] });
  const on = setAutoAgents(team, true);
  if (!on.ok) throw new Error(on.error);
  expect(teamResult(on.team).autoAgents).toBe(true);
  expect(setAutoAgents(on.team, false)).toEqual({ ok: true, team });
  const members = Array.from({ length: 12 }, (_, i) => ({ ...team.members[0]!, key: String(i) }));
  expect(setAutoAgents({ ...team, members }, true).ok).toBe(false);
});
