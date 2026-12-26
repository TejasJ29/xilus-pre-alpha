import { describe, expect, test } from "vitest";
import { draftOfPlan, editStep } from "../../tessera/plan-edit.ts";
import type { PlanChoices } from "../../tessera/plan-facts.ts";
import { agentWarning, chatAbout, footLine, planWords, startWords, unsavedDraft } from "./plan.ts";
import { aRun, aTask } from "./test-plans.ts";
import { workState } from "./work.ts";

const draft = draftOfPlan(aRun([aTask("t1")]).plan);
const now = { news: null, problem: null, isCarried: false, isSavedInPart: false };

test("changed and changed back is no unsaved change", () => {
  const typed = editStep(draft, "p-t1", { goal: "something else" });
  expect(unsavedDraft(new Map([["plan-1", typed]]), "plan-1")).toBe(typed);
  expect(unsavedDraft(new Map([["plan-1", draft]]), "plan-1")).toBeNull();
  expect(unsavedDraft(new Map(), "plan-1")).toBeNull();
});

test("a plan is replaced only by a newer one of its own chat", () => {
  const chat = { id: "c", title: "", template: "web-dev", createdAt: "", planIds: ["a", "b"] };
  expect(chatAbout([chat], "a")).toEqual({ hasChat: true, isReplaced: true });
  expect(chatAbout([chat], "b")).toEqual({ hasChat: true, isReplaced: false });
  expect(chatAbout([chat], "c")).toEqual({ hasChat: false, isReplaced: false });
});

test("the headline does not say press Start, or that you turned it down, when that is not so", () => {
  const about = { isUnsaved: true, isReplaced: false };
  const proposed = workState(aRun([], null, { status: "proposed" }));
  expect(planWords(proposed, "proposed", about).text).toBe("Nothing has started yet.");
  expect(planWords(proposed, "proposed", { ...about, isUnsaved: false })).toBe(proposed);
  const rejected = workState(aRun([], null, { status: "rejected" }));
  expect(planWords(rejected, "rejected", about)).toBe(rejected);
  expect(planWords(rejected, "rejected", { ...about, isReplaced: true }).headline).toBe("Replaced");
});

describe("the line at the bottom of the window", () => {
  test("news comes before a problem, and says that typed text is kept only when there is some", () => {
    const news = { text: "It was changed.", canShowNew: true };
    const both = { ...now, news, problem: "Not saved." };
    expect(footLine(both, true)).toEqual({
      text: "It was changed. What you typed is still here.",
      tone: "you",
    });
    expect(footLine(both, false)?.text).toBe("It was changed.");
    expect(footLine({ ...now, problem: "Not saved." }, true)?.tone).toBe("problem");
  });
  test("nothing to say", () => expect(footLine(now, true)).toBeNull());
});

test("warns of an agent that cannot be used, before Start is pressed", () => {
  const choices = {
    agents: [{ id: "claude-sonnet", name: "Claude Sonnet" }],
    unavailable: [{ id: "claude-opus", name: "Claude Opus", reason: "you switched it off" }],
  } as unknown as PlanChoices;
  expect(agentWarning("claude-sonnet", choices)).toBeNull();
  expect(agentWarning("claude-opus", null)).toBeNull();
  expect(agentWarning("claude-opus", choices)).toMatch(
    /^Claude Opus cannot be used now: you switched it off/,
  );
  expect(agentWarning("old-one", choices)).toMatch(/^old-one cannot be used now\. /);
});

test("code that goes to another company is the user's to decide, and stands out", () => {
  const tasks = aRun([aTask("t1"), aTask("t2")]).plan.tasks ?? [];
  expect(startWords(tasks)).toMatchObject({ isYours: false });
  const other = tasks.map((task, i) => (i === 1 ? { ...task, assigned_agent: "opencode" } : task));
  expect(startWords(other).isYours).toBe(true);
  expect(startWords(other).text).toContain("another company");
});
