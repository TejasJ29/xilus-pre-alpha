import { describe, expect, it } from "vitest";
import { confirmText, suggestedName, summaryOf, type ProjectState } from "./github.ts";

const repo = { name: "me/shop", isPrivate: true, canPush: true, url: "https://github.com/me/shop" };
const state = (change: Partial<ProjectState> = {}): ProjectState => ({
  ...{ state: "ready", login: "me", project: "shop", branch: "main", commit: "c".repeat(40) },
  ...{ repo, otherRemote: false, relation: "same", unsent: 0, newer: 0, problem: null },
  ...change,
});
const ops = (s: ProjectState) => summaryOf(s).ops.map(({ op }) => op);

describe("the GitHub lines in the sidebar", () => {
  it("give steps to connect, and no button", () => {
    expect(summaryOf(state({ state: "no_tool" })).steps[0]).toContain("cli.github.com");
    expect(summaryOf(state({ state: "signed_out" })).steps[0]).toContain("gh auth login");
    expect(ops(state({ state: "offline" }))).toEqual([]);
  });

  it("offer only what can be done now", () => {
    expect(ops(state({ repo: null }))).toEqual(["publish"]);
    expect(ops(state({ repo: null, otherRemote: true }))).toEqual([]);
    expect(ops(state())).toEqual([]);
    expect(ops(state({ relation: "ahead", unsent: 2 }))).toEqual(["send"]);
    expect(ops(state({ relation: "ahead", unsent: 2, repo: { ...repo, canPush: false } }))).toEqual([]);
    expect(ops(state({ relation: "behind", newer: 1 }))).toEqual(["get"]);
    expect(ops(state({ relation: "diverged", unsent: 1, newer: 1 }))).toEqual([]);
  });

  it("say in words what is not sent", () => {
    expect(summaryOf(state({ relation: "ahead", unsent: 1 })).text).toContain("1 commit not sent");
  });
});

describe("the window before something is sent", () => {
  it("says what goes where, and if everybody can see it", () => {
    const ahead = state({ relation: "ahead", unsent: 3 });
    expect(confirmText("send", ahead, "", true)).toEqual([
      "3 commits, from the branch main of shop, goes to me/shop on GitHub, which is private.",
    ]);
    const open = state({ relation: "ahead", unsent: 3, repo: { ...repo, isPrivate: false } });
    expect(confirmText("send", open, "", false).join(" ")).toContain("Everybody on the internet");
    expect(confirmText("publish", state({ repo: null }), "new-shop", false)).toContain(
      "A new public repository me/new-shop is made on GitHub.",
    );
  });

  it("suggests a name GitHub takes", () => {
    expect(suggestedName("My Shop!")).toBe("My-Shop");
    expect(suggestedName("...")).toBe("project");
  });
});
