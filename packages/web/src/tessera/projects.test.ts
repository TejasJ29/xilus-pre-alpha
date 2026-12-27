import { describe, expect, test } from "vitest";
import {
  githubNote,
  githubRows,
  localRows,
  problemNote,
  type GithubView,
  type ProjectsView,
} from "./projects.ts";
// @ts-expect-error: a plain JavaScript drawing file
import { projectsHtml } from "./projects-view.js";

const repo = (id: string, name: string, place = "~/Projects", isLocked = false) => ({
  id,
  name,
  place,
  isLocked,
});
const view = (change: Partial<ProjectsView> = {}): ProjectsView => ({
  ...{ current: "b", problem: null, downloading: null, downloadProblem: null },
  repos: [repo("a", "app", "~/Projects", true), repo("b", "shop"), repo("c", "shop", "~/old")],
  ...change,
});
const github: GithubView = {
  state: "ready",
  repos: [
    { name: "me/one", isPrivate: true },
    { name: "me/two", isPrivate: false },
    { name: "team/site", isPrivate: true },
  ],
};
const html = (change: object = {}): string =>
  projectsHtml(
    {
      view: view(),
      github,
      search: "",
      problem: null,
      isLooking: false,
      choosing: null,
      isOpen: true,
      ...change,
    },
    "project",
  ) as string;

describe("the list of projects", () => {
  test("the chosen one is first, and two of one name say where they are", () => {
    const rows = localRows(view(), "");
    expect(rows.map(({ id, hint, isCurrent }) => [id, hint, isCurrent])).toEqual([
      ["b", "~/Projects", true],
      ["a", "this app", false],
      ["c", "~/old", false],
    ]);
    expect(localRows(view(), "SHO ").map(({ id }) => id)).toEqual(["b", "c"]);
  });
  test("names the owner on GitHub only when it is another one", () => {
    const rows = githubRows(github, { downloading: "me/two" }, "");
    expect(rows.map(({ name, hint, isBusy }) => [name, hint, isBusy])).toEqual([
      ["one", "", false],
      ["two", "", true],
      ["site", "team", false],
    ]);
  });
  test("says what to do when GitHub cannot be asked, and when a project is not ready", () => {
    expect(githubNote({ state: "signed_out", repos: [] })).toMatch(/gh auth login/);
    expect(githubNote(github)).toBeNull();
    expect(problemNote("shop", "it has no check")).toBe("shop is not ready for building: it has no check.");
  });
  test("draws a search box only for a long list, and locks the app itself", () => {
    expect(html()).not.toContain("project-search");
    expect(html({ search: "zzz" })).toContain("No project has that name.");
    expect(html()).toMatch(/data-id="a"\s+disabled/);
    const many = Array.from({ length: 8 }, (_, i) => repo(`r${i}`, `r${i}`));
    expect(html({ view: view({ repos: many }) })).toContain("project-search");
  });
  test("closed, it is one line with the project in use, and a sign if that is not ready", () => {
    const closed = html({ isOpen: false });
    expect(closed).toMatch(/aria-expanded="false"[\s\S]*shop/);
    expect(closed).not.toMatch(/project-list|project-choose|Needs a look/);
    expect(html({ isOpen: false, view: view({ problem: "it has no check" }) })).toContain("Needs a look");
    expect(html({ isOpen: false, view: view({ downloading: "me/one" }) })).toContain("Downloading...");
  });
  test("shows names as text", () => {
    const evil = view({ repos: [repo("b", "<img src=x>")] });
    expect(html({ isOpen: false, view: evil })).not.toContain("<img");
    expect(html({ view: view({ repos: [repo("b", "<img src=x>")] }) })).not.toContain("<img");
  });
});
