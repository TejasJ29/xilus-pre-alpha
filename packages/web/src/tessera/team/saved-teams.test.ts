import { beforeEach, expect, it } from "vitest";
import { writeSaved } from "../../studio/lib/saved.ts";
import { isShaped, savedTeam, saveTeam } from "./saved-teams.ts";
import { activeMembers, addAgent, createTeam, removeAgent, setAutoAgents, type Change } from "./team.ts";

const role = (id: string) => ({ id, name: id, description: "Builds.", permissions: "edit" });
const web = {
  id: "web-dev",
  name: "Web",
  description: "",
  kind: "build",
  roles: [role("frontend"), role("backend")],
};
const other = { ...web, id: "mobile", roles: [role("app")] };
const names = (template: typeof web) => activeMembers(savedTeam(template)).map(({ name }) => name);
const done = (change: Change) => {
  if (!change.ok) throw new Error(change.error);
  return change.team;
};
const USUAL = ["Lead", "Front-end developer", "Back-end developer", "Reviewer"];

beforeEach(() => writeSaved("tessera-teams", "{}"));

it("a team is there again as it was shaped, and only for its own template", () => {
  expect(names(web)).toEqual(USUAL);
  let team = done(addAgent(createTeam(web), "Text writer", "Writes friendly texts."));
  team = done(setAutoAgents(done(removeAgent(team, "backend")), true));
  saveTeam(team);
  expect(names(web)).toEqual(["Lead", "Front-end developer", "Text writer", "Reviewer"]);
  expect(savedTeam(web).autoAgents).toBe(true);
  expect(isShaped(savedTeam(web))).toBe(true);
  expect(isShaped(savedTeam(other))).toBe(false);
});

it("the usual team takes the saved one away", () => {
  saveTeam(done(removeAgent(createTeam(web), "backend")));
  expect(names(web)).toHaveLength(3);
  saveTeam(createTeam(web));
  expect(names(web)).toEqual(USUAL);
});

it("also a team of only new agents comes back", () => {
  let team = done(addAgent(createTeam(web), "Text writer", "Writes friendly texts."));
  for (const id of ["frontend", "backend"]) team = done(removeAgent(team, id));
  saveTeam(team);
  expect(names(web)).toEqual(["Lead", "Text writer", "Reviewer"]);
});

it("a full team comes back whole", () => {
  for (const removed of [["backend"], ["frontend", "backend"]]) {
    let team = done(addAgent(createTeam(web), "Helper 0", "Helps with all."));
    for (const id of removed) team = done(removeAgent(team, id));
    team = done(setAutoAgents(team, true));
    for (let i = 1; activeMembers(team).length < 12; i++)
      team = done(addAgent(team, `Helper ${i}`, "Helps with all."));
    saveTeam(team);
    expect(names(web)).toEqual(activeMembers(team).map(({ name }) => name));
    expect(savedTeam(web).autoAgents).toBe(true);
  }
});

it("what does not fit is left out, and nothing breaks", () => {
  const bad = {
    removedRoles: ["gone", 7],
    addedRoles: [null, { name: "x" }, { name: "Lead", description: "Leads it all." }],
  };
  for (const text of [
    "",
    "null",
    "[]",
    "not json",
    JSON.stringify({ "web-dev": 7 }),
    JSON.stringify({ "web-dev": bad }),
  ]) {
    writeSaved("tessera-teams", text);
    expect(names(web), text).toEqual(USUAL);
  }
});
